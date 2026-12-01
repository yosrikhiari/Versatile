import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useCostTrackingStore } from '../../stores/costTrackingStore'

vi.mock('../../services/db-generation-ledger', () => ({
  appendGenerationCall: vi.fn(() => Promise.resolve(1))
}))

vi.mock('../../services/db-core', () => ({
  db: {
    generationCallLedger: {
      where: vi.fn(() => ({
        equals: vi.fn(() => ({ toArray: vi.fn(() => Promise.resolve([])) }))
      })),
      toArray: vi.fn(() => Promise.resolve([]))
    }
  }
}))

describe('costTrackingStore', () => {
  beforeEach(() => {
    const store = useCostTrackingStore()
    store.clearSession()
  })

  it('starts with zero totals', () => {
    const store = useCostTrackingStore()
    expect(store.sessionTotal).toBe(0)
    expect(store.totalTokens).toBe(0)
    expect(store.breakdownByModel).toEqual({})
    expect(store.breakdownByProvider).toEqual({})
  })

  it('accumulates costs across multiple log entries', () => {
    const store = useCostTrackingStore()
    store.logCost({
      model: 'gpt-4o',
      provider: 'openai',
      cost: 0.005,
      promptTokens: 1000,
      completionTokens: 200,
      totalTokens: 1200,
      feature: 'write'
    })
    store.logCost({
      model: 'claude-sonnet-4-5',
      provider: 'anthropic',
      cost: 0.012,
      promptTokens: 2000,
      completionTokens: 300,
      totalTokens: 2300,
      feature: 'revise'
    })

    expect(store.sessionTotal).toBeCloseTo(0.017)
    expect(store.totalPromptTokens).toBe(3000)
    expect(store.totalCompletionTokens).toBe(500)
    expect(store.totalTokens).toBe(3500)
  })

  it('builds breakdownByModel correctly', () => {
    const store = useCostTrackingStore()
    store.logCost({
      model: 'gpt-4o',
      provider: 'openai',
      cost: 0.005,
      promptTokens: 1000,
      completionTokens: 200,
      totalTokens: 1200,
      feature: 'write'
    })
    store.logCost({
      model: 'gpt-4o',
      provider: 'openai',
      cost: 0.003,
      promptTokens: 500,
      completionTokens: 100,
      totalTokens: 600,
      feature: 'edit'
    })
    store.logCost({
      model: 'claude-sonnet-4-5',
      provider: 'anthropic',
      cost: 0.01,
      promptTokens: 1500,
      completionTokens: 250,
      totalTokens: 1750,
      feature: 'revise'
    })

    const byModel = store.breakdownByModel
    expect(byModel['gpt-4o'].count).toBe(2)
    expect(byModel['gpt-4o'].totalCost).toBeCloseTo(0.008)
    expect(byModel['gpt-4o'].totalTokens).toBe(1800)
    expect(byModel['claude-sonnet-4-5'].count).toBe(1)
    expect(byModel['claude-sonnet-4-5'].totalCost).toBeCloseTo(0.01)
  })

  it('builds breakdownByProvider correctly', () => {
    const store = useCostTrackingStore()
    store.logCost({
      model: 'gpt-4o',
      provider: 'openai',
      cost: 0.005,
      promptTokens: 1000,
      completionTokens: 200,
      totalTokens: 1200,
      feature: 'write'
    })
    store.logCost({
      model: 'gpt-4o-mini',
      provider: 'openai',
      cost: 0.001,
      promptTokens: 800,
      completionTokens: 150,
      totalTokens: 950,
      feature: 'write'
    })
    store.logCost({
      model: 'claude-sonnet-4-5',
      provider: 'anthropic',
      cost: 0.01,
      promptTokens: 1500,
      completionTokens: 250,
      totalTokens: 1750,
      feature: 'revise'
    })

    const byProvider = store.breakdownByProvider
    expect(byProvider['openai'].count).toBe(2)
    expect(byProvider['openai'].totalCost).toBeCloseTo(0.006)
    expect(byProvider['anthropic'].count).toBe(1)
    expect(byProvider['anthropic'].totalCost).toBeCloseTo(0.01)
  })

  it('clearSession resets all state', () => {
    const store = useCostTrackingStore()
    store.logCost({
      model: 'gpt-4o',
      provider: 'openai',
      cost: 0.005,
      promptTokens: 1000,
      completionTokens: 200,
      totalTokens: 1200,
      feature: 'write'
    })
    expect(store.sessionTotal).toBeGreaterThan(0)

    store.clearSession()
    expect(store.sessionTotal).toBe(0)
    expect(store.sessionLog).toEqual([])
    expect(store.breakdownByModel).toEqual({})
  })

  it('handles unknown model gracefully in breakdownByModel', () => {
    const store = useCostTrackingStore()
    store.logCost({ cost: 0.01, totalTokens: 500, feature: 'test' })

    const byModel = store.breakdownByModel
    expect(byModel['unknown'].count).toBe(1)
    expect(byModel['unknown'].totalCost).toBeCloseTo(0.01)
  })

  it('does not write legacy localStorage on logCost (read-only compat)', () => {
    localStorage.setItem(
      'versatile-cost-logs',
      JSON.stringify([{ id: 99, cost: 1, totalTokens: 10 }])
    )
    const store = useCostTrackingStore()
    store.logCost({
      model: 'gpt-4o',
      provider: 'openai',
      cost: 0.005,
      promptTokens: 1000,
      completionTokens: 200,
      totalTokens: 1200,
      feature: 'write'
    })
    const raw = localStorage.getItem('versatile-cost-logs')
    expect(raw).toBe(JSON.stringify([{ id: 99, cost: 1, totalTokens: 10 }]))
  })

  it('clearSession removes legacy localStorage and resets dataSource to ledger', () => {
    localStorage.setItem('versatile-cost-logs', JSON.stringify([{ id: 1, cost: 1 }]))
    const store = useCostTrackingStore()
    store.clearSession()
    expect(localStorage.getItem('versatile-cost-logs')).toBeNull()
    expect(store.sessionLog).toEqual([])
    expect(store.dataSource).toBe('ledger')
  })

  it('hydrateFromLedger loads rows and marks dataSource as ledger', async () => {
    const { db } = await import('../../services/db-core')
    const rows = [
      {
        id: 1,
        timestamp: 1000,
        model: 'qwen3:8b',
        provider: 'ollama',
        feature: 'content',
        phase: 'draft',
        cost: 0,
        promptTokens: 10,
        completionTokens: 20,
        totalTokens: 30,
        status: 'succeeded',
        tokensState: 'known',
        costState: 'known',
        cacheState: 'unknown',
        runId: 'r1',
        projectId: 'p1',
        step: 'draft'
      }
    ]
    db.generationCallLedger.where.mockReturnValueOnce({
      equals: vi.fn(() => ({ toArray: vi.fn(() => Promise.resolve(rows)) }))
    })

    const store = useCostTrackingStore()
    await store.hydrateFromLedger('p1')

    expect(store.dataSource).toBe('ledger')
    expect(store.sessionLog).toHaveLength(1)
    expect(store.sessionLog[0].source).toBe('ledger')
    expect(store.sessionLog[0].runId).toBe('r1')
    expect(store.sessionTotal).toBe(0)
    expect(store.totalTokens).toBe(30)
  })
})
