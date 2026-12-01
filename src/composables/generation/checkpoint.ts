import { getGenRun } from '../../services/db-generation'
import { getPauseReasonCard } from '../../services/generation/pauseReason'

export async function getResumableRun(projectId: any) {
  const run = await getGenRun(projectId)
  if (!run || !run.state) return null
  const state = run.state || {}
  const written = state.writtenCount || 0
  const total = Array.isArray(state.scenePlan) ? state.scenePlan.length : 0
  if (total === 0 || written >= total) return null

  const pauseReason = state.pauseReason ?? null
  const pauseDetail = state.pauseDetail ?? null
  const pauseCard = getPauseReasonCard(pauseReason, pauseDetail)
  const runId = state.runId ?? run.runId ?? null
  const checkpointId = state.checkpointId ?? state.threadId ?? run.checkpointId ?? runId

  return {
    written,
    total,
    updatedAt: run.updatedAt,
    projectId,
    runId,
    checkpointId,
    pauseReason,
    pauseDetail,
    pauseCard,
    phase: state.phase ?? null,
    currentStage: state.currentStage ?? null
  }
}
