import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/services/db-writing-rules', () => ({
  listWritingRulePacks: vi.fn(),
  createWritingRulePack: vi.fn(),
  updateWritingRulePack: vi.fn(),
  deleteWritingRulePack: vi.fn(),
  listWritingRulesByPack: vi.fn(),
  createWritingRule: vi.fn(),
  updateWritingRule: vi.fn(),
  deleteWritingRule: vi.fn(),
  listVoiceExamples: vi.fn(),
  createVoiceExample: vi.fn(),
  updateVoiceExample: vi.fn(),
  deleteVoiceExample: vi.fn()
}))

import { useWritingRulePacks } from '@/composables/useWritingRulePacks'
import * as db from '@/services/db-writing-rules'

describe('useWritingRulePacks (P2.6)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('loads packs and rules for selected pack', async () => {
    db.listWritingRulePacks.mockResolvedValue([
      { id: 1, name: 'Pack A', enabled: true, scope: 'project', precedence: 0 }
    ])
    db.listWritingRulesByPack.mockResolvedValue([
      { id: 10, packId: 1, key: 'r1', label: 'R1', enabled: true }
    ])
    db.listVoiceExamples.mockResolvedValue([])

    const c = useWritingRulePacks()
    await c.load('p1')

    expect(c.packs.value).toHaveLength(1)
    expect(c.selectedPackId.value).toBe(1)
    expect(c.rules.value[0].key).toBe('r1')
    expect(c.loading.value).toBe(false)
  })

  it('creates a project pack and reloads', async () => {
    db.createWritingRulePack.mockResolvedValue(2)
    db.listWritingRulePacks.mockResolvedValue([
      { id: 2, name: 'New pack', enabled: true, scope: 'project', precedence: 0 }
    ])
    db.listWritingRulesByPack.mockResolvedValue([])
    db.listVoiceExamples.mockResolvedValue([])

    const c = useWritingRulePacks()
    await c.createPack('p1', { name: 'New pack' })

    expect(db.createWritingRulePack).toHaveBeenCalled()
    const arg = db.createWritingRulePack.mock.calls[0][0]
    expect(arg.projectId).toBe('p1')
    expect(arg.scope).toBe('project')
    expect(c.packs.value[0].name).toBe('New pack')
  })

  it('toggles rule enabled state', async () => {
    db.listWritingRulePacks.mockResolvedValue([
      { id: 1, name: 'Pack A', enabled: true, scope: 'project', precedence: 0 }
    ])
    db.listWritingRulesByPack.mockResolvedValue([
      { id: 10, packId: 1, key: 'r1', label: 'R1', enabled: true }
    ])
    db.listVoiceExamples.mockResolvedValue([])
    db.updateWritingRule.mockResolvedValue(undefined)

    const c = useWritingRulePacks()
    await c.load('p1')
    await c.toggleRule(10, false)

    expect(db.updateWritingRule).toHaveBeenCalledWith(10, { enabled: false })
  })

  it('loads voice examples by project, not filtered to the selected pack', async () => {
    db.listWritingRulePacks.mockResolvedValue([
      { id: 1, name: 'Pack A', enabled: true, scope: 'project', precedence: 0 },
      { id: 2, name: 'Pack B', enabled: true, scope: 'project', precedence: 0 }
    ])
    db.listWritingRulesByPack.mockResolvedValue([])
    db.listVoiceExamples.mockResolvedValue([{ id: 1, label: 'Ex', projectId: 'p1' }])

    const c = useWritingRulePacks()
    await c.load('p1')
    await c.selectPack('p1', 1)

    const lastCall = db.listVoiceExamples.mock.calls[db.listVoiceExamples.mock.calls.length - 1][0]
    expect(lastCall).toMatchObject({ projectId: 'p1' })
    expect(lastCall.packId).toBeUndefined()
    expect(c.examples.value).toHaveLength(1)
  })

  it('surfaces mutation errors in error state without throwing', async () => {
    db.listWritingRulePacks.mockResolvedValue([
      { id: 1, name: 'Pack A', enabled: true, scope: 'project', precedence: 0 }
    ])
    db.listWritingRulesByPack.mockResolvedValue([])
    db.listVoiceExamples.mockResolvedValue([])
    db.updateWritingRule.mockRejectedValue(new Error('db down'))

    const c = useWritingRulePacks()
    await c.load('p1')
    await c.toggleRule(10, false)

    expect(c.error.value).toBe('db down')
  })
})
