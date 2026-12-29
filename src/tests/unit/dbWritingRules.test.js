import { describe, it, expect, beforeEach } from 'vitest'
import { db } from '@/services/db-core'
import {
  createWritingRulePack,
  listWritingRulePacks,
  updateWritingRulePack,
  deleteWritingRulePack,
  createWritingRule,
  listWritingRulesByPack,
  updateWritingRule,
  deleteWritingRule,
  createVoiceExample,
  listVoiceExamples,
  updateVoiceExample,
  deleteVoiceExample
} from '@/services/db-writing-rules'

describe('writing rule packs (local-only, v62)', () => {
  beforeEach(async () => {
    await db.open()
    await db.writingRulePacks.clear()
    await db.writingRules.clear()
    await db.voiceExamples.clear()
  })

  it('creates and lists rule packs by project scope', async () => {
    const id = await createWritingRulePack({
      name: 'Project clarity',
      description: 'Project rules',
      scope: 'project',
      projectId: 'p1',
      enabled: true,
      precedence: 10,
      version: 1
    })
    await createWritingRulePack({
      name: 'Global',
      scope: 'global',
      enabled: true,
      precedence: 1,
      version: 1
    })

    expect(typeof id).toBe('number')
    const p1 = await listWritingRulePacks({ projectId: 'p1' })
    expect(p1.map((p) => p.name)).toContain('Project clarity')
    // global packs are visible to projects too
    expect(p1.map((p) => p.name)).toContain('Global')
  })

  it('updates and deletes a rule pack', async () => {
    const id = await createWritingRulePack({
      name: 'Draft',
      scope: 'project',
      projectId: 'p1',
      enabled: true,
      precedence: 0,
      version: 1
    })
    await updateWritingRulePack(id, { name: 'Final', enabled: false, precedence: 5 })
    const [pack] = await listWritingRulePacks({ projectId: 'p1', includeDisabled: true })
    expect(pack.name).toBe('Final')
    expect(pack.enabled).toBe(false)
    expect(pack.precedence).toBe(5)

    await deleteWritingRulePack(id)
    expect(await listWritingRulePacks({ projectId: 'p1', includeDisabled: true })).toHaveLength(0)
  })

  it('creates, lists, updates, and deletes rules for a pack', async () => {
    const packId = await createWritingRulePack({
      name: 'Pack',
      scope: 'project',
      projectId: 'p1',
      enabled: true,
      precedence: 1,
      version: 1
    })
    const ruleId = await createWritingRule({
      packId,
      kind: 'expression_constraint',
      mode: 'deterministic',
      severity: 'warn',
      enabled: true,
      key: 'no_vague_summary',
      label: 'No vague summary',
      rationale: 'Concrete scenes over summaries',
      instruction: 'Avoid vague summary phrasing.',
      checkConfig: { pattern: '\\b(somehow|things)\\b' }
    })

    let rules = await listWritingRulesByPack(packId)
    expect(rules).toHaveLength(1)
    expect(rules[0].key).toBe('no_vague_summary')
    expect(rules[0].checkConfig.pattern).toContain('somehow')

    await updateWritingRule(ruleId, { enabled: false, severity: 'info' })
    rules = await listWritingRulesByPack(packId, { includeDisabled: true })
    expect(rules[0].enabled).toBe(false)
    expect(rules[0].severity).toBe('info')

    await deleteWritingRule(ruleId)
    expect(await listWritingRulesByPack(packId, { includeDisabled: true })).toHaveLength(0)
  })

  it('creates, lists, updates, and deletes voice examples', async () => {
    const packId = await createWritingRulePack({
      name: 'Voice',
      scope: 'project',
      projectId: 'p1',
      enabled: true,
      precedence: 1,
      version: 1
    })
    const exId = await createVoiceExample({
      packId,
      projectId: 'p1',
      scope: 'project',
      label: 'Tight opening',
      text: 'The kettle clicked off. Mina waited for the second sound.',
      rationale: 'Concrete, immediate.',
      enabled: true,
      budgetTokens: 120
    })

    let examples = await listVoiceExamples({ projectId: 'p1', packId })
    expect(examples).toHaveLength(1)
    expect(examples[0].label).toBe('Tight opening')

    await updateVoiceExample(exId, { enabled: false, label: 'Tight opening v2' })
    examples = await listVoiceExamples({ projectId: 'p1', packId, includeDisabled: true })
    expect(examples[0].enabled).toBe(false)
    expect(examples[0].label).toBe('Tight opening v2')

    await deleteVoiceExample(exId)
    expect(
      await listVoiceExamples({ projectId: 'p1', packId, includeDisabled: true })
    ).toHaveLength(0)
  })
})
