import { describe, it, expect } from 'vitest'
import { createExpressionConstraintGuard } from '@/guardrails/guards/expressionConstraintGuard'
import { compileRuleSet } from '@/services/writingRuleCompiler'

function context(text, metadata = {}) {
  return {
    layer: 'ai_output',
    data: { text },
    metadata,
    sceneId: 's1'
  }
}

describe('expression_constraint guard (P2.3)', () => {
  it('flags built-in vague summary / over-explanation patterns', async () => {
    const guard = createExpressionConstraintGuard()
    const results = await guard(
      context(
        'Somehow everything worked out. In other words, what this means is that the problem was solved.'
      )
    )
    const keys = results.filter((r) => !r.passed).map((r) => r.details?.ruleKey)
    expect(keys).toContain('vague_summary')
    expect(keys).toContain('over_explanation')
    expect(results.every((r) => r.kind === 'expression_constraint')).toBe(true)
    expect(results.every((r) => r.severity === 'detective')).toBe(true)
  })

  it('uses compiled deterministic rules from compiler seam', async () => {
    const compiled = compileRuleSet({
      packs: [
        {
          id: 1,
          name: 'P',
          scope: 'project',
          projectId: 'p1',
          enabled: true,
          precedence: 1,
          version: 1,
          createdAt: '',
          updatedAt: ''
        }
      ],
      rules: [
        {
          id: 1,
          packId: 1,
          kind: 'expression_constraint',
          mode: 'deterministic',
          severity: 'warn',
          enabled: true,
          key: 'no_suddenly',
          label: 'Avoid suddenly',
          instruction: 'Do not use suddenly.',
          checkConfig: { pattern: '\\bsuddenly\\b', flags: 'i' },
          createdAt: '',
          updatedAt: ''
        }
      ],
      examples: []
    })

    const guard = createExpressionConstraintGuard({
      getCompiledRules: () => compiled,
      includeDefaults: false
    })
    const results = await guard(context('Suddenly, the door opened.'))
    expect(results).toHaveLength(1)
    expect(results[0].passed).toBe(false)
    expect(results[0].details.ruleKey).toBe('no_suddenly')
    expect(results[0].message).toContain('Avoid suddenly')
  })

  it('passes clean text', async () => {
    const guard = createExpressionConstraintGuard()
    const results = await guard(context('The kettle clicked off. Mina waited by the sink.'))
    expect(results).toEqual([])
  })
})
