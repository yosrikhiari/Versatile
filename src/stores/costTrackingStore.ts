import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { appendGenerationCall } from '../services/db-generation-ledger'
import type { GenerationCallRecord } from '../types/writingQuality'

const LEGACY_STORAGE_KEY = 'versatile-cost-logs'

interface CostLogEntry {
  id: number
  timestamp: number
  model?: string
  provider?: string
  /** Which AI feature incurred the cost (FEATURES.*). */
  feature?: string
  /** Pipeline phase (e.g. 'story-generation', 'polish-analysis', 'spark'). */
  phase?: string
  cost: number
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  /** 'legacy-localStorage' for pre-ledger entries, 'session' for current session. */
  source?: 'legacy-localStorage' | 'session' | 'ledger'
  // Ledger fields (P1.5)
  projectId?: string | number | null
  runId?: string | null
  checkpointId?: string | null
  chapterId?: string | number | null
  sceneId?: string | number | null
  step?: string | null
  status?: string | null
  pauseReason?: import('../types/writingQuality').PauseReason | null
  tokensState?: 'known' | 'unknown' | 'not_applicable' | null
  costState?: 'known' | 'unknown' | 'not_applicable' | null
  cacheState?: 'known' | 'unknown' | 'not_applicable' | null
  cacheHit?: boolean | null
  meta?: Record<string, unknown>
}

interface BreakdownEntry {
  count: number
  totalCost: number
  totalTokens: number
}

interface StringMap<T> {
  [key: string]: T
}

function loadLegacyLogs(): CostLogEntry[] {
  try {
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as Partial<CostLogEntry>[]) : []
    return Array.isArray(parsed)
      ? parsed.map((e) => ({ ...e, source: 'legacy-localStorage' as const }) as CostLogEntry)
      : []
  } catch {
    return []
  }
}

let nextId = 1

export const useCostTrackingStore = defineStore('costTracking', () => {
  const legacyLog = ref<CostLogEntry[]>(loadLegacyLogs())
  const sessionEntries = ref<CostLogEntry[]>([])
  const dataSource = ref<'ledger' | 'compat'>(legacyLog.value.length > 0 ? 'compat' : 'ledger')

  const allEntries = computed(() => [...legacyLog.value, ...sessionEntries.value])
  // Compat: existing consumers read sessionLog as the full log.
  const sessionLog = allEntries

  if (allEntries.value.length > 0) {
    nextId = Math.max(...allEntries.value.map((e: CostLogEntry) => e.id || 0)) + 1
  }

  function logCost(
    entry: Omit<CostLogEntry, 'id' | 'timestamp'>,
    ledger?: {
      projectId?: string | number | null
      runId?: string | null
      checkpointId?: string | null
      chapterId?: string | number | null
      sceneId?: string | number | null
      step?: string | null
      status?: 'started' | 'succeeded' | 'failed' | 'cancelled' | 'paused' | 'resumed'
      pauseReason?: import('../types/writingQuality').PauseReason | null
      durationMs?: number | null
      error?: string | null
      cacheHit?: boolean | null
      cacheState?: 'known' | 'unknown' | 'not_applicable'
      meta?: Record<string, unknown>
    }
  ) {
    const timestamp = Date.now()
    sessionEntries.value.push({
      id: nextId++,
      timestamp,
      ...entry,
      ...(ledger?.meta ? { meta: ledger.meta } : {}),
      source: 'session'
    })
    // Legacy localStorage is read-only/compat only; new data goes to the generation call ledger.
    void appendGenerationCall({
      projectId: ledger?.projectId ?? null,
      runId: ledger?.runId ?? null,
      checkpointId: ledger?.checkpointId ?? null,
      chapterId: ledger?.chapterId ?? null,
      sceneId: ledger?.sceneId ?? null,
      step: ledger?.step ?? null,
      meta: ledger?.meta,
      provider: entry.provider ?? null,
      model: entry.model ?? null,
      feature: entry.feature ?? null,
      phase: entry.phase ?? null,
      promptTokens: entry.promptTokens ?? null,
      completionTokens: entry.completionTokens ?? null,
      totalTokens: entry.totalTokens ?? null,
      tokensState:
        entry.promptTokens != null || entry.completionTokens != null || entry.totalTokens != null
          ? 'known'
          : 'unknown',
      cost: entry.cost ?? null,
      costState: entry.cost != null ? 'known' : 'unknown',
      cacheHit: ledger?.cacheHit ?? null,
      cacheState: ledger?.cacheState ?? 'unknown',
      status: ledger?.status ?? 'succeeded',
      pauseReason: ledger?.pauseReason ?? null,
      durationMs: ledger?.durationMs ?? null,
      error: ledger?.error ?? null,
      timestamp
    }).catch(() => {})
  }

  const sessionTotal = computed(() =>
    sessionLog.value.reduce((sum: number, e: CostLogEntry) => sum + e.cost, 0)
  )

  const totalPromptTokens = computed(() =>
    sessionLog.value.reduce((sum: number, e: CostLogEntry) => sum + (e.promptTokens || 0), 0)
  )

  const totalCompletionTokens = computed(() =>
    sessionLog.value.reduce((sum: number, e: CostLogEntry) => sum + (e.completionTokens || 0), 0)
  )

  const totalTokens = computed(() => totalPromptTokens.value + totalCompletionTokens.value)

  const breakdownByModel = computed(() => {
    const map: StringMap<BreakdownEntry> = {}
    for (const e of sessionLog.value) {
      const key = e.model || 'unknown'
      if (!map[key]) map[key] = { count: 0, totalCost: 0, totalTokens: 0 }
      map[key].count++
      map[key].totalCost += e.cost
      map[key].totalTokens += e.totalTokens || 0
    }
    return map
  })

  const breakdownByProvider = computed(() => {
    const map: StringMap<BreakdownEntry> = {}
    for (const e of sessionLog.value) {
      const key = e.provider || 'unknown'
      if (!map[key]) map[key] = { count: 0, totalCost: 0, totalTokens: 0 }
      map[key].count++
      map[key].totalCost += e.cost
      map[key].totalTokens += e.totalTokens || 0
    }
    return map
  })

  const breakdownByFeature = computed(() => {
    const map: StringMap<BreakdownEntry> = {}
    for (const e of sessionLog.value) {
      const key = e.feature || 'unknown'
      if (!map[key]) map[key] = { count: 0, totalCost: 0, totalTokens: 0 }
      map[key].count++
      map[key].totalCost += e.cost
      map[key].totalTokens += e.totalTokens || 0
    }
    return map
  })

  const breakdownByPhase = computed(() => {
    const map: StringMap<BreakdownEntry> = {}
    for (const e of sessionLog.value) {
      const key = e.phase || 'unknown'
      if (!map[key]) map[key] = { count: 0, totalCost: 0, totalTokens: 0 }
      map[key].count++
      map[key].totalCost += e.cost
      map[key].totalTokens += e.totalTokens || 0
    }
    return map
  })

  function displayCostBreakdown() {
    console.table({
      'Total Cost': `$${sessionTotal.value.toFixed(6)}`,
      'By Model': Object.fromEntries(
        Object.entries(breakdownByModel.value).map(([k, v]) => [
          k,
          `$${v.totalCost.toFixed(6)} (${v.count} calls)`
        ])
      ),
      'By Provider': Object.fromEntries(
        Object.entries(breakdownByProvider.value).map(([k, v]) => [
          k,
          `$${v.totalCost.toFixed(6)} (${v.count} calls)`
        ])
      ),
      'By Feature': Object.fromEntries(
        Object.entries(breakdownByFeature.value).map(([k, v]) => [
          k,
          `$${v.totalCost.toFixed(6)} (${v.count} calls)`
        ])
      ),
      'By Phase': Object.fromEntries(
        Object.entries(breakdownByPhase.value).map(([k, v]) => [
          k,
          `$${v.totalCost.toFixed(6)} (${v.count} calls)`
        ])
      )
    })
  }

  function clearSession() {
    sessionEntries.value = []
    legacyLog.value = []
    dataSource.value = 'ledger'
    try {
      localStorage.removeItem(LEGACY_STORAGE_KEY)
    } catch {}
  }

  async function hydrateFromLedger(projectId?: string | number | null) {
    const { db } = await import('../services/db-core')
    if (!db) return
    let rows: GenerationCallRecord[] = []
    if (projectId != null) {
      rows = await db.generationCallLedger.where('projectId').equals(projectId).toArray()
    } else {
      rows = await db.generationCallLedger.toArray()
    }
    rows.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
    legacyLog.value = []
    sessionEntries.value = rows.map((r) => ({
      id: nextId++,
      timestamp: r.timestamp || Date.now(),
      model: r.model ?? undefined,
      provider: r.provider ?? undefined,
      feature: r.feature ?? undefined,
      phase: r.phase ?? undefined,
      cost: Number(r.cost || 0),
      promptTokens: r.promptTokens ?? undefined,
      completionTokens: r.completionTokens ?? undefined,
      totalTokens: r.totalTokens ?? undefined,
      source: 'ledger' as const,
      projectId: r.projectId ?? null,
      runId: r.runId ?? null,
      checkpointId: r.checkpointId ?? null,
      chapterId: r.chapterId ?? null,
      sceneId: r.sceneId ?? null,
      step: r.step ?? null,
      status: r.status ?? null,
      tokensState: (r.tokensState as CostLogEntry['tokensState']) ?? null,
      costState: (r.costState as CostLogEntry['costState']) ?? null,
      cacheState: (r.cacheState as CostLogEntry['cacheState']) ?? null,
      cacheHit: r.cacheHit ?? null,
      meta: r.meta
    }))
    dataSource.value = 'ledger'
  }

  return {
    sessionLog,
    sessionEntries,
    legacyLog,
    allEntries,
    dataSource,
    hydrateFromLedger,
    logCost,
    sessionTotal,
    totalPromptTokens,
    totalCompletionTokens,
    totalTokens,
    breakdownByModel,
    breakdownByProvider,
    breakdownByFeature,
    breakdownByPhase,
    displayCostBreakdown,
    clearSession
  }
})
