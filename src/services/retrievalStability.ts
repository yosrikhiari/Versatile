import type { RetrievalTrace, RetrievalTraceCandidate } from '../types/writingQuality'
import { createRetrievalInspector } from './retrievalInspector'

/**
 * Dev-only retrieval/citation stability check (P4.6, inspired by ragcitecheck).
 * Compares selected chunk ids and provenance across reruns/configs and flags
 * unstable citations or null evidence. Never a production blocker; traces
 * are not persisted by this utility.
 */

export interface TracedRun {
  label: string
  trace: RetrievalTrace
}

export interface RetrievalStabilityReport {
  runs: number
  runLabels: string[]
  stable: boolean
  stableChunkIds: Array<string | number>
  unstableChunkIds: Array<string | number>
  nullEvidenceRuns: string[]
  missingProvenance: Array<{ run: string; chunkId: string | number }>
  persistedAny: boolean
  outputByRun: Array<{ label: string; selectedChunkIds: Array<string | number> }>
  note: string
}

function key(id: string | number): string {
  return `${typeof id}:${String(id)}`
}

export function compareRetrievalTraces(runs: TracedRun[]): RetrievalStabilityReport {
  const list = Array.isArray(runs) ? runs : []
  const runLabels = list.map((r) => r.label)
  const nullEvidenceRuns: string[] = []
  const missingProvenance: Array<{ run: string; chunkId: string | number }> = []
  const persistedAny = list.some((r) => r.trace?.persisted === true)
  const sets: Array<Set<string>> = []
  const firstValue = new Map<string, string | number>()
  const union = new Set<string>()

  for (const run of list) {
    const trace = run.trace
    const selected = Array.isArray(trace?.selectedChunkIds) ? trace.selectedChunkIds : []
    if (selected.length === 0) nullEvidenceRuns.push(run.label)
    const set = new Set<string>()
    const candidateById = new Map<string, RetrievalTraceCandidate>()
    for (const candidate of trace?.candidates || []) {
      candidateById.set(key(candidate.chunkId), candidate)
    }
    for (const id of selected) {
      const k = key(id)
      set.add(k)
      union.add(k)
      if (!firstValue.has(k)) firstValue.set(k, id)
      const candidate = candidateById.get(k)
      if (!candidate || !candidate.provenance) {
        missingProvenance.push({ run: run.label, chunkId: id })
      }
    }
    sets.push(set)
  }

  let intersection: Set<string> | null = sets.length ? new Set(sets[0]) : new Set()
  for (const set of sets.slice(1)) {
    for (const k of [...intersection]) if (!set.has(k)) intersection.delete(k)
  }
  const stableKeys = intersection || new Set<string>()
  const stableChunkIds = [...stableKeys].map((k) => firstValue.get(k) as string | number)
  const unstableChunkIds = [...union]
    .filter((k) => !stableKeys.has(k))
    .map((k) => firstValue.get(k) as string | number)

  const stable =
    list.length > 0 &&
    unstableChunkIds.length === 0 &&
    nullEvidenceRuns.length === 0 &&
    missingProvenance.length === 0

  return {
    runs: list.length,
    runLabels,
    stable,
    stableChunkIds,
    unstableChunkIds,
    nullEvidenceRuns,
    missingProvenance,
    persistedAny,
    outputByRun: list.map((r) => ({
      label: r.label,
      selectedChunkIds: Array.isArray(r.trace?.selectedChunkIds)
        ? [...r.trace.selectedChunkIds]
        : []
    })),
    note: 'Evaluation signal only: citation stability compares retrieval outputs across reruns/configs; it is not a quality gate.'
  }
}

export interface StabilityConfig {
  label: string
  scope?: Record<string, unknown>
}

export async function runRetrievalStabilityCheck(options: {
  queries: string[]
  scope: Record<string, unknown>
  runs?: number
  configs?: StabilityConfig[]
  inspector?: {
    inspect: (query: string, scope: Record<string, unknown>) => Promise<RetrievalTrace>
  }
}): Promise<RetrievalStabilityReport> {
  const queries = (options.queries || []).filter((q) => String(q || '').trim())
  const runs = Math.max(1, Math.floor(options.runs || 1))
  const configs =
    Array.isArray(options.configs) && options.configs.length
      ? options.configs
      : [{ label: 'default', scope: {} }]
  const inspector = options.inspector || createRetrievalInspector()
  const traced: TracedRun[] = []
  for (const config of configs) {
    for (const query of queries) {
      for (let i = 1; i <= runs; i++) {
        const trace = await inspector.inspect(query, {
          ...(options.scope || {}),
          ...(config.scope || {}),
          persist: false
        })
        // This is a non-persisting dev utility; never keep persisted traces.
        traced.push({
          label: `${config.label}:${query}#${i}`,
          trace: { ...trace, persisted: false }
        })
      }
    }
  }
  return compareRetrievalTraces(traced)
}
