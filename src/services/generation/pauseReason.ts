import type { PauseReason } from '../../types/writingQuality'

export interface PauseReasonCardInfo {
  reason: PauseReason
  title: string
  detail: string
  impact: string
  nextAction: string
  /** Optional deep link target, e.g. a panel key or route. */
  deepLink?: { label: string; panel?: string; href?: string }
}

const REASON_INFO: Record<PauseReason, Omit<PauseReasonCardInfo, 'reason' | 'detail'>> = {
  user_pause: {
    title: 'Paused by you',
    impact: 'Finished scenes are saved. The run is holding its place at the last safe boundary.',
    nextAction: 'Continue when ready; the run will resume from the same checkpoint.',
    deepLink: { label: 'Open activity', panel: 'activity' }
  },
  budget_limit: {
    title: 'Paused at budget limit',
    impact:
      'Generation stopped before spending over the configured budget. Completed scenes remain saved.',
    nextAction: 'Review usage/costs, adjust limits or provider, then continue.',
    deepLink: { label: 'View usage', panel: 'cost' }
  },
  provider_error: {
    title: 'Paused after provider error',
    impact:
      'The provider call failed. Completed scenes are safe; the current step was not committed as complete.',
    nextAction: 'Check provider settings/connectivity, then continue from the same checkpoint.',
    deepLink: { label: 'Check AI settings', panel: 'settings' }
  },
  rate_limit: {
    title: 'Paused by rate limit',
    impact: 'The provider asked for backoff. No completed scene was discarded.',
    nextAction: 'Wait a moment or switch provider/model, then continue.',
    deepLink: { label: 'View usage', panel: 'cost' }
  },
  context_limit: {
    title: 'Paused at context limit',
    impact: 'The model context was too small for the next step. Completed scenes remain saved.',
    nextAction: 'Reduce context size or switch to a larger-context model, then continue.',
    deepLink: { label: 'Check AI settings', panel: 'settings' }
  },
  guardrail_block: {
    title: 'Paused by guardrail',
    impact:
      'A guardrail blocked the next step. Completed scenes remain saved; nothing was silently discarded.',
    nextAction: 'Review the guardrail issue, adjust rules/input, then continue.',
    deepLink: { label: 'Open activity', panel: 'activity' }
  },
  unknown: {
    title: 'Generation paused',
    impact: 'The run stopped at a checkpoint. Completed scenes remain saved.',
    nextAction: 'Continue from the checkpoint or inspect activity for details.',
    deepLink: { label: 'Open activity', panel: 'activity' }
  }
}

export function getPauseReasonCard(
  reason?: PauseReason | null,
  detail?: string | null
): PauseReasonCardInfo {
  const normalized: PauseReason = reason && reason in REASON_INFO ? reason : 'unknown'
  const info = REASON_INFO[normalized]
  return {
    reason: normalized,
    title: info.title,
    detail: detail?.trim() || defaultDetail(normalized),
    impact: info.impact,
    nextAction: info.nextAction,
    deepLink: info.deepLink
  }
}

function defaultDetail(reason: PauseReason): string {
  switch (reason) {
    case 'user_pause':
      return 'You paused the run. It can continue from the same checkpoint.'
    case 'budget_limit':
      return 'The run reached its configured budget limit.'
    case 'provider_error':
      return 'The AI provider returned an error during generation.'
    case 'rate_limit':
      return 'The AI provider rate-limited the request.'
    case 'context_limit':
      return 'The next request exceeded the available context window.'
    case 'guardrail_block':
      return 'A guardrail prevented the next generation step.'
    default:
      return 'The run was paused before completion.'
  }
}

export function formatPauseReasonLabel(reason?: PauseReason | null): string {
  return getPauseReasonCard(reason).title
}
