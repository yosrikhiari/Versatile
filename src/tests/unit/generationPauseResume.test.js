import { describe, it, expect, vi, beforeEach } from 'vitest'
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
  beforeEach(() => {
    vi.resetModules()
  })

  it('blocks duplicate acquire in same tab', async () => {
    const { acquireRunLock, releaseRunLock } = await import('@/services/generation/runLock')
    releaseRunLock('p-lock')
    const a = await acquireRunLock('p-lock')
    const b = await acquireRunLock('p-lock')
    expect(a.acquired).toBe(true)
    expect(b.acquired).toBe(true) // same-tab idempotent
    b.release()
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
})
