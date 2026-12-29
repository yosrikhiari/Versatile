import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import CostDashboard from '@/components/cost/CostDashboard.vue'

const { mockHydrateFromLedger, mockClearSession, mockSessionLog, mockDataSource } = vi.hoisted(
  () => ({
    mockHydrateFromLedger: vi.fn(() => Promise.resolve()),
    mockClearSession: vi.fn(),
    mockSessionLog: { value: [] },
    mockDataSource: { value: 'ledger' }
  })
)

vi.mock('@/stores/costTrackingStore', () => ({
  useCostTrackingStore: () => ({
    get sessionLog() {
      return mockSessionLog.value
    },
    get dataSource() {
      return mockDataSource.value
    },
    hydrateFromLedger: mockHydrateFromLedger,
    clearSession: mockClearSession
  })
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: () => ({
    currentProjectId: 'p1'
  })
}))

const stubs = {
  BasePanelHeader: {
    template: '<div data-test="header"><slot />{{ title }}</div>',
    props: ['title', 'icon', 'meta']
  },
  BaseSection: {
    template:
      '<section :data-title="title"><h2>{{ title }}</h2><slot /><slot name="actions" /></section>',
    props: ['title', 'description', 'first', 'dense']
  },
  BaseButton: { template: '<button @click="$emit(\'click\')"><slot /></button>' },
  BaseSelect: {
    template:
      '<select :aria-label="ariaLabel" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option value="">{{ placeholder }}</option><option v-for="o in options" :key="o.value" :value="o.value">{{ o.label }}</option></select>',
    props: ['modelValue', 'options', 'placeholder', 'size', 'ariaLabel']
  },
  BaseAlert: { template: '<div data-test="alert"><slot /></div>', props: ['variant', 'title'] },
  EmptyState: {
    template: '<div data-test="empty">{{ title }}</div>',
    props: ['icon', 'title', 'description']
  },
  Skeleton: { template: '<div data-test="skeleton" />', props: ['variant', 'count'] }
}

function mountDashboard() {
  return mount(CostDashboard, { global: { stubs } })
}

describe('CostDashboard (P1.5)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mockSessionLog.value = []
    mockDataSource.value = 'ledger'
    mockHydrateFromLedger.mockReset()
    mockHydrateFromLedger.mockResolvedValue(undefined)
    mockClearSession.mockReset()
  })

  it('renders loading state while hydrating', async () => {
    let resolve
    mockHydrateFromLedger.mockReturnValue(
      new Promise((r) => {
        resolve = r
      })
    )
    const wrapper = mountDashboard()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="skeleton"]').exists()).toBe(true)
    resolve()
    await flushPromises()
  })

  it('renders error state when hydration fails', async () => {
    mockHydrateFromLedger.mockRejectedValue(new Error('db down'))
    const wrapper = mountDashboard()
    await flushPromises()
    expect(wrapper.find('[data-test="alert"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('db down')
  })

  it('renders empty state when there are no entries', async () => {
    const wrapper = mountDashboard()
    await flushPromises()
    expect(wrapper.find('[data-test="empty"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('No cost data yet')
  })

  it('renders ready state with totals, unknown labels, and filters', async () => {
    mockSessionLog.value = [
      {
        id: 1,
        timestamp: 1000,
        provider: 'ollama',
        model: 'qwen3:8b',
        status: 'succeeded',
        step: 'draft',
        runId: 'r1',
        chapterId: 1,
        sceneId: 2,
        cost: 0,
        costState: 'known',
        totalTokens: 100,
        tokensState: 'known',
        cacheState: 'unknown'
      },
      {
        id: 2,
        timestamp: 2000,
        provider: 'openai',
        model: 'gpt-4o',
        status: 'failed',
        step: 'critique',
        runId: 'r2',
        chapterId: 2,
        sceneId: 3,
        cost: 0.01,
        costState: 'known',
        totalTokens: null,
        tokensState: 'unknown',
        cacheState: 'unknown'
      }
    ]
    const wrapper = mountDashboard()
    await flushPromises()
    expect(wrapper.find('[data-test="empty"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('This session')
    expect(wrapper.text()).toContain('Unknown')
    expect(wrapper.find('select[aria-label="Filter by provider"]').exists()).toBe(true)
    expect(wrapper.find('select[aria-label="Filter by model"]').exists()).toBe(true)
  })

  it('shows research citation provenance when a ledger call carries it', async () => {
    mockSessionLog.value = [
      {
        id: 1,
        timestamp: 1000,
        provider: 'ollama',
        model: 'qwen3:8b',
        status: 'succeeded',
        step: 'write-scene',
        cost: 0,
        costState: 'known',
        totalTokens: 100,
        tokensState: 'known',
        cacheState: 'known',
        meta: {
          researchCitations: [
            {
              sourceKind: 'research_document',
              sourceId: 'Harbour Notes',
              locationLabel: 'Harbour Notes',
              inferred: true
            }
          ]
        }
      }
    ]
    const wrapper = mountDashboard()
    await flushPromises()
    const recent = wrapper.find('[data-title="Recent calls"]')
    expect(recent.text()).toContain('Harbour Notes')
    expect(recent.text()).toContain('inferred')
  })

  it('filters recent calls by provider', async () => {
    mockSessionLog.value = [
      {
        id: 1,
        timestamp: 1000,
        provider: 'ollama',
        model: 'qwen3:8b',
        status: 'succeeded',
        step: 'draft',
        runId: 'r1',
        cost: 0,
        costState: 'known',
        totalTokens: 100,
        tokensState: 'known',
        cacheState: 'known'
      },
      {
        id: 2,
        timestamp: 2000,
        provider: 'openai',
        model: 'gpt-4o',
        status: 'succeeded',
        step: 'draft',
        runId: 'r2',
        cost: 0.01,
        costState: 'known',
        totalTokens: 200,
        tokensState: 'known',
        cacheState: 'known'
      }
    ]
    const wrapper = mountDashboard()
    await flushPromises()
    const select = wrapper.find('select[aria-label="Filter by provider"]')
    await select.setValue('openai')
    await flushPromises()
    const recentSection = wrapper.find('[data-title="Recent calls"]')
    expect(recentSection.exists()).toBe(true)
    expect(recentSection.text()).toContain('gpt-4o')
    expect(recentSection.text()).not.toContain('qwen3:8b')
  })
})
