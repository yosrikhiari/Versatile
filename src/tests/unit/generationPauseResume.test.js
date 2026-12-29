import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { getPauseReasonCard } from '@/services/generation/pauseReason'

describe('pauseReason cards (P1.6)', () => {
  it('maps known reasons to title/impact/next action/deep link', () => {
    const card = getPauseReasonCard('provider_error', '503 upstream')
    expect(card.reason).toBe('provider_error')
    expect(card.title).toContain('provider error')
    expect(card.detail).toBe('503 upstream')
    expect(card.impact).toBeTruthy()
    expect(card.nextAction).toBeTruthy()
    expect(card.deepLink?.label).toBeTruthy()
  })

  it('falls back to unknown for missing/invalid reason', () => {
    const card = getPauseReasonCard(undefined, null)
    expect(card.reason).toBe('unknown')
    expect(card.title).toBeTruthy()
    expect(card.detail).toBeTruthy()
  })
})

describe('runLock (P1.6)', () => {
  const originalNavigator = globalThis.navigator

  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
      writable: true
    })
  })

  it('is idempotent for same tab owner', async () => {
    const { acquireRunLock, releaseRunLock } = await import('@/services/generation/runLock')
    releaseRunLock('p-lock')
    const a = await acquireRunLock('p-lock')
    const b = await acquireRunLock('p-lock')
    expect(a.acquired).toBe(true)
    expect(b.acquired).toBe(true) // same-tab idempotent
    b.release()
    a.release()
  })

  it('blocks duplicate acquire across tabs when Web Lock is unavailable', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        locks: {
          request: vi.fn(async (_name, _opts, cb) => cb(null))
        }
      },
      configurable: true,
      writable: true
    })
    const { acquireRunLock } = await import('@/services/generation/runLock')
    const a = await acquireRunLock('p-cross-tab')
    expect(a.acquired).toBe(false)
  })

  it('fails open when Web Locks API throws (best-effort)', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        locks: {
          request: vi.fn(async () => {
            throw new Error('locks down')
          })
        }
      },
      configurable: true,
      writable: true
    })
    const { acquireRunLock } = await import('@/services/generation/runLock')
    const a = await acquireRunLock('p-fail-open')
    expect(a.acquired).toBe(true)
    a.release()
  })
})

describe('checkpoint resume identity (P1.6)', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('returns pause card and checkpoint identity for resumable run', async () => {
    vi.doMock('@/services/db-generation', () => ({
      getGenRun: vi.fn(async () => ({
        projectId: 'p1',
        updatedAt: 123,
        runId: 'run-db',
        checkpointId: 'ck-db',
        state: {
          writtenCount: 2,
          scenePlan: [{}, {}, {}],
          runId: 'run-state',
          checkpointId: 'ck-state',
          pauseReason: 'budget_limit',
          pauseDetail: 'Budget cap reached'
        }
      }))
    }))
    const { getResumableRun } = await import('@/composables/generation/checkpoint')
    const run = await getResumableRun('p1')
    expect(run).toMatchObject({
      written: 2,
      total: 3,
      runId: 'run-state',
      checkpointId: 'ck-state',
      pauseReason: 'budget_limit',
      pauseDetail: 'Budget cap reached'
    })
    expect(run.pauseCard.title).toContain('budget')
    expect(run.pauseCard.nextAction).toBeTruthy()
  })

  it('returns null when nothing is resumable', async () => {
    vi.doMock('@/services/db-generation', () => ({
      getGenRun: vi.fn(async () => ({
        projectId: 'p1',
        state: { writtenCount: 3, scenePlan: [{}, {}, {}] }
      }))
    }))
    const { getResumableRun } = await import('@/composables/generation/checkpoint')
    const run = await getResumableRun('p1')
    expect(run).toBeNull()
  })
})

describe('pause reason UI (P1.6)', () => {
  const baseStubs = {
    BaseIcon: { template: '<i />' },
    BaseButton: { template: '<button @click="$emit(\'click\')"><slot /></button>' },
    BaseAlert: { template: '<div class="alert"><slot /></div>' },
    BaseSection: { template: '<section><slot /><slot name="actions" /></section>' },
    BaseSwitch: { template: '<input type="checkbox" />' },
    BaseCheckbox: { template: '<input type="checkbox" />' },
    GenerationSyncPreview: { template: '<div />' },
    GenerationLoadingScreen: { template: '<div />' },
    GenerationStages: { template: '<div />' },
    VolumeCompletePanel: { template: '<div />' },
    VolumeSceneReview: { template: '<div />' },
    VolumePlanPreview: { template: '<div />' },
    ChapterGateReport: { template: '<div />' },
    EmptyState: { template: '<div />' }
  }

  it('GenerationSetupView shows pause reason card for resumable run', async () => {
    const GenerationSetupView = (await import('@/components/story/GenerationSetupView.vue')).default
    const wrapper = mount(GenerationSetupView, {
      props: {
        resumable: {
          written: 2,
          total: 5,
          pauseReason: 'provider_error',
          pauseDetail: '503 from provider'
        },
        testPrefix: 'gen'
      },
      global: { stubs: baseStubs }
    })
    expect(wrapper.text()).toContain('provider error')
    expect(wrapper.text()).toContain('503 from provider')
    expect(wrapper.text()).toContain('Impact')
    expect(wrapper.text()).toContain('Next action')
    expect(wrapper.find('[data-test="gen-resume-btn"]').exists()).toBe(true)
  })

  it('GenerationRunView shows pause reason card when paused', async () => {
    const GenerationRunView = (await import('@/components/story/GenerationRunView.vue')).default
    const generator = {
      phase: { value: 'paused' },
      error: { value: null },
      progress: { statusText: '' },
      pauseReason: { value: 'user_pause' },
      pauseDetail: { value: 'Paused by user at a safe scene boundary.' },
      pauseRequested: { value: false },
      isCancelling: { value: false },
      canPause: { value: false },
      pause: vi.fn(),
      continueGeneration: vi.fn(),
      syncPreview: { value: [] },
      skipContinuityFixes: null,
      continuityFixesActive: { value: false },
      continuityFixesSkipped: { value: false }
    }
    const run = {
      generator,
      isActive: { value: true },
      currentScene: { value: 2 },
      totalScenes: { value: 5 },
      reset: vi.fn()
    }
    const wrapper = mount(GenerationRunView, {
      props: {
        run,
        sceneEval: {},
        testPrefix: 'run'
      },
      global: { stubs: baseStubs }
    })
    expect(wrapper.find('[data-test="run-pause-reason-card"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Paused by you')
    expect(wrapper.text()).toContain('Impact')
    expect(wrapper.text()).toContain('Next action')
    expect(wrapper.find('[data-test="run-continue-btn"]').exists()).toBe(true)
  })

  it('GenerationRunView emits open-panel for pause deep link', async () => {
    const GenerationRunView = (await import('@/components/story/GenerationRunView.vue')).default
    const generator = {
      phase: { value: 'paused' },
      error: { value: null },
      progress: { statusText: '' },
      pauseReason: { value: 'provider_error' },
      pauseDetail: { value: '503 upstream' },
      pauseRequested: { value: false },
      isCancelling: { value: false },
      canPause: { value: false },
      pause: vi.fn(),
      continueGeneration: vi.fn(),
      syncPreview: { value: [] },
      skipContinuityFixes: null,
      continuityFixesActive: { value: false },
      continuityFixesSkipped: { value: false }
    }
    const run = {
      generator,
      isActive: { value: true },
      currentScene: { value: 1 },
      totalScenes: { value: 3 },
      reset: vi.fn()
    }
    const wrapper = mount(GenerationRunView, {
      props: { run, sceneEval: {}, testPrefix: 'run' },
      global: { stubs: baseStubs }
    })
    const deepLinkBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('Check AI settings'))
    expect(deepLinkBtn).toBeTruthy()
    await deepLinkBtn.trigger('click')
    expect(wrapper.emitted('open-panel')).toBeTruthy()
    expect(wrapper.emitted('open-panel')[0]).toEqual(['settings'])
  })

  it('GenerationSetupView emits open-panel for resumable deep link', async () => {
    const GenerationSetupView = (await import('@/components/story/GenerationSetupView.vue')).default
    const wrapper = mount(GenerationSetupView, {
      props: {
        resumable: {
          written: 2,
          total: 5,
          pauseReason: 'budget_limit',
          pauseDetail: 'Budget cap reached'
        },
        testPrefix: 'gen'
      },
      global: { stubs: baseStubs }
    })
    const deepLinkBtn = wrapper.findAll('button').find((b) => b.text().includes('View usage'))
    expect(deepLinkBtn).toBeTruthy()
    await deepLinkBtn.trigger('click')
    expect(wrapper.emitted('open-panel')).toBeTruthy()
    expect(wrapper.emitted('open-panel')[0]).toEqual(['cost'])
  })
})

describe('useGenerationRunController resume conflict (P1.6)', () => {
  it('surfaces resumeError and refreshes resumable card on duplicate-active-run', async () => {
    const { useGenerationRunController } =
      await import('@/composables/generation/useGenerationRunController')
    const generator = {
      resumeGeneration: vi.fn(async () => ({ resumed: false, reason: 'duplicate-active-run' })),
      getResumableRun: vi.fn(async () => ({
        written: 1,
        total: 3,
        runId: 'r1',
        checkpointId: 'c1'
      })),
      confirmSync: vi.fn(),
      approveScene: vi.fn(),
      rejectScene: vi.fn()
    }
    const deps = {
      projectStore: { currentProjectId: 'p1' },
      manuscriptStore: {},
      storyDocuments: {},
      sceneEval: { reset: vi.fn() },
      exportAsText: vi.fn(),
      exportAsMarkdown: vi.fn(),
      exportTitle: 'Generated Story',
      selectedSceneIndex: { value: null },
      saveStatus: { value: null }
    }
    const ctrl = useGenerationRunController(generator, deps)
    await ctrl.resume()
    expect(generator.resumeGeneration).toHaveBeenCalled()
    expect(ctrl.resumeError.value).toContain('active generation run')
    expect(ctrl.resumableRun.value).toMatchObject({ runId: 'r1', checkpointId: 'c1' })
  })

  it('surfaces resumeError and restores card for non-duplicate resume failures', async () => {
    const { useGenerationRunController } =
      await import('@/composables/generation/useGenerationRunController')
    const generator = {
      resumeGeneration: vi.fn(async () => ({
        resumed: false,
        reason: 'subsection-count-mismatch'
      })),
      getResumableRun: vi.fn(async () => ({
        written: 2,
        total: 5,
        runId: 'r2',
        checkpointId: 'c2'
      })),
      confirmSync: vi.fn(),
      approveScene: vi.fn(),
      rejectScene: vi.fn()
    }
    const deps = {
      projectStore: { currentProjectId: 'p1' },
      manuscriptStore: {},
      storyDocuments: {},
      sceneEval: { reset: vi.fn() },
      exportAsText: vi.fn(),
      exportAsMarkdown: vi.fn(),
      exportTitle: 'Generated Story',
      selectedSceneIndex: { value: null },
      saveStatus: { value: null }
    }
    const ctrl = useGenerationRunController(generator, deps)
    await ctrl.resume()
    expect(ctrl.resumeError.value).toMatch(/manuscript structure changed/i)
    expect(ctrl.resumableRun.value).toMatchObject({ runId: 'r2', checkpointId: 'c2' })
  })
})
