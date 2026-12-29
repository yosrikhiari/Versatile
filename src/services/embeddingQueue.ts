import { getEmbeddings } from './embeddingService'
import {
  updateChunkEmbeddings,
  getUnindexedChunks,
  markProcessing,
  markFailed,
  resetChunksStatus,
  getDocumentChunkEmbeddings,
  setDocumentEmbedding,
  refreshDocumentIndexStatus
} from './researchDb'
import {
  EMBEDDING_DEFAULTS,
  EMBEDDING_VERSION,
  EMBEDDING_PROVIDER_CAPABILITIES
} from '../config/ai'
import { resolveEmbeddingConfig } from './embeddingConfig'
import { awaitForegroundIdle } from './providerGate'

interface QueueEntry {
  chunkId: string | number
  text: string
  documentId: string | number
}

interface ProgressInfo {
  indexed: number
  failed: number
  total: number
}

type Subscriber = (documentId: string, progress: ProgressInfo | null) => void

function docKey(documentId: string | number): string {
  return String(documentId)
}

const queue: QueueEntry[] = []
let isProcessing = false
let isRunning = false
let batchSizeOverride: number | null = null
let retryDelayMs = 1000
const progress: Record<string, ProgressInfo> = {}
const subscribers = new Set<Subscriber>()

function activeProvider(): string {
  return resolveEmbeddingConfig().provider
}

function resolveBatchSize(): number {
  if (batchSizeOverride !== null) return batchSizeOverride
  const caps =
    EMBEDDING_PROVIDER_CAPABILITIES[
      activeProvider() as keyof typeof EMBEDDING_PROVIDER_CAPABILITIES
    ]
  return caps ? caps.maxBatchSize : EMBEDDING_DEFAULTS.batchSize
}

function notify(documentId: string | number): void {
  const key = docKey(documentId)
  const p = progress[key]
  if (!p) return
  for (const cb of subscribers) {
    cb(key, p)
  }
}

async function markBatchFailed(ids: Array<string | number>, batch: QueueEntry[]): Promise<void> {
  await markFailed(ids)
  for (let i = 0; i < batch.length; i++) {
    const p = progress[docKey(batch[i].documentId)]
    if (p) p.failed++
    notify(batch[i].documentId)
  }
}

async function processSingleBatch(batch: QueueEntry[], retryCount = 0): Promise<void> {
  const ids = batch.map((e) => e.chunkId)
  await markProcessing(ids)

  const texts = batch.map((e) => e.text)
  let embeddings: (Float32Array | null)[], provider: string | null, model: string | null
  try {
    const result = await getEmbeddings(texts)
    embeddings = result.vectors
    provider = result.provider
    model = result.model
  } catch (err: any) {
    if (retryCount < 1) {
      console.warn(`[embeddingQueue] Batch failed (will retry):`, err.message)
      await new Promise((r) => setTimeout(r, retryDelayMs))
      return processSingleBatch(batch, 1)
    }
    console.error(`[embeddingQueue] Batch failed:`, err.message)
    await markBatchFailed(ids, batch)
    return
  }

  const updates: { id: string | number; embedding: Float32Array }[] = []
  const failed: Array<string | number> = []
  for (let i = 0; i < batch.length; i++) {
    const p = progress[docKey(batch[i].documentId)]
    if (embeddings[i]) {
      updates.push({ id: batch[i].chunkId, embedding: embeddings[i]! })
      if (p) p.indexed++
    } else {
      failed.push(batch[i].chunkId)
      if (p) p.failed++
    }
  }
  if (updates.length > 0) {
    await updateChunkEmbeddings(updates, { provider, model, version: EMBEDDING_VERSION })
  }
  if (failed.length > 0) {
    await markFailed(failed)
  }
  const docIdsToCheck = new Set(batch.map((e) => e.documentId))
  for (const docId of docIdsToCheck) {
    notify(docId)
    computeDocumentEmbedding(docId)
    void Promise.resolve(refreshDocumentIndexStatus?.(docId)).catch(() => {})
  }
}

function computeDocumentEmbedding(docId: string | number): void {
  const p = progress[docKey(docId)]
  if (!p || p.indexed !== p.total) return
  getDocumentChunkEmbeddings(docId)
    .then((chunkEmbeddings: Float32Array[]) => {
      if (chunkEmbeddings.length > 0) {
        const avg = averageEmbeddings(chunkEmbeddings)
        setDocumentEmbedding(docId, avg)
      }
    })
    .catch(() => {})
}

async function processQueue(): Promise<void> {
  try {
    isProcessing = true
    const size = resolveBatchSize()
    const provider = activeProvider()
    const caps =
      EMBEDDING_PROVIDER_CAPABILITIES[provider as keyof typeof EMBEDDING_PROVIDER_CAPABILITIES]
    const maxConcurrent = caps ? caps.maxConcurrentRequests : 1

    async function worker(): Promise<void> {
      while (queue.length > 0) {
        // Yield to generation on the provider we are about to hit. Indexing is
        // background work with no deadline; the scene the author is watching
        // stream is not. Checked per batch rather than per run so a queue that
        // outlives a generation start gets out of its way mid-flight, and
        // resumes on its own afterwards — no cancel/restart, no lost progress.
        await awaitForegroundIdle(provider)
        const items = queue.splice(0, size)
        if (items.length === 0) break
        await processSingleBatch(items)
      }
    }

    const workers: Promise<void>[] = []
    for (let i = 0; i < maxConcurrent && queue.length > 0; i++) {
      workers.push(worker())
    }

    if (workers.length > 0) {
      await Promise.all(workers)
    }
  } catch (err: any) {
    console.error('[embeddingQueue] Fatal error in processQueue:', err)
  } finally {
    isProcessing = false
    isRunning = false
    if (queue.length > 0) {
      isRunning = true
      processQueue().catch((err: any) => {
        console.error('[embeddingQueue] processQueue rejected:', err)
      })
    }
  }
}

export function setBatchSize(n: number): void {
  batchSizeOverride = n
}

export function setRetryDelay(ms: number): void {
  retryDelayMs = ms
}

function cleanupOrphanedProgress(activeDocIds: string[]): void {
  const active = new Set(activeDocIds)
  for (const docId of Object.keys(progress)) {
    if (!active.has(docId)) {
      for (const cb of subscribers) {
        cb(docId, null)
      }
      delete progress[docId]
    }
  }
}

export async function resume(projectId: string): Promise<number> {
  const chunks = await getUnindexedChunks(projectId)
  if (chunks.length === 0) {
    cleanupOrphanedProgress([])
    return 0
  }
  const grouped: Record<string, { id: string; text: string }[]> = {}
  for (const c of chunks) {
    if (!grouped[c.documentId]) grouped[c.documentId] = []
    grouped[c.documentId].push({ id: c.id, text: c.text })
  }
  cleanupOrphanedProgress(Object.keys(grouped))
  for (const [docId, entries] of Object.entries(grouped)) {
    enqueue(docId, entries)
  }
  return chunks.length
}

export function enqueue(
  documentId: string | number,
  entries: { id: string | number; text: string }[]
): void {
  const key = docKey(documentId)
  const existing = progress[key]
  if (existing) {
    existing.total += entries.length
  } else {
    progress[key] = { indexed: 0, failed: 0, total: entries.length }
  }
  for (const entry of entries) {
    queue.push({ chunkId: entry.id, text: entry.text, documentId })
  }
  if (!isRunning) {
    isRunning = true
    processQueue().catch((err: any) => {
      console.error('[embeddingQueue] processQueue rejected:', err)
    })
  }
}

export function getProgress(documentId: string | number): ProgressInfo | null {
  return progress[docKey(documentId)] || null
}

export function getAllProgress(): Record<string, ProgressInfo> {
  return progress
}

export function isQueueProcessing(): boolean {
  return isProcessing
}

export function subscribe(cb: Subscriber): () => void {
  subscribers.add(cb)
  return () => subscribers.delete(cb)
}

export function clearProgress(documentId: string | number): void {
  const key = docKey(documentId)
  delete progress[key]
  for (let i = queue.length - 1; i >= 0; i--) {
    if (docKey(queue[i].documentId) === key) {
      queue.splice(i, 1)
    }
  }
  for (const cb of subscribers) {
    cb(key, null)
  }
}

export async function retryDocument(documentId: string | number): Promise<void> {
  const pending = progress[docKey(documentId)]
  if (pending && pending.indexed + pending.failed < pending.total) return
  const entries = await resetChunksStatus(documentId, 'FAILED')
  if (entries.length === 0) return
  enqueue(documentId, entries)
}

function averageEmbeddings(embeddings: Float32Array[]): Float32Array | null {
  if (!embeddings || embeddings.length === 0) return null
  const dim = embeddings[0].length
  const sum = new Float32Array(dim)
  for (const emb of embeddings) {
    for (let i = 0; i < dim; i++) {
      sum[i] += emb[i]
    }
  }
  const avg = new Float32Array(dim)
  for (let i = 0; i < dim; i++) {
    avg[i] = sum[i] / embeddings.length
  }
  return avg
}
