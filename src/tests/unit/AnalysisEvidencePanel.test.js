import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const { mockListFindings, mockListDrafts, mockPreviewPromote, mockApplyPromote, mockCancelDraft } =
  vi.hoisted(() => ({
    mockListFindings: vi.fn(),
    mockListDrafts: vi.fn(),
    mockPreviewPromote: vi.fn(),
    mockApplyPromote: vi.fn(),
    mockCancelDraft: vi.fn()
  }))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: () => ({ currentProjectId: 'p1' })
}))
vi.mock('@/services/analysisEvidence', () => ({
  listEvidenceFindings: mockListFindings
}))
vi.mock('@/services/promoteActionService', () => ({
  listPromoteDrafts: mockListDrafts,
  previewPromote: mockPreviewPromote,
  applyPromote: mockApplyPromote,
  cancelPromoteDraft: mockCancelDraft
}))

import AnalysisEvidencePanel from '@/components/analysis/AnalysisEvidencePanel.vue'

const stubs = {
  BasePanelHeader: {
    template: '<div data-test="header"><slot name="actions" />{{ title }}</div>',
    props: ['title', 'icon', 'meta']
  },
  BaseSection: {
    template:
      '<section :data-test="$attrs[\'data-test\']"><slot /><slot name="actions" /></section>',
    props: ['title', 'description', 'meta', 'first', 'dense']
  },
  BaseButton: {
    template:
      '<button type="button" :data-test="$attrs[\'data-test\']" @click="$emit(\'click\')"><slot /></button>'
  },
  BaseChip: {
    template:
      '<button type="button" :data-test="$attrs[\'data-test\']" @click="$emit(\'click\')"><slot /></button>',
    props: ['variant', 'size', 'active', 'color']
  },
  BaseAlert: {
    template: '<div data-test="alert" :data-test2="$attrs[\'data-test\']"><slot /></div>',
    props: ['variant', 'title']
  },
  EmptyState: {
    template:
      '<div data-test="empty">{{ title }}<button data-test="empty-action" @click="$emit(\'action\')">retry</button></div>',
    props: ['icon', 'title', 'description', 'actionLabel']
  },
  Skeleton: { template: '<div data-test="skeleton" />', props: ['variant', 'count'] }
}

const resolvedFinding = {
  id: 1,
  projectId: 'p1',
  kind: 'book_analysis_character',
  summary: 'Ethan appears in Chapter 1 / Scene 1',
  detail: 'protagonist — watchful',
  evidenceStatus: 'resolved',
  provenance: [
    {
      sourceKind: 'scene',
      sourceId: 11,
      projectId: 'p1',
      locationLabel: 'Chapter 1 / Scene 1',
      quote: 'Ethan searched the barn.',
      evidenceStatus: 'resolved'
    }
  ]
}
const inferredFinding = {
  id: 2,
  projectId: 'p1',
  kind: 'book_analysis_key_fact',
  summary: 'Ethan is looking for a map.',
  detail: 'From Chapter 1 / Scene 1',
  evidenceStatus: 'inferred',
  provenance: [
    {
      sourceKind: 'scene',
      sourceId: 11,
      projectId: 'p1',
      inferred: true,
      inferenceReason: 'Model-extracted key fact; verify it against the scene.',
      evidenceStatus: 'inferred'
    }
  ]
}
const unresolvedFinding = {
  id: 3,
  projectId: 'p1',
  kind: 'book_analysis_unresolved_alias',
  summary: 'Name "E" was not merged into one character',
  evidenceStatus: 'unresolved',
  provenance: [
    {
      sourceKind: 'unknown',
      inferred: true,
      inferenceReason: 'Ambiguous candidates',
      evidenceStatus: 'unresolved'
    }
  ]
}

function mountPanel() {
  return mount(AnalysisEvidencePanel, { global: { stubs } })
}

describe('AnalysisEvidencePanel (P3.3/P3.5)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListFindings.mockResolvedValue([])
    mockListDrafts.mockResolvedValue([])
  })

  it('renders loading, empty with a refresh action, and error with retry', async () => {
    let resolveFindings
    mockListFindings.mockReturnValue(
      new Promise((r) => {
        resolveFindings = r
      })
    )
    const w = mountPanel()
    await w.vm.$nextTick()
    expect(w.find('[data-test="evidence-loading"]').exists()).toBe(true)
    resolveFindings([])
    await flushPromises()
    expect(w.find('[data-test="evidence-empty"]').exists()).toBe(true)
    expect(w.text()).toContain('No evidence findings yet')
    mockListFindings.mockRejectedValueOnce(new Error('db down'))
    await w.find('[data-test="empty-action"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="evidence-error"]').exists()).toBe(true)
    expect(w.text()).toContain('db down')
  })

  it('shows resolved/inferred/unresolved labels, filters, and source jump', async () => {
    mockListFindings.mockResolvedValue([resolvedFinding, inferredFinding, unresolvedFinding])
    const w = mountPanel()
    await flushPromises()
    expect(w.find('[data-test="evidence-finding-1"]').text()).toContain('Resolved')
    expect(w.find('[data-test="evidence-finding-2"]').text()).toContain('Inferred')
    expect(w.find('[data-test="evidence-finding-3"]').text()).toContain('Unresolved')
    expect(w.find('[data-test="evidence-filter-all"]').text()).toContain('3')
    expect(w.find('[data-test="evidence-filter-resolved"]').text()).toContain('1')

    await w.find('[data-test="evidence-finding-1"]').trigger('click')
    expect(w.find('[data-test="evidence-detail"]').text()).toContain('Ethan searched the barn.')
    await w.find('[data-test="evidence-source-jump"]').trigger('click')
    expect(w.emitted('navigate')[0][0]).toEqual({
      type: 'open-section',
      payload: { subsectionId: 11 }
    })

    await w.find('[data-test="evidence-filter-inferred"]').trigger('click')
    expect(w.find('[data-test="evidence-finding-1"]').exists()).toBe(false)
    expect(w.find('[data-test="evidence-finding-2"]').exists()).toBe(true)
    await w.find('[data-test="evidence-finding-2"]').trigger('click')
    expect(w.find('[data-test="evidence-detail"]').text()).toContain(
      'Model-extracted key fact; verify it against the scene.'
    )
    await w.find('[data-test="evidence-filter-unresolved"]').trigger('click')
    expect(w.find('[data-test="evidence-finding-3"]').exists()).toBe(true)
    expect(w.find('[data-test="evidence-finding-2"]').exists()).toBe(false)
  })

  it('creates a promote draft, blocks auto-apply for inferred evidence, and can cancel', async () => {
    mockListFindings.mockResolvedValue([inferredFinding])
    const draft = {
      id: 'd1',
      projectId: 'p1',
      sourceKind: 'analysis_finding',
      sourceId: 2,
      targetKind: 'style_candidate',
      status: 'draft',
      applyKey: 'k1',
      payload: { label: 'Ethan is looking for a map.', text: 'From Chapter 1 / Scene 1' },
      provenance: inferredFinding.provenance,
      evidenceStatus: 'inferred',
      conflicts: []
    }
    mockPreviewPromote.mockResolvedValue(draft)
    mockListDrafts.mockResolvedValueOnce([]).mockResolvedValue([draft])
    mockApplyPromote
      .mockResolvedValueOnce({
        draftId: 'd1',
        status: 'conflict',
        message: 'Evidence is inferred; explicit review is required before applying.'
      })
      .mockResolvedValueOnce({ draftId: 'd1', status: 'applied', appliedId: 7 })
    mockCancelDraft.mockResolvedValue({ ...draft, status: 'cancelled' })

    const w = mountPanel()
    await flushPromises()
    await w.find('[data-test="evidence-finding-2"]').trigger('click')
    await w.find('[data-test="promote-style"]').trigger('click')
    await flushPromises()
    expect(mockPreviewPromote).toHaveBeenCalledTimes(1)
    const input = mockPreviewPromote.mock.calls[0][0]
    expect(input).toMatchObject({
      projectId: 'p1',
      sourceKind: 'analysis_finding',
      sourceId: 2,
      targetKind: 'style_candidate'
    })
    expect(input.provenance).toEqual(inferredFinding.provenance)
    expect(w.find('[data-test="promote-drafts"]').exists()).toBe(true)
    expect(w.text()).toContain('evidence inferred')

    await w.find('[data-test="apply-draft"]').trigger('click')
    await flushPromises()
    expect(mockApplyPromote.mock.calls[0][1]).toEqual({ reviewed: false })
    expect(w.text()).toContain('explicit review is required')

    await w.find('[data-test="review-apply-draft"]').trigger('click')
    await flushPromises()
    expect(mockApplyPromote.mock.calls[1][1]).toEqual({ reviewed: true })
    expect(w.text()).toContain('Applied as #7')

    mockListDrafts.mockResolvedValue([draft])
    await w.find('[data-test="cancel-draft"]').trigger('click')
    await flushPromises()
    expect(mockCancelDraft).toHaveBeenCalledWith('d1')
  })
})
