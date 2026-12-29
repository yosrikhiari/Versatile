import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const { mockGetStatus } = vi.hoisted(() => ({ mockGetStatus: vi.fn() }))
vi.mock('@/stores/projectStore', () => ({
  useProjectStore: () => ({ currentProjectId: 'p1' })
}))
vi.mock('@/services/projectStatus', () => ({
  projectStatusProvider: { getStatus: mockGetStatus }
}))

import ProjectStatusPanel from '@/components/status/ProjectStatusPanel.vue'

const stubs = {
  BasePanelHeader: {
    template: '<header><h2>{{ title }}</h2><slot name="actions" /></header>',
    props: ['title', 'icon', 'meta']
  },
  BaseSection: {
    template:
      '<section :data-test="$attrs[\'data-test\']"><p>{{ description }}</p><slot /></section>',
    props: ['title', 'description', 'meta', 'first', 'dense']
  },
  BaseButton: {
    template:
      '<button type="button" :data-test="$attrs[\'data-test\']" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
    props: ['variant', 'size', 'icon', 'loading', 'disabled'],
    emits: ['click']
  },
  BaseChip: {
    template: '<span :data-test="$attrs[\'data-test\']"><slot /></span>',
    props: ['color', 'size', 'variant']
  },
  BaseAlert: {
    template: "<div :data-test=\"$attrs['data-test'] || 'alert'\"><slot /></div>",
    props: ['variant', 'title']
  },
  BaseIcon: { template: '<span />', props: ['name', 'size', 'class'] },
  EmptyState: {
    template:
      '<div data-test="empty">{{ title }}<button data-test="empty-action" @click="$emit(\'action\')">retry</button></div>',
    props: ['icon', 'title', 'description', 'actionLabel']
  },
  Skeleton: { template: '<div data-test="skeleton" />', props: ['variant', 'count'] }
}

const snapshot = {
  projectId: 'p1',
  generatedAt: '2026-12-29T12:00:00.000Z',
  items: [
    {
      id: 'manuscript',
      kind: 'manuscript',
      label: 'Manuscript',
      status: 'ok',
      detail: '3 scenes across 1 chapter · 1,200 words',
      to: '/editor/p1?panel=sections'
    },
    {
      id: 'generation-run',
      kind: 'generation',
      label: 'Generation run',
      status: 'warn',
      detail: 'Paused: budget_limit · Stale checkpoint: no update for 90 minutes.',
      to: '/editor/p1?panel=story-generator'
    },
    {
      id: 'kb-indexing',
      kind: 'kb',
      label: 'Knowledge indexing',
      status: 'unknown',
      detail: 'Could not read knowledge indexing: db down',
      to: '/editor/p1?panel=knowledge'
    }
  ]
}

function mountPanel() {
  return mount(ProjectStatusPanel, { global: { stubs } })
}

describe('ProjectStatusPanel (P5.2/P5.3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetStatus.mockResolvedValue(snapshot)
  })

  it('renders loading, empty, error with retry, and live states', async () => {
    let resolve
    mockGetStatus.mockReturnValue(
      new Promise((r) => {
        resolve = r
      })
    )
    const w = mountPanel()
    await w.vm.$nextTick()
    expect(w.find('[data-test="status-loading"]').exists()).toBe(true)
    resolve({ ...snapshot, items: [] })
    await flushPromises()
    expect(w.find('[data-test="status-empty"]').exists()).toBe(true)

    mockGetStatus.mockRejectedValueOnce(new Error('status provider down'))
    await w.find('[data-test="empty-action"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="status-error"]').exists()).toBe(true)
    expect(w.text()).toContain('status provider down')

    mockGetStatus.mockResolvedValueOnce(snapshot)
    await w.find('[data-test="status-retry"]').trigger('click')
    await flushPromises()
    await w.vm.$nextTick()
    expect(w.find('[data-test="status-list"]').exists()).toBe(true)
    expect(w.find('[data-test="status-item-manuscript"]').text()).toContain('Manuscript')
    expect(w.find('[data-test="status-item-manuscript"]').text()).toContain('1,200 words')
  })

  it('shows per-card warning/unknown states with deep links and no mutation controls', async () => {
    const w = mountPanel()
    await flushPromises()
    expect(w.find('[data-test="status-item-manuscript"]').text()).toContain('Ok')
    expect(w.find('[data-test="status-item-generation-run"]').text()).toContain('Warn')
    expect(w.find('[data-test="status-item-kb-indexing"]').text()).toContain('Unknown')
    expect(w.find('[data-test="status-item-kb-indexing"]').text()).toContain('db down')

    await w.find('[data-test="status-link-generation-run"]').trigger('click')
    expect(w.emitted('navigate')[0][0]).toBe('/editor/p1?panel=story-generator')

    const link = w.find('[data-test="status-link-manuscript"]')
    expect(link.attributes('href')).toBe('/editor/p1?panel=sections')
    expect(w.text()).toContain('Read-only')
    const buttons = w.findAll('button').map((b) => b.text().trim())
    expect(buttons).toEqual(['Refresh'])
  })
})
