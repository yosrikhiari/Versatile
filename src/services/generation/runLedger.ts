import { appendGenerationCall } from '../db-generation-ledger'
import type { GenerationCallRecord, PauseReason } from '../../types/writingQuality'

/**
 * Run-level lifecycle records for the generation call ledger (P1.3).
 *
 * AI/provider calls are logged at the aiService boundary; this helper adds the
 * run controller's own transitions — start, pause, resume, checkpoint, stop and
 * failures — so a run can be reconciled by project/run/checkpoint from the
 * ledger alone. Lifecycle rows are not model calls: token/cost/cache states are
 * `not_applicable`, never `known` with a synthetic zero.
 */
export interface RunLedgerIdentity {
  projectId?: string | number | null
  runId?: string | null
  checkpointId?: string | null
}

export type RunLifecycleStep =
  | 'run-start'
  | 'run-end'
  | 'run-fail'
  | 'run-pause'
  | 'run-resume'
  | 'run-stop'
  | 'run-checkpoint'
  | 'continuation-start'
  | 'continuation-end'

export interface RunLifecycleEvent {
  identity: RunLedgerIdentity
  step: RunLifecycleStep
  status: GenerationCallRecord['status']
  pauseReason?: PauseReason | null
  error?: string | null
  meta?: Record<string, unknown>
  timestamp?: number
}

export function appendRunLifecycleEvent(event: RunLifecycleEvent): Promise<number | null> {
  const { identity } = event
  if (identity.projectId == null && identity.runId == null) return Promise.resolve(null)
  try {
    const append = appendGenerationCall({
      projectId: identity.projectId ?? null,
      runId: identity.runId ?? null,
      checkpointId: identity.checkpointId ?? null,
      step: event.step,
      provider: null,
      model: null,
      feature: 'run_lifecycle',
      phase: 'generation-lifecycle',
      tokensState: 'not_applicable',
      costState: 'not_applicable',
      cacheState: 'not_applicable',
      status: event.status,
      pauseReason: event.pauseReason ?? null,
      error: event.error ?? null,
      meta: event.meta,
      timestamp: event.timestamp ?? Date.now()
    })
    return append && typeof (append as Promise<number>).catch === 'function'
      ? (append as Promise<number>).catch(() => null)
      : Promise.resolve(null)
  } catch {
    return Promise.resolve(null)
  }
}
