import { describe, it, expect } from 'vitest'
import { compileRuleSet, previewRuleSet } from '@/services/writingRuleCompiler'

function pack(overrides = {}) {
  return {
    id: 1,
    name: 'Pack',
    scope: 'project',
    projectId: 'p1',
    enabled: true,
    precedence: 10,
    version: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides
  }
}

function rule(overrides = {}) {
  return {
    id: 1,
    packId: 1,
    kind: 'expression_constraint',
    mode: 'deterministic',
    severity: 'warn',
    enabled: true,
    key: 'no_vague_summary',
    label: 'No vague summary',
    instruction: 'Avoid vague summary phrasing.',
    checkConfig: { pattern: '\\b(somehow|things)\\b', flags: 'i' },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides
  }
}

function example(overrides = {}) {
  return {
    id: 1,
    packId: 1,
    projectId: 'p1',
    scope: 'project',
    label: 'Tight opening',
    text: 'The kettle clicked off.',
    enabled: true,
    budgetTokens: 20,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides
  }
}

describe('RulePackCompiler (P2.2)', () => {
  it('compiles enabled rules/examples with deterministic precedence', () => {
    const compiled = compileRuleSet({
      packs: [
        pack({ id: 1, precedence: 1, name: 'Low' }),
        pack({ id: 2, precedence: 20, name: 'High' })
      ],
      rules: [
        rule({ id: 10, packId: 1, key: 'same_key', label: 'Low rule', instruction: 'low' }),
        rule({ id: 11, packId: 2, key: 'same_key', label: 'High rule', instruction: 'high' }),
        rule({ id: 12, packId: 2, key: 'other', mode: 'llm_judge', instruction: 'judge it' })
      ],
      examples: [example({ id: 1, packId: 2, label: 'A' })]
    })

    expect(compiled.packIds).toEqual([2, 1])
    // same pack => deterministic key order: "other", then "same_key"
    expect(compiled.rules.map((r) => r.id)).toEqual([12, 11])
    expect(compiled.conflicts).toEqual([
      {
        key: 'same_key',
        winnerRuleId: 11,
        loserRuleIds: [10],
        reason: 'higher precedence pack wins'
      }
    ])
    expect(compiled.promptConstraints).toContain('high')
    expect(compiled.deterministicRuleKeys).toEqual(['same_key'])
    expect(compiled.llmJudgeRuleKeys).toEqual(['other'])
    expect(compiled.voiceExamples.map((e) => e.label)).toEqual(['A'])
  })

  it('ignores disabled packs/rules/examples and empty packs', () => {
    const compiled = compileRuleSet({
      packs: [pack({ id: 1, enabled: false }), pack({ id: 2, enabled: true })],
      rules: [rule({ id: 1, packId: 1 }), rule({ id: 2, packId: 2, enabled: false })],
      examples: [example({ id: 1, packId: 1 }), example({ id: 2, packId: 2, enabled: false })]
    })
    expect(compiled.packIds).toEqual([2])
    expect(compiled.rules).toHaveLength(0)
    expect(compiled.voiceExamples).toHaveLength(0)
    expect(compiled.promptConstraints).toHaveLength(0)
  })

  it('trims voice examples by budget', () => {
    const compiled = compileRuleSet({
      packs: [pack({ id: 1 })],
      rules: [],
      examples: [
        example({ id: 1, label: 'A', budgetTokens: 5, text: 'one two three four five' }),
        example({ id: 2, label: 'B', budgetTokens: 5, text: 'six seven' }),
        example({ id: 3, label: 'C', budgetTokens: 5, text: 'eight nine' })
      ],
      maxVoiceTokens: 10
    })
    expect(compiled.voiceExamples.map((e) => e.label)).toEqual(['A', 'B'])
  })

  it('ranks packs by scope before numeric precedence (W1)', () => {
    const compiled = compileRuleSet({
      packs: [
        pack({ id: 1, scope: 'global', precedence: 99, name: 'Global high' }),
        pack({ id: 2, scope: 'project', precedence: 0, name: 'Project low' }),
        pack({ id: 3, scope: 'style_asset', precedence: 50, name: 'Style asset' })
      ],
      rules: [
        rule({ id: 10, packId: 1, key: 'same_key', label: 'Global rule', instruction: 'g' }),
        rule({ id: 11, packId: 2, key: 'same_key', label: 'Project rule', instruction: 'p' }),
        rule({ id: 12, packId: 3, key: 'other_key', label: 'Style rule', instruction: 's' })
      ],
      examples: []
    })

    // project > style_asset > global, regardless of numeric precedence.
    expect(compiled.packIds).toEqual([2, 3, 1])
    // The project rule wins the 'same_key' conflict over the global rule.
    expect(compiled.rules.find((r) => r.key === 'same_key').id).toBe(11)
    expect(compiled.conflicts).toEqual([
      {
        key: 'same_key',
        winnerRuleId: 11,
        loserRuleIds: [10],
        reason: 'higher precedence pack wins'
      }
    ])
    expect(compiled.promptConstraints).toEqual(['p', 's'])
  })

  it('preview returns deterministic findings and no manuscript writes', () => {
    const compiled = compileRuleSet({
      packs: [pack({ id: 1 })],
      rules: [rule({ id: 1, key: 'no_vague_summary' })],
      examples: []
    })
    const result = previewRuleSet('It somehow happened and things changed.', compiled)
    expect(result.deterministicFindings).toHaveLength(1)
    expect(result.deterministicFindings[0]).toMatchObject({
      key: 'no_vague_summary',
      mode: 'deterministic',
      severity: 'warn'
    })
    expect(result.advisoryFindings).toEqual([])
    expect(result.unknownFindings).toEqual([])
    expect(result.compiled.packIds).toEqual([1])
  })

  it('marks llm_judge rules as unknown/advisory in preview (no judge run)', () => {
    const compiled = compileRuleSet({
      packs: [pack({ id: 1 })],
      rules: [
        rule({
          id: 3,
          key: 'tone_judge',
          mode: 'llm_judge',
          label: 'Tone judge',
          instruction: 'Check tone drift.',
          checkConfig: {}
        })
      ],
      examples: []
    })
    const result = previewRuleSet('Any sample text.', compiled)
    expect(result.deterministicFindings).toEqual([])
    expect(result.advisoryFindings).toEqual([])
    expect(result.unknownFindings).toHaveLength(1)
    expect(result.unknownFindings[0]).toMatchObject({
      key: 'tone_judge',
      mode: 'llm_judge',
      severity: 'warn'
    })
    expect(result.unknownFindings[0].message).toContain('not run in preview')
  })

  it('returns empty findings for clean text and keeps compiled metadata', () => {
    const compiled = compileRuleSet({
      packs: [pack({ id: 1 })],
      rules: [rule({ id: 1, key: 'no_vague_summary' })],
      examples: []
    })
    const result = previewRuleSet('The kettle clicked off. Mina waited.', compiled)
    expect(result.deterministicFindings).toEqual([])
    expect(result.unknownFindings).toEqual([])
    expect(result.compiled.promptConstraints).toEqual(['Avoid vague summary phrasing.'])
  })
})
