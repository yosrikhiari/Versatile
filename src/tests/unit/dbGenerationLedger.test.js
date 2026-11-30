import { describe, it, expect, beforeEach } from 'vitest'
import { db } from '@/services/db-core'
import {
  appendGenerationCall,
  getGenerationRun,
  listGenerationCallsByProject,
  summarizeGenerationCalls
} from '@/services/db-generation-ledger'

describe('generation call ledger (local-only, v61)', () => {
  beforeEach(async () => {
    await db.open()
    await db.generationCallLedger.clear()
  })

  it('appends records and returns ids', async () => {
    const id = await appendGenerationCall({
      projectId: 'p1',
      runId: 'run-1',
      checkpointId: 'cp-1',
      chapterId: 'ch-1',
      sceneId: 'sc-1',
      step: 'writer',
      provider: 'ollama',
      model: 'qwen3:8b',
      feature: 'story-generation',
      phase: 'write',
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      tokensState: 'known',
      cost: 0,
      costState: 'known',
      cacheHit: false,
      cacheState: 'known',
      status: 'succeeded',
      durationMs: 1200,
      timestamp: 1000
    })

    expect(typeof id).toBe('number')
    expect(await db.generationCallLedger.count()).toBe(1)
  })

  it('is append-only by API (no update helpers exposed)', async () => {
    await appendGenerationCall({
      projectId: 'p1',
      runId: 'run-1',
      status: 'started',
      tokensState: 'unknown',
      costState: 'unknown',
      cacheState: 'unknown',
      timestamp: 1
    })
    await appendGenerationCall({
      projectId: 'p1',
      runId: 'run-1',
      status: 'succeeded',
      tokensState: 'known',
      totalTokens: 10,
      costState: 'known',
      cost: 0.001,
      cacheState: 'known',
      cacheHit: true,
      timestamp: 2
    })
    const rows = await db.generationCallLedger.toArray()
    expect(rows).toHaveLength(2)
    expect(rows[0].status).toBe('started')
    expect(rows[1].status).toBe('succeeded')
  })

  it('gets records by runId in timestamp order', async () => {
    await appendGenerationCall({
      projectId: 'p1',
      runId: 'run-a',
      status: 'started',
      tokensState: 'unknown',
      costState: 'unknown',
      cacheState: 'unknown',
      timestamp: 20
    })
    await appendGenerationCall({
      projectId: 'p1',
      runId: 'run-a',
      status: 'succeeded',
      tokensState: 'unknown',
      costState: 'unknown',
      cacheState: 'unknown',
      timestamp: 10
    })
    await appendGenerationCall({
      projectId: 'p1',
      runId: 'run-b',
      status: 'failed',
      tokensState: 'unknown',
      costState: 'unknown',
      cacheState: 'unknown',
      timestamp: 30
    })

    const runA = await getGenerationRun('run-a')
    expect(runA.map((r) => r.timestamp)).toEqual([10, 20])
    expect(runA.every((r) => r.runId === 'run-a')).toBe(true)
  })

  it('lists by project with filters and limit', async () => {
    await appendGenerationCall({
      projectId: 'p1',
      runId: 'run-1',
      step: 'writer',
      status: 'succeeded',
      tokensState: 'known',
      totalTokens: 5,
      costState: 'known',
      cost: 0.01,
      cacheState: 'unknown',
      timestamp: 1
    })
    await appendGenerationCall({
      projectId: 'p1',
      runId: 'run-1',
      step: 'critic',
      status: 'failed',
      tokensState: 'unknown',
      costState: 'unknown',
      cacheState: 'unknown',
      timestamp: 2
    })
    await appendGenerationCall({
      projectId: 'p2',
      runId: 'run-2',
      step: 'writer',
      status: 'succeeded',
      tokensState: 'unknown',
      costState: 'unknown',
      cacheState: 'unknown',
      timestamp: 3
    })

    const p1 = await listGenerationCallsByProject('p1')
    expect(p1).toHaveLength(2)
    const writers = await listGenerationCallsByProject('p1', { step: 'writer' })
    expect(writers).toHaveLength(1)
    expect(writers[0].step).toBe('writer')
    const limited = await listGenerationCallsByProject('p1', { limit: 1 })
    expect(limited).toHaveLength(1)
  })

  it('summarizes known totals and preserves unknown counts', async () => {
    await appendGenerationCall({
      projectId: 'p1',
      runId: 'run-1',
      status: 'succeeded',
      tokensState: 'known',
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      costState: 'known',
      cost: 0.002,
      cacheState: 'known',
      cacheHit: true,
      timestamp: 1
    })
    await appendGenerationCall({
      projectId: 'p1',
      runId: 'run-1',
      status: 'failed',
      tokensState: 'unknown',
      costState: 'unknown',
      cacheState: 'unknown',
      timestamp: 2
    })

    const summary = await summarizeGenerationCalls({ projectId: 'p1' })
    expect(summary.totalCalls).toBe(2)
    expect(summary.knownTotalTokens).toBe(15)
    expect(summary.unknownTokenCalls).toBe(1)
    expect(summary.knownCost).toBeCloseTo(0.002)
    expect(summary.unknownCostCalls).toBe(1)
    expect(summary.knownCacheCalls).toBe(1)
    expect(summary.cacheHits).toBe(1)
    expect(summary.unknownCacheCalls).toBe(1)
  })
})
