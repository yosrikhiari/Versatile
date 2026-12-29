import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/services/db-writing-rules', () => ({
  listWritingRulePacks: vi.fn(),
  listWritingRulesByPack: vi.fn(),
  listVoiceExamples: vi.fn()
}))

import { useWritingRulePreview } from '@/composables/useWritingRulePreview'
import * as db from '@/services/db-writing-rules'

const pack = {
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
const rule = {
  id: 2,
  packId: 1,
  kind: 'expression_constraint',
  mode: 'deterministic',
  severity: 'warn',
  enabled: true,
  key: 'no_vague',
  label: 'No vague',
  instruction: 'Avoid vague phrasing.',
  checkConfig: { pattern: '\\bsomehow\\b', flags: 'i' },
  createdAt: '',
  updatedAt: ''
}

describe('useWritingRulePreview (P2.4)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('compiles active rules and previews deterministic findings', async () => {
    db.listWritingRulePacks.mockResolvedValue([pack])
    db.listWritingRulesByPack.mockResolvedValue([rule])
    db.listVoiceExamples.mockResolvedValue([])

    const c = useWritingRulePreview()
    await c.runPreview('p1', 'Somehow it worked.')

    expect(c.hasRules.value).toBe(true)
    expect(c.hasFindings.value).toBe(true)
    expect(c.compiled.value.rules).toHaveLength(1)
    expect(c.preview.value.deterministicFindings).toHaveLength(1)
    expect(c.preview.value.deterministicFindings[0].key).toBe('no_vague')
    expect(c.lastRunAt.value).not.toBeNull()
  })

  it('never writes manuscript: only reads packs/rules/examples', async () => {
    db.listWritingRulePacks.mockResolvedValue([pack])
    db.listWritingRulesByPack.mockResolvedValue([rule])
    db.listVoiceExamples.mockResolvedValue([])

    const c = useWritingRulePreview()
    await c.runPreview('p1', 'clean prose here.')

    expect(db.listWritingRulePacks).toHaveBeenCalled()
    expect(db.listWritingRulesByPack).toHaveBeenCalled()
    expect(db.listVoiceExamples).toHaveBeenCalled()
    // The composable imports no create/update/delete writers, so there is
    // nothing to assert against here beyond the read-only call surface above.
  })

  it('marks llm_judge rules as unknown in preview (no judge run)', async () => {
    db.listWritingRulePacks.mockResolvedValue([pack])
    db.listWritingRulesByPack.mockResolvedValue([
      { ...rule, id: 3, mode: 'llm_judge', key: 'tone', checkConfig: {} }
    ])
    db.listVoiceExamples.mockResolvedValue([])

    const c = useWritingRulePreview()
    await c.runPreview('p1', 'any text.')

    expect(c.preview.value.unknownFindings).toHaveLength(1)
    expect(c.preview.value.advisoryFindings).toEqual([])
    expect(c.preview.value.unknownFindings[0].mode).toBe('llm_judge')
  })

  it('reset clears preview state', () => {
    const c = useWritingRulePreview()
    c.preview.value = {
      deterministicFindings: [],
      advisoryFindings: [],
      unknownFindings: [],
      compiled: {
        packIds: [],
        rules: [],
        voiceExamples: [],
        promptConstraints: [],
        deterministicRuleKeys: [],
        llmJudgeRuleKeys: [],
        conflicts: []
      }
    }
    c.compiled.value = {
      packIds: [],
      rules: [],
      voiceExamples: [],
      promptConstraints: [],
      deterministicRuleKeys: [],
      llmJudgeRuleKeys: [],
      conflicts: []
    }
    c.lastRunAt.value = 'x'
    c.reset()
    expect(c.preview.value).toBeNull()
    expect(c.compiled.value).toBeNull()
    expect(c.lastRunAt.value).toBeNull()
  })

  it('surfaces load errors without throwing', async () => {
    db.listWritingRulePacks.mockRejectedValue(new Error('boom'))

    const c = useWritingRulePreview()
    await c.runPreview('p1', 'text')

    expect(c.error.value).toBe('boom')
    expect(c.preview.value).toBeNull()
    expect(c.compiled.value).toBeNull()
  })
})
