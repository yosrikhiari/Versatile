import type {
  CompiledRuleSet,
  RulePreviewFinding,
  RulePreviewResult,
  VoiceExample,
  WritingRule,
  WritingRulePack
} from '../types/writingQuality'

/**
 * RulePackCompiler (P2.2).
 *
 * Pure compiler: resolves enabled scoped packs/rules/examples deterministically
 * and produces prompt constraints, deterministic check descriptors, and LLM
 * judge descriptors. No DB access, no manuscript writes.
 */

export interface CompileRuleSetInput {
  packs: WritingRulePack[]
  rules: WritingRule[]
  examples: VoiceExample[]
  /** Optional token budget for voice examples (approx chars/4). */
  maxVoiceTokens?: number | null
}

function approxTokens(text: string): number {
  if (!text) return 0
  return Math.max(1, Math.ceil(text.length / 4))
}

/**
 * W1 scope precedence: project packs outrank style-asset packs, which outrank
 * the global baseline. Within a scope, the numeric `precedence` tiebreaks, then
 * stable id order. (Project voice/bible explicit constraints sit above all of
 * these in the generation context assembly and are not modeled as rule packs.)
 */
const SCOPE_RANK: Record<WritingRulePack['scope'], number> = {
  project: 3,
  style_asset: 2,
  global: 1
}

/**
 * Default token budget for voice-example injection. Keeps the compiled example
 * set small so prompts stay bounded; callers may override per surface.
 */
export const DEFAULT_MAX_VOICE_TOKENS = 600

function sortPacks(packs: WritingRulePack[]): WritingRulePack[] {
  return [...packs].sort(
    (a, b) =>
      (SCOPE_RANK[b.scope] ?? 0) - (SCOPE_RANK[a.scope] ?? 0) ||
      (b.precedence ?? 0) - (a.precedence ?? 0) ||
      Number(a.id ?? 0) - Number(b.id ?? 0)
  )
}

export function compileRuleSet(input: CompileRuleSetInput): CompiledRuleSet {
  const activePacks = sortPacks((input.packs || []).filter((p) => p.enabled !== false))
  const packIds = activePacks.map((p) => Number(p.id)).filter((n) => Number.isFinite(n))
  const packIdSet = new Set(packIds)

  const rules = (input.rules || []).filter(
    (r) => r.enabled !== false && packIdSet.has(Number(r.packId))
  )
  const byKey = new Map<string, WritingRule[]>()
  for (const r of rules) {
    const list = byKey.get(r.key) || []
    list.push(r)
    byKey.set(r.key, list)
  }

  // Order rules by pack precedence (activePacks order) then key.
  const packOrder = new Map<number, number>()
  activePacks.forEach((p, i) => packOrder.set(Number(p.id), i))
  const sortedRules = [...rules].sort((a, b) => {
    const pa = packOrder.get(Number(a.packId)) ?? 9999
    const pb = packOrder.get(Number(b.packId)) ?? 9999
    return pa - pb || a.key.localeCompare(b.key) || Number(a.id ?? 0) - Number(b.id ?? 0)
  })

  const winners: WritingRule[] = []
  const conflicts: CompiledRuleSet['conflicts'] = []
  const seenKeys = new Set<string>()
  for (const r of sortedRules) {
    if (seenKeys.has(r.key)) continue
    seenKeys.add(r.key)
    const group = (byKey.get(r.key) || []).filter((x) => x.id !== r.id)
    winners.push(r)
    if (group.length > 0) {
      conflicts.push({
        key: r.key,
        winnerRuleId: r.id != null ? Number(r.id) : undefined,
        loserRuleIds: group.map((g) => Number(g.id)).filter((n) => Number.isFinite(n)),
        reason: 'higher precedence pack wins'
      })
    }
  }

  const promptConstraints = winners
    .filter((r) => typeof r.instruction === 'string' && r.instruction.trim().length > 0)
    .map((r) => r.instruction!.trim())
  const deterministicRuleKeys = winners.filter((r) => r.mode === 'deterministic').map((r) => r.key)
  const llmJudgeRuleKeys = winners.filter((r) => r.mode === 'llm_judge').map((r) => r.key)

  // Voice examples: enabled, in active packs (or packless but included explicitly), stable order.
  let voiceExamples = (input.examples || []).filter((e) => e.enabled !== false)
  voiceExamples = voiceExamples.filter((e) => e.packId == null || packIdSet.has(Number(e.packId)))
  voiceExamples = [...voiceExamples].sort((a, b) => {
    const pa = a.packId == null ? 9999 : (packOrder.get(Number(a.packId)) ?? 9999)
    const pb = b.packId == null ? 9999 : (packOrder.get(Number(b.packId)) ?? 9999)
    return pa - pb || a.label.localeCompare(b.label) || Number(a.id ?? 0) - Number(b.id ?? 0)
  })

  const maxVoiceTokens = typeof input.maxVoiceTokens === 'number' ? input.maxVoiceTokens : null
  if (maxVoiceTokens != null) {
    let used = 0
    const selected: VoiceExample[] = []
    for (const ex of voiceExamples) {
      const t = ex.budgetTokens ?? approxTokens(ex.text)
      if (used + t > maxVoiceTokens && selected.length > 0) continue
      if (used + t > maxVoiceTokens && selected.length === 0) {
        // keep first if it alone exceeds budget? skip to avoid blowing budget
        continue
      }
      selected.push(ex)
      used += t
      if (used >= maxVoiceTokens) break
    }
    voiceExamples = selected
  }

  return {
    packIds,
    rules: winners,
    voiceExamples,
    promptConstraints,
    deterministicRuleKeys,
    llmJudgeRuleKeys,
    conflicts
  }
}

function runDeterministicRule(text: string, rule: WritingRule): RulePreviewFinding[] {
  const config = rule.checkConfig ?? {}
  const pattern = typeof config.pattern === 'string' ? config.pattern : null
  if (!pattern) return []
  let re: RegExp
  try {
    re = new RegExp(pattern, typeof config.flags === 'string' ? config.flags : 'i')
  } catch {
    return [
      {
        ruleId: rule.id != null ? Number(rule.id) : undefined,
        key: rule.key,
        mode: 'deterministic',
        severity: 'warn',
        message: `Invalid rule pattern for ${rule.key}`,
        detail: pattern
      }
    ]
  }
  if (!re.test(text)) return []
  return [
    {
      ruleId: rule.id != null ? Number(rule.id) : undefined,
      key: rule.key,
      mode: rule.mode,
      severity: rule.severity,
      message: rule.label || rule.key,
      detail: rule.rationale || rule.instruction || undefined
    }
  ]
}

export function previewRuleSet(text: string, compiled: CompiledRuleSet): RulePreviewResult {
  const deterministicFindings: RulePreviewFinding[] = []
  for (const rule of compiled.rules) {
    if (rule.mode !== 'deterministic') continue
    deterministicFindings.push(...runDeterministicRule(text || '', rule))
  }

  const advisoryFindings: RulePreviewFinding[] = []
  const unknownFindings: RulePreviewFinding[] = []
  for (const rule of compiled.rules) {
    if (rule.mode !== 'llm_judge') continue
    unknownFindings.push({
      ruleId: rule.id != null ? Number(rule.id) : undefined,
      key: rule.key,
      mode: 'llm_judge',
      severity: rule.severity,
      message: `${rule.label || rule.key} (LLM judge not run in preview)`,
      detail: rule.instruction || rule.rationale || undefined
    })
  }

  return { deterministicFindings, advisoryFindings, unknownFindings, compiled }
}

export function createRulePackCompiler() {
  return {
    compile(context: CompileRuleSetInput) {
      return compileRuleSet(context)
    },
    preview(text: string, context: CompileRuleSetInput) {
      return previewRuleSet(text, compileRuleSet(context))
    }
  }
}
