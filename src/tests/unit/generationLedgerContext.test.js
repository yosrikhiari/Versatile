import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockAiGenerate = vi.fn(async () => 'A concise scene summary.')
const mockAppendGenerationCall = vi.fn(() => Promise.resolve(1))

vi.mock('@/services/aiService', () => ({
  aiGenerate: mockAiGenerate,
  aiStream: vi.fn(),
  aiGenerateStructured: vi.fn(),
  appendGenerationCall: mockAppendGenerationCall
}))

vi.mock('@/config/ai', () => ({
  FEATURES: { STORY_GENERATION: 'story_generation' }
}))

describe('generation ledger context (P1.3)', () => {
  beforeEach(() => {
    mockAiGenerate.mockClear()
    mockAppendGenerationCall.mockClear()
  })

  it('computeSummary forwards run/checkpoint context to aiGenerate', async () => {
    const { computeSummary } = await import('@/composables/generation/utils')

    const ledger = {
      projectId: 'p1',
      runId: 'run-1',
      checkpointId: 'ck-1',
      chapterId: 'ch-1',
      sceneId: 'sc-1',
      step: 'scene-summary'
    }

    const summary = await computeSummary('Long prose text for a scene.', null, ledger)

    expect(summary).toBeTruthy()
    expect(mockAiGenerate).toHaveBeenCalledTimes(1)
    const callArgs = mockAiGenerate.mock.calls[0]
    expect(callArgs[2]).toMatchObject({
      feature: 'story_generation',
      ledger
    })
  })

  it('computeSummary returns provided summary without calling aiGenerate', async () => {
    const { computeSummary } = await import('@/composables/generation/utils')

    const summary = await computeSummary(
      'prose',
      { summary: 'Already summarized.' },
      {
        projectId: 'p1',
        runId: 'run-1',
        checkpointId: 'ck-1',
        step: 'scene-summary'
      }
    )

    expect(summary).toBe('Already summarized.')
    expect(mockAiGenerate).not.toHaveBeenCalled()
  })
})
