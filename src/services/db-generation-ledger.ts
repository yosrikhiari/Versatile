import { db } from './db-core'
import type { GenerationCallRecord, LedgerValueState } from '../types/writingQuality'

/**
 * Append-only generation call ledger (local-only, schema v61).
 *
 * Authoritative source for AI call/run telemetry. Records are never mutated by
 * API; corrections should be represented as additional records. This table is
 * intentionally not in SYNC_ENTITIES until a privacy/sync contract exists.
 */

export type GenerationCallRow = GenerationCallRecord & { id: number }

export interface GenerationCallFilter {
  projectId?: string | number | null
  runId?: string | null
  chapterId?: string | number | null
  sceneId?: string | number | null
  step?: string | null
  provider?: string | null
  model?: string | null
  feature?: string | null
  phase?: string | null
  status?: GenerationCallRecord['status'] | null
  limit?: number
}

export interface GenerationCallSummary {
  totalCalls: number
  knownTotalTokens: number
  unknownTokenCalls: number
  knownPromptTokens: number
  knownCompletionTokens: number
  knownCost: number
  unknownCostCalls: number
  knownCacheCalls: number
  cacheHits: number
  cacheMisses: number
  unknownCacheCalls: number
  byStatus: Record<string, number>
}

function normalizeState(value: unknown, fallback: LedgerValueState = 'unknown'): LedgerValueState {
  return value === 'known' || value === 'unknown' || value === 'not_applicable' ? value : fallback
}

function normalizeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function normalizeRecord(
  record: Omit<GenerationCallRecord, 'id'>
): Omit<GenerationCallRecord, 'id'> {
  const tokensState = normalizeState(record.tokensState)
  const costState = normalizeState(record.costState)
  const cacheState = normalizeState(record.cacheState)
  const timestamp =
    typeof record.timestamp === 'number' && Number.isFinite(record.timestamp)
      ? record.timestamp
      : Date.now()

  return {
    projectId: record.projectId ?? null,
    runId: record.runId ?? null,
    checkpointId: record.checkpointId ?? null,
    chapterId: record.chapterId ?? null,
    sceneId: record.sceneId ?? null,
    step: record.step ?? null,
    provider: record.provider ?? null,
    model: record.model ?? null,
    feature: record.feature ?? null,
    phase: record.phase ?? null,
    promptTokens: tokensState === 'known' ? normalizeNumber(record.promptTokens) : null,
    completionTokens: tokensState === 'known' ? normalizeNumber(record.completionTokens) : null,
    totalTokens: tokensState === 'known' ? normalizeNumber(record.totalTokens) : null,
    tokensState,
    cost: costState === 'known' ? normalizeNumber(record.cost) : null,
    costState,
    cacheHit:
      cacheState === 'known'
        ? typeof record.cacheHit === 'boolean'
          ? record.cacheHit
          : null
        : null,
    cacheState,
    status: record.status,
    durationMs: normalizeNumber(record.durationMs),
    error: record.error ?? null,
    pauseReason: record.pauseReason ?? null,
    meta: record.meta && typeof record.meta === 'object' ? record.meta : undefined,
    timestamp
  }
}

export async function appendGenerationCall(
  record: Omit<GenerationCallRecord, 'id'>
): Promise<number> {
  const row = normalizeRecord(record)
  return (await db.generationCallLedger.add(row)) as number
}

export async function getGenerationRun(runId: string): Promise<GenerationCallRow[]> {
  if (!runId) return []
  const rows = (await db.generationCallLedger
    .where('runId')
    .equals(runId)
    .sortBy('timestamp')) as GenerationCallRow[]
  return rows
}

export async function listGenerationCallsByProject(
  projectId: string | number,
  filter: Omit<GenerationCallFilter, 'projectId'> = {}
): Promise<GenerationCallRow[]> {
  if (projectId == null) return []
  let rows = (await db.generationCallLedger
    .where('projectId')
    .equals(projectId)
    .sortBy('timestamp')) as GenerationCallRow[]

  if (filter.runId != null) rows = rows.filter((r) => r.runId === filter.runId)
  if (filter.chapterId != null) rows = rows.filter((r) => r.chapterId === filter.chapterId)
  if (filter.sceneId != null) rows = rows.filter((r) => r.sceneId === filter.sceneId)
  if (filter.step != null) rows = rows.filter((r) => r.step === filter.step)
  if (filter.provider != null) rows = rows.filter((r) => r.provider === filter.provider)
  if (filter.model != null) rows = rows.filter((r) => r.model === filter.model)
  if (filter.feature != null) rows = rows.filter((r) => r.feature === filter.feature)
  if (filter.phase != null) rows = rows.filter((r) => r.phase === filter.phase)
  if (filter.status != null) rows = rows.filter((r) => r.status === filter.status)

  rows = rows.reverse() // newest first for UI
  if (typeof filter.limit === 'number' && filter.limit >= 0) rows = rows.slice(0, filter.limit)
  return rows
}

export async function summarizeGenerationCalls(
  filter: GenerationCallFilter = {}
): Promise<GenerationCallSummary> {
  let rows: GenerationCallRow[]
  if (filter.projectId != null) {
    rows = await listGenerationCallsByProject(filter.projectId, { ...filter, limit: undefined })
  } else if (filter.runId != null) {
    rows = await getGenerationRun(filter.runId)
  } else {
    rows = (await db.generationCallLedger.toArray()) as GenerationCallRow[]
  }

  // listByProject returns newest-first; order does not affect summary
  if (filter.runId != null && filter.projectId == null) {
    if (filter.step != null) rows = rows.filter((r) => r.step === filter.step)
    if (filter.status != null) rows = rows.filter((r) => r.status === filter.status)
  }

  const summary: GenerationCallSummary = {
    totalCalls: rows.length,
    knownTotalTokens: 0,
    unknownTokenCalls: 0,
    knownPromptTokens: 0,
    knownCompletionTokens: 0,
    knownCost: 0,
    unknownCostCalls: 0,
    knownCacheCalls: 0,
    cacheHits: 0,
    cacheMisses: 0,
    unknownCacheCalls: 0,
    byStatus: {}
  }

  for (const row of rows) {
    summary.byStatus[row.status] = (summary.byStatus[row.status] || 0) + 1

    if (row.tokensState === 'known') {
      summary.knownTotalTokens += row.totalTokens ?? 0
      summary.knownPromptTokens += row.promptTokens ?? 0
      summary.knownCompletionTokens += row.completionTokens ?? 0
    } else if (row.tokensState === 'unknown') {
      summary.unknownTokenCalls += 1
    }

    if (row.costState === 'known') {
      summary.knownCost += row.cost ?? 0
    } else if (row.costState === 'unknown') {
      summary.unknownCostCalls += 1
    }

    if (row.cacheState === 'known') {
      summary.knownCacheCalls += 1
      if (row.cacheHit === true) summary.cacheHits += 1
      if (row.cacheHit === false) summary.cacheMisses += 1
    } else if (row.cacheState === 'unknown') {
      summary.unknownCacheCalls += 1
    }
  }

  return summary
}
