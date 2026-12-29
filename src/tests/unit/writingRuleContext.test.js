import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/services/db-writing-rules', () => ({
  listWritingRulePacks: vi.fn(),
  listWritingRulesByPack: vi.fn(),
  listVoiceExamples: vi.fn()
}))

import {
  buildWritingRulePromptBlock,
  loadCompiledWritingRules
} from '@/services/writingRuleContext'
import {
  listWritingRulePacks,
  listWritingRulesByPack,
  listVoiceExamples
} from '@/services/db-writing-rules'

describe('writingRuleContext (P2.5)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns disabled result when feature flag is off', async () => {
    const result = await loadCompiledWritingRules({ projectId: 'p1', enabled: false })
    expect(result.enabled).toBe(false)
    expect(result.promptBlock).toBe('')
    expect(result.compiled.rules).toEqual([])
    expect(listWritingRulePacks).not.toHaveBeenCalled()
  })

  it('loads and compiles active rules when enabled', async () => {
    listWritingRulePacks.mockResolvedValue([
      {
        id: 1,
        name: 'Pack',
        scope: 'project',
        projectId: 'p1',
        enabled: true,
        precedence: 10,
        version: 1,
        createdAt: '',
        updatedAt: ''
      }
    ])
    listWritingRulesByPack.mockResolvedValue([
      {
        id: 2,
        packId: 1,
        kind: 'expression_constraint',
        mode: 'deterministic',
        severity: 'warn',
        enabled: true,
        key: 'no_vague',
        label: 'No vague',
        instruction: 'Avoid vague summary phrasing.',
        checkConfig: { pattern: '\\bsomehow\\b', flags: 'i' },
        createdAt: '',
        updatedAt: ''
      }
    ])
    listVoiceExamples.mockResolvedValue([])

    const result = await loadCompiledWritingRules({ projectId: 'p1', enabled: true })
    expect(result.enabled).toBe(true)
    expect(result.compiled.promptConstraints).toEqual(['Avoid vague summary phrasing.'])
    expect(result.promptBlock).toContain('WRITING RULES (warn-first')
    expect(result.promptBlock).toContain('Avoid vague summary phrasing.')
  })

  it('buildWritingRulePromptBlock returns empty when no constraints', () => {
    expect(
      buildWritingRulePromptBlock({
        promptConstraints: [],
        deterministicRuleKeys: [],
        llmJudgeRuleKeys: []
      })
    ).toBe('')
  })

  it('buildWritingRulePromptBlock includes curated voice references', () => {
    const block = buildWritingRulePromptBlock({
      promptConstraints: ['Avoid vague summary.'],
      deterministicRuleKeys: ['no_vague'],
      llmJudgeRuleKeys: [],
      voiceExamples: [{ label: 'Tight opening', text: 'The kettle clicked off.' }]
    })
    expect(block).toContain('VOICE REFERENCES')
    expect(block).toContain('Tight opening')
    expect(block).toContain('The kettle clicked off.')
  })

  it('loadCompiledWritingRules injects voice examples from active packs', async () => {
    listWritingRulePacks.mockResolvedValue([
      {
        id: 1,
        name: 'Pack',
        scope: 'project',
        projectId: 'p1',
        enabled: true,
        precedence: 10,
        version: 1,
        createdAt: '',
        updatedAt: ''
      }
    ])
    listWritingRulesByPack.mockResolvedValue([
      {
        id: 2,
        packId: 1,
        kind: 'expression_constraint',
        mode: 'deterministic',
        severity: 'warn',
        enabled: true,
        key: 'no_vague',
        label: 'No vague',
        instruction: 'Avoid vague summary phrasing.',
        checkConfig: { pattern: '\\bsomehow\\b', flags: 'i' },
        createdAt: '',
        updatedAt: ''
      }
    ])
    listVoiceExamples.mockResolvedValue([
      {
        id: 1,
        packId: 1,
        projectId: 'p1',
        scope: 'project',
        label: 'Tight opening',
        text: 'The kettle clicked off.',
        enabled: true,
        budgetTokens: 10,
        createdAt: '',
        updatedAt: ''
      }
    ])

    const result = await loadCompiledWritingRules({ projectId: 'p1', enabled: true })
    expect(result.compiled.voiceExamples).toHaveLength(1)
    expect(result.promptBlock).toContain('VOICE REFERENCES')
    expect(result.promptBlock).toContain('The kettle clicked off.')
  })
})
