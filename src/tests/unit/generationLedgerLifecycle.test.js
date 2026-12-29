import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'

const mockAiGenerate = vi.fn(async () => 'A concise scene summary.')
const mockAiStream = vi.fn(async () => '')
const mockAiGenerateStructured = vi.fn(async () => ({}))

vi.mock('@/services/aiService', () => ({
  aiGenerate: mockAiGenerate,
  aiStream: mockAiStream,
  aiGenerateStructured: mockAiGenerateStructured,
  aiGenerateJson: vi.fn(),
  resolveFeatureConfig: () => ({ provider: 'ollama', model: 'qwen3:8b' }),
  isOllamaProvider: () => true
}))

vi.mock('@/config/ai', () => ({
  FEATURES: { STORY_GENERATION: 'story_generation' },
  PROVIDERS: { OLLAMA: 'ollama' }
}))

const { appendRunLifecycleEvent } = await import('@/services/generation/runLedger')
const { CommitService } = await import('@/composables/generation/commit/CommitService')
const { db } = await import('@/services/db-core')

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('generation ledger lifecycle records (P1.2–P1.6)', () => {
  beforeEach(async () => {
    mockAiGenerate.mockClear()
    await db.open()
    await db.generationCallLedger.clear()
  })

  it('appends not_applicable run transition rows with project/run/checkpoint and pause reason', async () => {
    const id = await appendRunLifecycleEvent({
      identity: { projectId: 'p1', runId: 'run-1', checkpointId: 'ck-1' },
      step: 'run-pause',
      status: 'paused',
      pauseReason: 'user_pause',
      meta: { detail: 'Paused by user.' },
      timestamp: 123
    })
    expect(typeof id).toBe('number')
    const row = await db.generationCallLedger.get(id)
    expect(row).toMatchObject({
      projectId: 'p1',
      runId: 'run-1',
      checkpointId: 'ck-1',
      step: 'run-pause',
      status: 'paused',
      pauseReason: 'user_pause',
      feature: 'run_lifecycle',
      phase: 'generation-lifecycle',
      tokensState: 'not_applicable',
      costState: 'not_applicable',
      cacheState: 'not_applicable'
    })
    expect(row.meta).toEqual({ detail: 'Paused by user.' })
    expect(
      await appendRunLifecycleEvent({
        identity: { projectId: null, runId: null, checkpointId: null },
        step: 'run-start',
        status: 'started'
      })
    ).toBeNull()
  })

  it('CommitService emits checkpoints with run identity/pause reason and threads identity into summaries', async () => {
    const writeParams = ref({
      projectId: 'p1',
      runId: 'run-1',
      checkpointId: 'ck-1',
      threadId: 'ck-1'
    })
    const generationRunId = ref('run-1')
    const generationCheckpointId = ref('ck-1')
    const scenePlan = ref([{ sceneNumber: 1, subsectionId: 'sub-1' }])
    const writtenScenes = ref([])
    const saved = []
    const updates = []
    const svc = new CommitService({
      writeParams,
      volumeId: ref('vol-1'),
      scenePlan,
      chapterPlan: ref([]),
      spineArray: ref([]),
      spineContext: ref(''),
      autoMode: ref(true),
      writtenScenes,
      lastSyncedResultIndex: ref(0),
      progress: { total: 1, statusText: '' },
      manuscriptStore: {
        updateSubsectionData: vi.fn(async (id, data) => updates.push([id, data])),
        updateSectionData: vi.fn(async () => {})
      },
      getGenRun: vi.fn(async () => ({ state: { version: 2, stages: {} } })),
      saveGenRun: vi.fn(async (_pid, state) => saved.push(state)),
      makeInitialGenState: () => ({ version: 2, currentStage: 'bible', stages: {} }),
      runCreatedSectionIds: ref(new Set()),
      generationTraceId: ref('trace-1'),
      generationRunId,
      generationCheckpointId,
      getPauseState: () => ({ reason: 'user_pause', detail: 'Paused by user.' }),
      runHealth: null
    })

    await svc.persistCheckpoint('p1')
    await flush()
    const checkpointRow = await db.generationCallLedger.where('runId').equals('run-1').first()
    expect(checkpointRow).toMatchObject({
      projectId: 'p1',
      runId: 'run-1',
      checkpointId: 'ck-1',
      step: 'run-checkpoint',
      status: 'succeeded',
      pauseReason: 'user_pause'
    })
    expect(saved[0]).toMatchObject({
      runId: 'run-1',
      checkpointId: 'ck-1',
      pauseReason: 'user_pause',
      writtenCount: 0
    })

    await svc.commitAndStoreScene(
      { id: 'sc-1', subsectionId: 'sub-1', title: 'Scene 1', sceneNumber: 1 },
      'Prose that will be summarized.',
      0,
      [{ id: 'sec-1', subsectionIds: ['sub-1'] }],
      'p1',
      null,
      0,
      null
    )
    expect(updates[0][0]).toBe('sub-1')
    expect(updates[0][1].contentStatus).toBe('generated')
    expect(mockAiGenerate).toHaveBeenCalledTimes(1)
    const options = mockAiGenerate.mock.calls[0][2]
    expect(options.ledger).toMatchObject({
      projectId: 'p1',
      runId: 'run-1',
      checkpointId: 'ck-1',
      chapterId: 'sec-1',
      sceneId: 'sc-1',
      step: 'scene-summary'
    })
  })
})
