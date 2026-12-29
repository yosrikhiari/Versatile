import type { GuardFunction, GuardrailContext, GuardrailResult } from '../types'
import type { CompiledRuleSet, WritingRule } from '../../types/writingQuality'
import { compileRuleSet } from '../../services/writingRuleCompiler'

/**
 * Deterministic expression-constraint guard (P2.3).
 *
 * Checks AI output for configurable writing-expression constraints. Rules come
 * from the compiled rule-pack seam when available, plus a small built-in set.
 * Findings are detective (warn), never authorship-probability claims.
 */

export interface ExpressionConstraintGuardOptions {
  getCompiledRules?: (
    context: GuardrailContext
  ) => CompiledRuleSet | null | undefined | Promise<CompiledRuleSet | null | undefined>
  /** Include built-in defaults when no compiled rules are supplied. Default true. */
  includeDefaults?: boolean
}

const BUILTIN_RULES: WritingRule[] = [
  {
    packId: 0,
    kind: 'expression_constraint',
    mode: 'deterministic',
    severity: 'warn',
    enabled: true,
    key: 'vague_summary',
    label: 'Vague summary',
    rationale: 'Prefer concrete action/detail over vague summary phrasing.',
    instruction: 'Replace vague summary phrasing with concrete, scene-level detail.',
    checkConfig: {
      pattern: '\\b(somehow|one way or another|in the end everything|things happened)\\b',
      flags: 'i'
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    packId: 0,
    kind: 'expression_constraint',
    mode: 'deterministic',
    severity: 'warn',
    enabled: true,
    key: 'over_explanation',
    label: 'Over-explanation',
    rationale: 'Show meaning through scene evidence instead of explaining it to the reader.',
    instruction: 'Avoid explanatory meta-commentary; let the scene carry the meaning.',
    checkConfig: {
      pattern: '\\b(in other words|what this means is|as you can see)\\b',
      flags: 'i'
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    packId: 0,
    kind: 'expression_constraint',
    mode: 'deterministic',
    severity: 'warn',
    enabled: true,
    key: 'repeated_cadence',
    label: 'Repeated sentence cadence',
    rationale: 'Repeated sentence openings can flatten rhythm.',
    instruction: 'Vary sentence openings when the same start repeats.',
    checkConfig: { pattern: '(?:^|[.!?]\\s+)(\\w+)(?:\\s+\\w+){0,6}[.!?]\\s+\\1\\b', flags: 'im' },
    createdAt: '',
    updatedAt: ''
  }
]

const DEFAULT_COMPILED = compileRuleSet({
  packs: [
    {
      id: 0,
      name: 'Built-in expression constraints',
      scope: 'global',
      enabled: true,
      precedence: 0,
      version: 1,
      createdAt: '',
      updatedAt: ''
    }
  ],
  rules: BUILTIN_RULES,
  examples: []
})

function extractText(data: unknown): string {
  if (typeof data === 'string') return data
  if (!data || typeof data !== 'object') return ''
  const row = data as Record<string, unknown>
  for (const key of ['text', 'content', 'output', 'draft', 'message']) {
    const v = row[key]
    if (typeof v === 'string' && v.trim()) return v
  }
  return ''
}

function toResult(
  rule: WritingRule,
  layer: GuardrailContext['layer'],
  contextId?: string
): GuardrailResult {
  return {
    kind: 'expression_constraint',
    passed: false,
    // Warn-first (P2.5): expression constraints report as detective.
    severity: 'detective',
    message: rule.label || rule.key,
    details: {
      ruleKey: rule.key,
      rationale: rule.rationale || undefined,
      instruction: rule.instruction || undefined,
      mode: rule.mode
    },
    layer,
    contextId,
    timestamp: Date.now()
  }
}

export function createExpressionConstraintGuard(
  options: ExpressionConstraintGuardOptions = {}
): GuardFunction {
  return async (context: GuardrailContext): Promise<GuardrailResult[]> => {
    if (context.layer !== 'ai_output') return []
    const text = extractText(context.data)
    if (!text.trim()) return []

    let compiled = options.getCompiledRules ? await options.getCompiledRules(context) : null
    if (!compiled) {
      compiled = options.includeDefaults === false ? null : DEFAULT_COMPILED
    }
    if (!compiled) return []

    const results: GuardrailResult[] = []
    for (const rule of compiled.rules) {
      if (rule.mode !== 'deterministic') continue
      const pattern =
        typeof rule.checkConfig?.pattern === 'string' ? rule.checkConfig.pattern : null
      if (!pattern) continue
      let re: RegExp
      try {
        re = new RegExp(
          pattern,
          typeof rule.checkConfig?.flags === 'string' ? rule.checkConfig.flags : 'i'
        )
      } catch {
        continue
      }
      if (re.test(text)) {
        results.push(toResult(rule, context.layer, context.sceneId))
      }
    }
    return results
  }
}
