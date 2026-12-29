import Dexie from 'dexie'
import { db } from './db-core'
import {
  deleteChunksForDocument,
  invalidateResearchChunkCache,
  refreshDocumentIndexStatus,
  removeResearchDocumentLayout,
  getResearchDocumentLayout,
  resolveResearchDocumentLayout,
  saveResearchDocumentLayout,
  getStatuses
} from './researchDb'
import { chunkDocument, type ChunkLayoutMeta } from './documentChunker'
import { PDF_LAYOUT_PARSER_VERSION, type PdfLayoutResult } from './pdfLayout'
import { enqueue as enqueueEmbedding } from './embeddingQueue'
import {
  isQuotaError,
  quotaActionMessage,
  readKnowledgeSource,
  removeKnowledgeSource,
  storeKnowledgeSource,
  type KnowledgeSourceDocument
} from './knowledgeStorage'

/**
 * KB lifecycle service (P4.1/P4.2).
 *
 * A knowledge document has explicit lifecycle state (`queued|indexing|ready|
 * failed|archived`) and every ingest/reindex/restore runs as a durable job in
 * `knowledgeJobs`. Chunk text/embeddings remain in Dexie; source text prefers
 * OPFS with an IDB Blob fallback through the storage adapter.
 */

export type KbStatus = 'queued' | 'indexing' | 'ready' | 'failed' | 'archived'
export type KnowledgeJobKind = 'ingest' | 'reindex' | 'restore' | 'index'
export type KnowledgeJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface KnowledgeJobRow {
  id?: number
  projectId: string | number
  documentId: string | number
  kind: KnowledgeJobKind
  status: KnowledgeJobStatus
  progress?: number
  error?: string | null
  attempts?: number
  maxAttempts?: number
  meta?: Record<string, unknown>
  createdAt: string
  updatedAt: string
  finishedAt?: string | null
}

export interface KnowledgeDocumentView {
  id: string | number
  projectId: string | number
  fileName: string
  title?: string
  fileType?: string
  tags?: string[]
  sourceUrl?: string | null
  kbStatus: KbStatus
  archivedAt?: string | null
  lastError?: string | null
  chunkCount: number
  indexedCount: number
  failedCount: number
  storageBackend?: string
  blobSize?: number | null
  checksum?: string | null
  charCount?: number
  importedAt?: number | string
  [key: string]: unknown
}

interface KnowledgeChunkRow extends Record<string, unknown> {
  id?: string | number
  documentId?: string | number
  projectId?: string | number
  text?: string
  embeddingStatus?: string
}

export interface KnowledgeChunkRuntimeOutput {
  text: string
  heading?: string | null
  sentenceCount?: number
  charCount?: number
  tokenEstimate?: number
  tags?: string[]
  pageStart?: number
  pageEnd?: number
  section?: string
}

export type KnowledgeChunkRuntimeResult = KnowledgeChunkRuntimeOutput[] & {
  layout?: ChunkLayoutMeta
}

export interface KnowledgeRuntime {
  readSource: (document: KnowledgeSourceDocument) => Promise<string>
  chunk: (
    text: string,
    onProgress?: (pct: number, message?: string) => void,
    options?: { layout?: PdfLayoutResult | null }
  ) => Promise<KnowledgeChunkRuntimeResult>
  enqueue: (
    documentId: string | number,
    entries: Array<{ id: string | number; text: string }>
  ) => void
}

const nowIso = () => new Date().toISOString()
const VALID_STATUSES: KbStatus[] = ['queued', 'indexing', 'ready', 'failed', 'archived']
const CHUNK_SEGMENT_CHARS = 300000
const FAST_MODE_CHARS = 500000

function splitForChunking(text: string): string[] {
  if (text.length <= CHUNK_SEGMENT_CHARS) return [text]
  const parts = text.includes('\n\n')
    ? text.split(/(?<=\n\n)/)
    : text.includes('\n')
      ? text.split(/(?<=\n)/)
      : text.split(/(?<=\s)/)
  const segments: string[] = []
  let current = ''
  for (const part of parts) {
    if (current.length + part.length > CHUNK_SEGMENT_CHARS && current.length > 0) {
      segments.push(current)
      current = part
    } else {
      current += part
    }
  }
  if (current.length > 0) segments.push(current)
  return segments
}

const defaultRuntime: KnowledgeRuntime = {
  readSource: (document) => readKnowledgeSource(document),
  async chunk(text, onProgress, options) {
    const segments = splitForChunking(text)
    const fastMode = text.length > FAST_MODE_CHARS
    const out = [] as KnowledgeChunkRuntimeResult
    let layout = options?.layout ?? null
    if (layout && segments.length > 1) {
      out.layout = {
        preset: layout.preset,
        resolvedPreset: layout.resolvedPreset,
        parserVersion: PDF_LAYOUT_PARSER_VERSION,
        usedLayout: false,
        lowConfidence: layout.lowConfidence,
        warnings: [
          ...layout.warnings,
          'Document was split into segments; layout provenance was not applied.'
        ]
      }
      layout = null
    }
    for (let i = 0; i < segments.length; i++) {
      const base = Math.round((i / segments.length) * 100)
      const chunks = await chunkDocument(segments[i], {
        fastMode,
        layout: layout ?? undefined,
        onProgress: (pct: number, msg?: string) => {
          onProgress?.(Math.min(100, base + Math.round((pct / 100) * (100 / segments.length))), msg)
        }
      })
      if (chunks.layout) out.layout = chunks.layout
      for (const c of chunks as KnowledgeChunkRuntimeOutput[]) out.push(c)
    }
    return out
  },
  enqueue: (documentId, entries) => enqueueEmbedding(documentId, entries)
}

function mergeRuntime(runtime?: Partial<KnowledgeRuntime>): KnowledgeRuntime {
  return { ...defaultRuntime, ...(runtime || {}) }
}

function layoutProvenanceFields(chunk: KnowledgeChunkRuntimeOutput) {
  const fields: Record<string, unknown> = {}
  if (chunk.pageStart != null) fields.pageStart = chunk.pageStart
  if (chunk.pageEnd != null) fields.pageEnd = chunk.pageEnd
  if (chunk.section != null) fields.section = chunk.section
  return fields
}

function failureMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  if (/^Storage quota exceeded/i.test(raw)) return raw
  if (isQuotaError(err)) return quotaActionMessage(err)
  return `Indexing failed: ${raw}`
}

export function deriveKbStatus(
  doc: KnowledgeSourceDocument | null | undefined,
  counts?: { total?: number; ready?: number; failed?: number }
): KbStatus {
  if (!doc) return 'queued'
  if (doc.archivedAt || doc.kbStatus === 'archived') return 'archived'
  const explicit = doc.kbStatus as KbStatus | undefined
  if (explicit && VALID_STATUSES.includes(explicit) && explicit !== 'archived') {
    if (explicit === 'failed' || explicit === 'queued') return explicit
  }
  const total = counts?.total ?? 0
  const ready = counts?.ready ?? 0
  const failed = counts?.failed ?? 0
  if (total > 0 && ready >= total) return 'ready'
  if (total > 0 && failed > 0 && ready + failed >= total) return 'failed'
  if (explicit === 'failed') return 'failed'
  if (explicit === 'queued' && total === 0) return 'queued'
  if (total > 0) return 'indexing'
  if (explicit && VALID_STATUSES.includes(explicit)) return explicit
  return 'queued'
}

export async function getKnowledgeJob(id: number): Promise<KnowledgeJobRow | undefined> {
  return (await db.knowledgeJobs.get(id)) as KnowledgeJobRow | undefined
}

export async function createKnowledgeJob(input: {
  projectId: string | number
  documentId: string | number
  kind: KnowledgeJobKind
  meta?: Record<string, unknown>
  maxAttempts?: number
}): Promise<KnowledgeJobRow> {
  const ts = nowIso()
  const row: KnowledgeJobRow = {
    projectId: input.projectId,
    documentId: input.documentId,
    kind: input.kind,
    status: 'queued',
    progress: 0,
    error: null,
    attempts: 0,
    maxAttempts: input.maxAttempts ?? 3,
    meta: input.meta ?? undefined,
    createdAt: ts,
    updatedAt: ts,
    finishedAt: null
  }
  row.id = (await db.knowledgeJobs.add(row)) as number
  return row
}

export async function updateKnowledgeJob(
  id: number,
  patch: Partial<KnowledgeJobRow>
): Promise<KnowledgeJobRow | undefined> {
  const row = await getKnowledgeJob(id)
  if (!row) return undefined
  const updated = { ...row, ...patch, updatedAt: nowIso() }
  await db.knowledgeJobs.put(updated)
  return updated
}

/** Atomic progress write: touches progress only while the job is still running. */
async function updateRunningJobProgress(id: number, progress: number): Promise<void> {
  const pct = Math.max(0, Math.min(90, Math.round(progress * 0.9)))
  await db.knowledgeJobs
    .where('id')
    .equals(id)
    .modify((row: KnowledgeJobRow) => {
      if (row && row.status === 'running') {
        row.progress = pct
        row.updatedAt = nowIso()
      }
    })
}

/** Atomic terminal transition: never overwrites a cancelled/terminal job. */
async function finishRunningJob(
  id: number,
  patch: Pick<KnowledgeJobRow, 'status' | 'error'> & Partial<KnowledgeJobRow>
): Promise<KnowledgeJobRow | undefined> {
  const ts = nowIso()
  await db.knowledgeJobs
    .where('id')
    .equals(id)
    .modify((row: KnowledgeJobRow) => {
      if (row && row.status === 'running') {
        Object.assign(row, patch, { updatedAt: ts, finishedAt: patch.finishedAt ?? ts })
      }
    })
  return getKnowledgeJob(id)
}

export async function listKnowledgeJobs(
  projectId: string | number,
  filter: {
    status?: KnowledgeJobStatus
    kind?: KnowledgeJobKind
    documentId?: string | number
  } = {}
): Promise<KnowledgeJobRow[]> {
  const rows = (await db.knowledgeJobs
    .where('[projectId+createdAt]')
    .between([projectId, Dexie.minKey], [projectId, Dexie.maxKey])
    .reverse()
    .toArray()) as KnowledgeJobRow[]
  return rows.filter((row) => {
    if (filter.status && row.status !== filter.status) return false
    if (filter.kind && row.kind !== filter.kind) return false
    if (filter.documentId != null && String(row.documentId) !== String(filter.documentId)) {
      return false
    }
    return true
  })
}

function toDocumentView(
  row: KnowledgeSourceDocument | null | undefined,
  counts?: { total?: number; ready?: number; failed?: number }
): KnowledgeDocumentView | null {
  if (!row) return null
  const total = counts?.total ?? (Number(row.chunkCount) || 0)
  const ready = counts?.ready ?? (Number(row.indexedCount) || 0)
  return {
    ...row,
    id: row.id as string | number,
    projectId: row.projectId as string | number,
    fileName: String(row.fileName || row.title || 'Untitled source'),
    kbStatus: deriveKbStatus(row, counts),
    chunkCount: total,
    indexedCount: ready,
    failedCount: counts?.failed ?? (Number(row.failedCount) || 0)
  }
}

async function markDocumentStatus(
  documentId: string | number,
  patch: Record<string, unknown>
): Promise<KnowledgeSourceDocument | undefined> {
  try {
    await db.researchDocuments.update(documentId, patch)
  } catch {
    // A missing document is allowed (job-only test rows).
  }
  return (await db.researchDocuments.get(documentId)) as KnowledgeSourceDocument | undefined
}

export async function cancelKnowledgeJob(id: number): Promise<KnowledgeJobRow | undefined> {
  const job = await getKnowledgeJob(id)
  if (!job) return undefined
  if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
    return job
  }
  const ts = nowIso()
  await db.knowledgeJobs
    .where('id')
    .equals(id)
    .modify((row: KnowledgeJobRow) => {
      if (row && (row.status === 'queued' || row.status === 'running')) {
        row.status = 'cancelled'
        row.error = 'Indexing cancelled.'
        row.updatedAt = ts
        row.finishedAt = ts
      }
    })
  const updated = await getKnowledgeJob(id)
  if (updated) {
    const refreshed = await refreshDocumentIndexStatus(updated.documentId).catch(() => null)
    if (refreshed?.kbStatus === 'ready') {
      // A re-index cancelled before the swap leaves the previous valid index.
    } else {
      await markDocumentStatus(updated.documentId, {
        kbStatus: 'failed',
        lastError: 'Indexing cancelled.'
      })
    }
  }
  return updated
}

async function runJobWithRuntime(
  jobId: number,
  runtime: KnowledgeRuntime
): Promise<KnowledgeJobRow> {
  const existing = await getKnowledgeJob(jobId)
  if (!existing) throw new Error(`Knowledge job ${jobId} was not found.`)
  if (existing.status === 'cancelled' || existing.status === 'completed') return existing

  const startTs = nowIso()
  await db.knowledgeJobs
    .where('id')
    .equals(jobId)
    .modify((row: KnowledgeJobRow) => {
      if (row && row.status === 'queued') {
        row.status = 'running'
        row.attempts = (row.attempts || 0) + 1
        row.error = null
        row.progress = 0
        row.updatedAt = startTs
      }
    })
  const running = await getKnowledgeJob(jobId)
  if (!running) throw new Error(`Knowledge job ${jobId} was not found.`)
  if (running.status !== 'running') return running
  const documentId = running.documentId
  const doc = (await db.researchDocuments.get(documentId)) as KnowledgeSourceDocument | undefined
  if (!doc) {
    const message = 'Indexing failed: the linked knowledge document was not found.'
    await markDocumentStatus(documentId, { kbStatus: 'failed', lastError: message })
    return (await finishRunningJob(jobId, { status: 'failed', error: message })) || running
  }

  try {
    await markDocumentStatus(documentId, { kbStatus: 'indexing', lastError: null })
    const text = await runtime.readSource(doc)
    if (!text || !text.trim()) throw new Error('Source text is empty or unavailable.')
    const storedLayoutRow = await getResearchDocumentLayout(documentId)
    const resolvedLayout = resolveResearchDocumentLayout(storedLayoutRow, text)
    const chunks = await runtime.chunk(
      text,
      (pct) => {
        void updateRunningJobProgress(jobId, pct).catch(() => {})
      },
      resolvedLayout ? { layout: resolvedLayout } : undefined
    )
    const current = await getKnowledgeJob(jobId)
    if (current?.status === 'cancelled') return current

    const chunkRows = chunks.map((c, i) => ({
      documentId,
      projectId: doc.projectId,
      text: c.text,
      chunkIndex: i,
      heading: c.heading ?? null,
      sentenceCount: c.sentenceCount ?? 0,
      charCount: c.charCount ?? c.text.length,
      tokenEstimate: c.tokenEstimate ?? 0,
      tags: c.tags || [],
      ...layoutProvenanceFields(c),
      embeddingStatus: getStatuses().PENDING
    }))
    const tags = [...new Set(chunks.flatMap((c) => c.tags || []))].slice(0, 20)
    const priorWarnings = Array.isArray(running.meta?.layoutWarnings)
      ? (running.meta?.layoutWarnings as unknown[]).filter(
          (warning): warning is string => typeof warning === 'string' && warning.length > 0
        )
      : []
    const chunkWarnings = Array.isArray(chunks.layout?.warnings)
      ? chunks.layout!.warnings.filter(
          (warning) => typeof warning === 'string' && warning.length > 0
        )
      : []
    const layoutWarnings = [...new Set([...priorWarnings, ...chunkWarnings])]
    // Atomic swap: delete-old + insert-new + document status update in ONE
    // transaction. If the insert fails (e.g. quota), the previous index remains.
    const ids = await db.transaction(
      'rw',
      db.researchChunks,
      db.researchDocuments,
      db.researchDocumentLayouts,
      async () => {
        await deleteChunksForDocument(documentId)
        let newIds: Array<string | number> = []
        if (chunkRows.length > 0) {
          const chunksTable = db.researchChunks as unknown as {
            bulkAdd: (
              items: Array<Record<string, unknown>>,
              keys: null,
              options: { allKeys: true }
            ) => Promise<Array<string | number>>
          }
          newIds = await chunksTable.bulkAdd(chunkRows, null, { allKeys: true })
        }
        if (storedLayoutRow && !resolvedLayout) {
          await db.researchDocumentLayouts.delete(documentId)
        }
        await db.researchDocuments.update(documentId, {
          chunkCount: chunkRows.length,
          indexedCount: 0,
          kbStatus: chunkRows.length > 0 ? 'indexing' : 'ready',
          lastError: null,
          ...(tags.length ? { tags } : {})
        })
        return newIds
      }
    )
    invalidateResearchChunkCache()
    if (ids.length > 0) {
      const finalCurrent = await getKnowledgeJob(jobId)
      if (finalCurrent?.status === 'cancelled') return finalCurrent
      runtime.enqueue(
        documentId,
        ids.map((id, i) => ({ id, text: chunkRows[i].text }))
      )
    }
    return (
      (await finishRunningJob(jobId, {
        status: 'completed',
        progress: 100,
        meta: {
          ...(running.meta || {}),
          chunks: chunkRows.length,
          ...(layoutWarnings.length ? { layoutWarnings } : {})
        }
      })) || running
    )
  } catch (err) {
    const message = failureMessage(err)
    await markDocumentStatus(documentId, { kbStatus: 'failed', lastError: message })
    return (await finishRunningJob(jobId, { status: 'failed', error: message })) || running
  }
}

export async function runKnowledgeJob(
  id: number,
  options: { runtime?: Partial<KnowledgeRuntime> } = {}
): Promise<KnowledgeJobRow> {
  return runJobWithRuntime(id, mergeRuntime(options.runtime))
}

export async function retryKnowledgeJob(
  id: number,
  options: { runtime?: Partial<KnowledgeRuntime> } = {}
): Promise<KnowledgeJobRow> {
  const job = await getKnowledgeJob(id)
  if (!job) throw new Error(`Knowledge job ${id} was not found.`)
  const maxAttempts = job.maxAttempts || 3
  if ((job.attempts || 0) >= maxAttempts) {
    const message = `Maximum retry attempts reached (${maxAttempts}). Re-import the source or raise maxAttempts.`
    await markDocumentStatus(job.documentId, { kbStatus: 'failed', lastError: message })
    return (
      (await updateKnowledgeJob(id, {
        status: 'failed',
        error: message,
        finishedAt: nowIso()
      })) || job
    )
  }
  await updateKnowledgeJob(id, {
    status: 'queued',
    error: null,
    progress: 0,
    finishedAt: null
  })
  await markDocumentStatus(job.documentId, { kbStatus: 'queued', lastError: null })
  return runKnowledgeJob(id, options)
}

/**
 * Recover durable jobs left queued/running by a closed tab/crash (P4.2/P5).
 * Stale in-flight jobs are marked failed with an actionable message so the
 * Knowledge panel offers Retry and the status hub does not report `running`
 * forever. Returns the recovered job rows.
 */
export async function recoverInterruptedKnowledgeJobs(
  projectId: string | number,
  options: { staleMs?: number } = {}
): Promise<KnowledgeJobRow[]> {
  const staleMs = typeof options.staleMs === 'number' ? options.staleMs : 5 * 60 * 1000
  const cutoff = Date.now() - staleMs
  const jobs = await listKnowledgeJobs(projectId)
  const recovered: KnowledgeJobRow[] = []
  for (const job of jobs) {
    if (job.status !== 'running' && job.status !== 'queued') continue
    const jobId = job.id
    if (jobId == null) continue
    const updated = Date.parse(job.updatedAt || job.createdAt || '')
    if (Number.isFinite(updated) && updated > cutoff) continue
    const message = 'Indexing was interrupted (for example the tab closed). Retry to continue.'
    const ts = nowIso()
    await db.knowledgeJobs
      .where('id')
      .equals(jobId)
      .modify((row: KnowledgeJobRow) => {
        if (row && (row.status === 'queued' || row.status === 'running')) {
          row.status = 'failed'
          row.error = message
          row.updatedAt = ts
          row.finishedAt = ts
        }
      })
    const updatedJob = (await getKnowledgeJob(jobId)) || job
    const refreshed = await refreshDocumentIndexStatus(job.documentId).catch(() => null)
    if (refreshed?.kbStatus !== 'ready') {
      await markDocumentStatus(job.documentId, { kbStatus: 'failed', lastError: message })
    }
    recovered.push(updatedJob)
  }
  return recovered
}

export async function refreshKnowledgeDocument(documentId: string | number) {
  const refreshed = await refreshDocumentIndexStatus(documentId)
  if (!refreshed) throw new Error(`Knowledge document ${documentId} was not found.`)
  return refreshed
}

export async function archiveKnowledgeDocument(
  documentId: string | number
): Promise<KnowledgeDocumentView | undefined> {
  const row = await markDocumentStatus(documentId, {
    kbStatus: 'archived',
    archivedAt: nowIso()
  })
  const view = toDocumentView(row)
  return view ? { ...view, kbStatus: 'archived' } : undefined
}

export async function restoreKnowledgeDocument(
  documentId: string | number,
  options: { runtime?: Partial<KnowledgeRuntime> } = {}
): Promise<{ document: KnowledgeDocumentView; job: KnowledgeJobRow }> {
  const existing = await db.researchDocuments.get(documentId)
  if (!existing) throw new Error(`Knowledge document ${documentId} was not found.`)
  await markDocumentStatus(documentId, {
    archivedAt: null,
    kbStatus: 'queued',
    lastError: null
  })
  const job = await createKnowledgeJob({
    projectId: existing.projectId,
    documentId,
    kind: 'restore',
    meta: { fileName: existing.fileName }
  })
  const finishedJob = await runKnowledgeJob(job.id as number, { runtime: options.runtime })
  const refreshed = (await db.researchDocuments.get(documentId)) as
    KnowledgeSourceDocument | undefined
  const view = toDocumentView(refreshed)
  if (!view) throw new Error(`Knowledge document ${documentId} was not found after restore.`)
  return {
    document: view,
    job: finishedJob
  }
}

export async function ingestKnowledgeSource(
  input: {
    projectId: string | number
    fileName: string
    fileType?: string
    title?: string
    text: string
    tags?: string[]
    sourceUrl?: string
    chunkingConfig?: Record<string, unknown>
    indexConfig?: Record<string, unknown>
    provenance?: unknown
    layout?: PdfLayoutResult | null
  },
  options: { runtime?: Partial<KnowledgeRuntime> } = {}
): Promise<{ document: KnowledgeDocumentView; job: KnowledgeJobRow }> {
  if (input.projectId == null || !String(input.fileName || '').trim()) {
    throw new Error('ingestKnowledgeSource requires projectId and fileName.')
  }
  const text = String(input.text || '')
  if (!text.trim()) throw new Error('Knowledge source text is empty.')
  const layout = input.layout ?? null
  const ingestWarnings: string[] = []
  let layoutToStore: PdfLayoutResult | null = null
  if (layout) {
    if (layout.text !== text) {
      ingestWarnings.push(
        'Source text does not match the PDF layout; falling back to plain text chunking.'
      )
    } else if (layout.lowConfidence) {
      ingestWarnings.push(...layout.warnings)
    } else if (!layout.usedLayout) {
      ingestWarnings.push(
        layout.preset === 'plain' || layout.resolvedPreset === 'plain'
          ? 'Layout provenance was not applied for the plain preset.'
          : 'Layout provenance was not applied; layout geometry was unavailable.'
      )
    } else {
      layoutToStore = layout
    }
  }
  const docRow: Record<string, unknown> = {
    projectId: input.projectId,
    fileName: String(input.fileName).trim(),
    fileType: input.fileType || String(input.fileName).split('.').pop() || 'txt',
    ...(input.title ? { title: input.title } : {}),
    tags: input.tags || [],
    ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
    // `text` remains the server-visible mirror for synced researchDocuments;
    // the OPFS/IDB adapter stores the preferred local blob copy.
    text,
    charCount: text.length,
    importedAt: Date.now(),
    kbStatus: 'queued' as KbStatus,
    archivedAt: null,
    lastError: null,
    chunkCount: 0,
    indexedCount: 0,
    chunkingConfig: input.chunkingConfig ?? null,
    indexConfig: input.indexConfig ?? null,
    storageBackend: 'idb',
    blobSize: null,
    checksum: null,
    provenance: input.provenance ?? null
  }
  const documentId = (await db.researchDocuments.add(docRow)) as string | number
  const job = await createKnowledgeJob({
    projectId: input.projectId,
    documentId,
    kind: 'ingest',
    meta: {
      fileName: input.fileName,
      ...(ingestWarnings.length ? { layoutWarnings: ingestWarnings } : {})
    }
  })
  try {
    const stored = await storeKnowledgeSource({
      projectId: input.projectId,
      documentId,
      text
    })
    // The adapter stores the preferred local blob copy (OPFS or IDB fallback);
    // the document row keeps `text` so existing sync/content contracts still work.
    await db.researchDocuments.update(documentId, {
      storageBackend: stored.storageBackend,
      blobSize: stored.blobSize,
      checksum: stored.checksum
    })
  } catch (err) {
    const message = isQuotaError(err)
      ? /^Storage quota exceeded/i.test(err instanceof Error ? err.message : String(err))
        ? err instanceof Error
          ? err.message
          : quotaActionMessage(err)
        : quotaActionMessage(err)
      : `Could not save source: ${err instanceof Error ? err.message : String(err)}`
    await markDocumentStatus(documentId, { kbStatus: 'failed', lastError: message })
    const failedJob = await updateKnowledgeJob(job.id as number, {
      status: 'failed',
      error: message,
      finishedAt: nowIso()
    })
    const failedDoc = (await db.researchDocuments.get(documentId)) as
      KnowledgeSourceDocument | undefined
    const failedView = toDocumentView(failedDoc)
    return {
      document: failedView
        ? { ...failedView, kbStatus: 'failed' }
        : ({
            id: documentId,
            projectId: input.projectId,
            fileName: input.fileName,
            kbStatus: 'failed',
            chunkCount: 0,
            indexedCount: 0,
            failedCount: 0,
            lastError: message
          } as KnowledgeDocumentView),
      job: failedJob || job
    }
  }
  if (layoutToStore) {
    try {
      await saveResearchDocumentLayout({
        documentId,
        projectId: input.projectId,
        text,
        layout: layoutToStore
      })
    } catch (err) {
      const warning = `Could not store layout metadata for re-indexing: ${
        err instanceof Error ? err.message : String(err)
      }`
      const existing = Array.isArray(job.meta?.layoutWarnings)
        ? (job.meta.layoutWarnings as unknown[]).filter((w): w is string => typeof w === 'string')
        : ingestWarnings
      await updateKnowledgeJob(job.id as number, {
        meta: { ...(job.meta || {}), layoutWarnings: [...existing, warning] }
      }).catch(() => {})
    }
  }
  const finishedJob = await runKnowledgeJob(job.id as number, { runtime: options.runtime })
  const document = (await db.researchDocuments.get(documentId)) as
    KnowledgeSourceDocument | undefined
  const view = toDocumentView(document)
  if (!view) throw new Error(`Knowledge document ${documentId} was not found after ingest.`)
  return {
    document: view,
    job: finishedJob
  }
}

export async function listKnowledgeDocuments(
  projectId: string | number,
  options: { includeArchived?: boolean; status?: KbStatus } = {}
): Promise<KnowledgeDocumentView[]> {
  const docs = (await db.researchDocuments
    .where('projectId')
    .equals(projectId as never)
    .toArray()) as KnowledgeSourceDocument[]
  const chunks = (await db.researchChunks
    .where('projectId')
    .equals(projectId as never)
    .toArray()) as KnowledgeChunkRow[]
  const counts = new Map<string, { total: number; ready: number; failed: number }>()
  for (const c of chunks) {
    const key = String(c.documentId)
    const entry = counts.get(key) || { total: 0, ready: 0, failed: 0 }
    entry.total += 1
    if (c.embeddingStatus === 'READY') entry.ready += 1
    if (c.embeddingStatus === 'FAILED') entry.failed += 1
    counts.set(key, entry)
  }
  const out: KnowledgeDocumentView[] = []
  for (const doc of docs) {
    const count = counts.get(String(doc.id)) || { total: 0, ready: 0, failed: 0 }
    const kbStatus = deriveKbStatus(doc, count)
    if (!options.includeArchived && kbStatus === 'archived') continue
    if (options.status && kbStatus !== options.status) continue
    const view = toDocumentView(doc, count)
    if (view) out.push(view)
  }
  return out.sort((a, b) => String(b.importedAt || '').localeCompare(String(a.importedAt || '')))
}

export async function removeKnowledgeDocument(documentId: string | number): Promise<void> {
  const doc = (await db.researchDocuments.get(documentId)) as KnowledgeSourceDocument | undefined
  if (doc) await removeKnowledgeSource(doc)
  await deleteChunksForDocument(documentId)
  await removeResearchDocumentLayout(documentId)
  const jobs = (await db.knowledgeJobs
    .where('documentId')
    .equals(documentId as never)
    .toArray()) as KnowledgeJobRow[]
  if (jobs.length) await db.knowledgeJobs.bulkDelete(jobs.map((j) => j.id as number))
  await db.researchDocuments.delete(documentId)
}
