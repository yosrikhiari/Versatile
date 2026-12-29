import { db } from './db-core'
import { appendGenerationCall } from './db-generation-ledger'
import { hashContent } from './generation/sceneDigest'
import { stripHtmlBlock } from '../utils/textUtils'
import type {
  EvidenceFinding,
  EvidenceLedger,
  EvidenceStatus,
  ProvenanceRef,
  ProvenanceSourceKind
} from '../types/writingQuality'

/**
 * P3 evidence layer: analysis runs, findings and provenance resolution.
 *
 * A finding always carries an explicit evidenceStatus and provenance refs.
 * Resolution never silently drops a reference: unsupported kinds, missing
 * sources, stale hashes and unmatched quotes become `unresolved` with a reason;
 * model-extracted claims without a verbatim anchor stay `inferred`.
 */

export interface AnalysisRunRow {
  id?: number
  projectId: string | number
  runId: string
  kind: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  startedAt: string
  finishedAt?: string | null
  summary?: Record<string, unknown> | null
  error?: string | null
  createdAt: string
  updatedAt: string
}

export interface EvidenceFindingFilter {
  evidenceStatus?: EvidenceStatus
  kind?: string
  runId?: string
  limit?: number
}

export interface EvidenceFindingInput {
  projectId: string | number
  runId?: string | null
  kind: string
  summary: string
  detail?: string
  confidence?: number | null
  evidenceStatus?: EvidenceStatus
  provenance?: ProvenanceRef[]
  createdAt?: string
  updatedAt?: string
}

const nowIso = () => new Date().toISOString()

const VALID_STATUS = new Set<EvidenceStatus>(['resolved', 'inferred', 'unresolved'])
const VALID_SOURCE_KIND = new Set<ProvenanceSourceKind>([
  'scene',
  'subsection',
  'chapter',
  'book',
  'research_chunk',
  'research_document',
  'analysis_finding',
  'style_asset',
  'rule_pack',
  'voice_example',
  'unknown'
])

function normalizeStatus(value: unknown): EvidenceStatus {
  return VALID_STATUS.has(value as EvidenceStatus) ? (value as EvidenceStatus) : 'unresolved'
}

function statusRank(status: EvidenceStatus): number {
  if (status === 'unresolved') return 0
  if (status === 'inferred') return 1
  return 2
}

/** Choose the more cautious of two evidence states (never upgrade a claim silently). */
export function combineEvidenceStatus(a: EvidenceStatus, b: EvidenceStatus): EvidenceStatus {
  return statusRank(a) <= statusRank(b) ? a : b
}

export function deriveEvidenceStatus(provenance: ProvenanceRef[]): EvidenceStatus {
  if (!Array.isArray(provenance) || provenance.length === 0) return 'unresolved'
  let status: EvidenceStatus = 'resolved'
  for (const ref of provenance) {
    const value = ref.evidenceStatus ?? (ref.inferred ? 'inferred' : 'unresolved')
    status = combineEvidenceStatus(status, normalizeStatus(value))
  }
  return status
}

function sourceLabel(kind: ProvenanceSourceKind): string {
  switch (kind) {
    case 'scene':
    case 'subsection':
      return 'scene'
    case 'chapter':
      return 'chapter'
    case 'book':
      return 'book'
    case 'research_chunk':
      return 'research chunk'
    case 'research_document':
      return 'research document'
    case 'analysis_finding':
      return 'analysis finding'
    case 'rule_pack':
      return 'rule pack'
    case 'voice_example':
      return 'voice example'
    case 'style_asset':
      return 'style asset'
    default:
      return 'unknown source'
  }
}

async function sourceTextFor(ref: ProvenanceRef): Promise<{ found: boolean; text: string | null }> {
  const kind = ref.sourceKind
  if (!kind || kind === 'unknown') return { found: false, text: null }
  if (kind === 'scene' || kind === 'subsection') {
    if (ref.sourceId == null) return { found: false, text: null }
    const row = await db.subsections.get(ref.sourceId as never)
    if (!row) return { found: false, text: null }
    return { found: true, text: stripHtmlBlock(String(row.content || '')) }
  }
  if (kind === 'chapter') {
    if (ref.sourceId == null) return { found: false, text: null }
    const row = await db.sections.get(ref.sourceId as never)
    if (!row) return { found: false, text: null }
    return { found: true, text: stripHtmlBlock(String(row.content || row.summary || '')) }
  }
  if (kind === 'book') {
    const id = ref.sourceId ?? ref.projectId
    if (id == null) return { found: false, text: null }
    const row = await db.projects.get(id as never)
    if (!row) return { found: false, text: null }
    return { found: true, text: `${row.name || ''}\n${row.description || ''}`.trim() }
  }
  if (kind === 'research_chunk') {
    const id = ref.sourceId ?? ref.chunkId
    if (id == null) return { found: false, text: null }
    const row = await db.researchChunks.get(id as never)
    if (!row) return { found: false, text: null }
    return { found: true, text: String(row.text || row.content || '') }
  }
  if (kind === 'research_document') {
    if (ref.sourceId == null) return { found: false, text: null }
    const row = await db.researchDocuments.get(ref.sourceId as never)
    if (!row) return { found: false, text: null }
    return {
      found: true,
      text: String(row.sourceText || row.content || row.fileName || row.title || '')
    }
  }
  if (kind === 'analysis_finding') {
    if (ref.sourceId == null) return { found: false, text: null }
    const row = await db.analysisFindings.get(ref.sourceId as never)
    if (!row) return { found: false, text: null }
    return { found: true, text: `${row.summary || ''}\n${row.detail || ''}`.trim() }
  }
  if (kind === 'rule_pack') {
    if (ref.sourceId == null) return { found: false, text: null }
    const row = await db.writingRulePacks.get(ref.sourceId as never)
    if (!row) return { found: false, text: null }
    return { found: true, text: `${row.name || ''}\n${row.description || ''}`.trim() }
  }
  if (kind === 'voice_example') {
    if (ref.sourceId == null) return { found: false, text: null }
    const row = await db.voiceExamples.get(ref.sourceId as never)
    if (!row) return { found: false, text: null }
    return { found: true, text: `${row.label || ''}\n${row.text || ''}`.trim() }
  }
  return { found: false, text: null }
}

export async function resolveProvenance(ref: ProvenanceRef): Promise<ProvenanceRef> {
  if (!ref || typeof ref !== 'object') {
    return {
      sourceKind: 'unknown',
      sourceId: null,
      inferred: false,
      inferenceReason: 'Provenance reference is missing or malformed.',
      evidenceStatus: 'unresolved'
    }
  }
  const kind: ProvenanceSourceKind = VALID_SOURCE_KIND.has(ref.sourceKind)
    ? ref.sourceKind
    : 'unknown'
  const base: ProvenanceRef = {
    ...ref,
    sourceKind: kind,
    quote: ref.quote ?? ''
  }
  if (kind === 'unknown') {
    return {
      ...base,
      evidenceStatus: 'unresolved',
      inferenceReason: ref.inferenceReason || 'Source kind is unknown.'
    }
  }
  const result = await sourceTextFor(base)
  if (!result.found) {
    return {
      ...base,
      evidenceStatus: 'unresolved',
      inferenceReason:
        ref.inferenceReason ||
        `${sourceLabel(kind)} source ${String(ref.sourceId ?? '(missing id)')} was not found.`
    }
  }
  let text = result.text ?? ''
  const expectedHash = typeof ref.sourceHash === 'string' && ref.sourceHash ? ref.sourceHash : null
  if (expectedHash) {
    const actualHash = hashContent(text)
    if (actualHash !== expectedHash) {
      return {
        ...base,
        evidenceStatus: 'unresolved',
        inferenceReason: 'Source changed since the finding was recorded (hash mismatch).'
      }
    }
  } else if (text) {
    // Anchor the resolved reference so later edits can be detected.
    base.sourceHash = hashContent(text)
  }
  const quote = String(ref.quote || '').trim()
  let offsets = ref.offsets ?? null
  if (quote) {
    const index = text.indexOf(quote)
    if (index === -1) {
      return {
        ...base,
        evidenceStatus: 'unresolved',
        inferenceReason: 'Quoted excerpt was not found in the source text.'
      }
    }
    if (!offsets) offsets = { start: index, end: index + quote.length }
  }
  const inferred = ref.inferred === true
  return {
    ...base,
    offsets,
    inferred,
    evidenceStatus: inferred ? 'inferred' : 'resolved',
    ...(inferred
      ? { inferenceReason: ref.inferenceReason || 'Reference is inferred rather than verbatim.' }
      : {})
  }
}

export async function createAnalysisRun(input: {
  projectId: string | number
  runId?: string
  kind: string
  startedAt?: string
  summary?: Record<string, unknown> | null
}): Promise<AnalysisRunRow> {
  const ts = input.startedAt ?? nowIso()
  const row: AnalysisRunRow = {
    projectId: input.projectId,
    runId: input.runId || `analysis-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    kind: input.kind,
    status: 'running',
    startedAt: ts,
    finishedAt: null,
    summary: input.summary ?? null,
    error: null,
    createdAt: ts,
    updatedAt: ts
  }
  row.id = (await db.analysisRuns.add(row)) as number
  void appendGenerationCall({
    projectId: row.projectId,
    runId: row.runId,
    checkpointId: null,
    step: 'analysis-run',
    provider: null,
    model: null,
    feature: row.kind === 'book_analysis' ? 'book_analysis' : 'analysis',
    phase: 'analysis',
    tokensState: 'not_applicable',
    costState: 'not_applicable',
    cacheState: 'not_applicable',
    status: 'started',
    pauseReason: null,
    meta: { kind: row.kind },
    timestamp: Number.isFinite(Date.parse(ts)) ? Date.parse(ts) : Date.now()
  }).catch(() => {})
  return row
}

export async function finishAnalysisRun(
  runId: string,
  patch: {
    status: AnalysisRunRow['status']
    summary?: Record<string, unknown> | null
    error?: string | null
    finishedAt?: string
  }
): Promise<AnalysisRunRow | undefined> {
  const row = (await db.analysisRuns.where('runId').equals(runId).first()) as
    AnalysisRunRow | undefined
  if (!row?.id) return undefined
  const finishedAt = patch.finishedAt ?? nowIso()
  const updated = {
    ...row,
    ...patch,
    finishedAt,
    updatedAt: nowIso()
  }
  await db.analysisRuns.update(row.id, updated)
  const startedMs = Date.parse(row.startedAt)
  const finishedMs = Date.parse(finishedAt)
  const status =
    patch.status === 'completed'
      ? 'succeeded'
      : patch.status === 'cancelled'
        ? 'cancelled'
        : 'failed'
  void appendGenerationCall({
    projectId: row.projectId,
    runId: row.runId,
    checkpointId: null,
    step: 'analysis-run',
    provider: null,
    model: null,
    feature: row.kind === 'book_analysis' ? 'book_analysis' : 'analysis',
    phase: 'analysis',
    tokensState: 'not_applicable',
    costState: 'not_applicable',
    cacheState: 'not_applicable',
    status,
    pauseReason: patch.status === 'cancelled' ? 'user_pause' : null,
    durationMs:
      Number.isFinite(startedMs) && Number.isFinite(finishedMs)
        ? Math.max(0, finishedMs - startedMs)
        : null,
    error: patch.error ?? null,
    meta: { kind: row.kind, summary: patch.summary ?? null },
    timestamp: Number.isFinite(finishedMs) ? finishedMs : Date.now()
  }).catch(() => {})
  return updated
}

export async function listAnalysisRuns(projectId: string | number): Promise<AnalysisRunRow[]> {
  const rows = (await db.analysisRuns
    .where('projectId')
    .equals(projectId as never)
    .toArray()) as AnalysisRunRow[]
  return rows.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
}

export async function recordEvidenceFinding(input: EvidenceFindingInput): Promise<EvidenceFinding> {
  const provenance = Array.isArray(input.provenance) ? input.provenance : []
  const resolved = await Promise.all(provenance.map((ref) => resolveProvenance(ref)))
  const derived = deriveEvidenceStatus(resolved)
  const claimed = input.evidenceStatus ? normalizeStatus(input.evidenceStatus) : derived
  const evidenceStatus = combineEvidenceStatus(derived, claimed)
  const ts = nowIso()
  const row: Omit<EvidenceFinding, 'id'> = {
    projectId: input.projectId,
    runId: input.runId ?? null,
    kind: String(input.kind || 'finding'),
    summary: String(input.summary || '').trim() || 'Untitled finding',
    detail: input.detail ?? '',
    confidence: typeof input.confidence === 'number' ? input.confidence : null,
    evidenceStatus,
    provenance: resolved,
    createdAt: input.createdAt ?? ts,
    updatedAt: input.updatedAt ?? input.createdAt ?? ts
  }
  const id = (await db.analysisFindings.add(row)) as number
  return { ...row, id }
}

export async function recordEvidenceFindingsBatch(
  inputs: EvidenceFindingInput[]
): Promise<EvidenceFinding[]> {
  const out: EvidenceFinding[] = []
  for (const input of inputs) out.push(await recordEvidenceFinding(input))
  return out
}

export async function getEvidenceFinding(id: number): Promise<EvidenceFinding | undefined> {
  return (await db.analysisFindings.get(id)) as EvidenceFinding | undefined
}

export async function listEvidenceFindings(
  projectId: string | number,
  filter: EvidenceFindingFilter = {}
): Promise<EvidenceFinding[]> {
  let rows = (await db.analysisFindings
    .where('projectId')
    .equals(projectId as never)
    .toArray()) as EvidenceFinding[]
  rows = rows.filter((row) => {
    if (filter.evidenceStatus && row.evidenceStatus !== filter.evidenceStatus) return false
    if (filter.kind && row.kind !== filter.kind) return false
    if (filter.runId && row.runId !== filter.runId) return false
    return true
  })
  rows.sort(
    (a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || '')) ||
      Number(b.id ?? 0) - Number(a.id ?? 0)
  )
  if (typeof filter.limit === 'number' && filter.limit >= 0) rows = rows.slice(0, filter.limit)
  return rows
}

/** Clear previous book-analysis findings before writing a fresh run's set. */
export async function clearFindingsForKindPrefix(
  projectId: string | number,
  kindPrefix: string
): Promise<void> {
  const rows = (await db.analysisFindings
    .where('projectId')
    .equals(projectId as never)
    .toArray()) as EvidenceFinding[]
  const ids = rows
    .filter((row) => String(row.kind || '').startsWith(kindPrefix) && row.id != null)
    .map((row) => row.id as number)
  if (ids.length) await db.analysisFindings.bulkDelete(ids)
}

export function createEvidenceLedger(): EvidenceLedger {
  return {
    recordFinding(finding: EvidenceFinding) {
      return recordEvidenceFinding({
        projectId: finding.projectId,
        runId: finding.runId ?? null,
        kind: finding.kind,
        summary: finding.summary,
        detail: finding.detail,
        confidence: finding.confidence ?? null,
        evidenceStatus: finding.evidenceStatus,
        provenance: finding.provenance,
        createdAt: finding.createdAt,
        updatedAt: finding.updatedAt
      })
    },
    listFindings(projectId: string | number) {
      return listEvidenceFindings(projectId)
    },
    resolveProvenance(ref: ProvenanceRef) {
      return resolveProvenance(ref)
    }
  }
}

export const evidenceLedger = createEvidenceLedger()
