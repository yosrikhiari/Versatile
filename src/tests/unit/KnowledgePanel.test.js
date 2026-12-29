import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const {
  mockListDocs,
  mockListJobs,
  mockArchive,
  mockRestore,
  mockIngest,
  mockRetry,
  mockCreateJob,
  mockRunJob,
  mockRefresh,
  mockCreateInspector,
  mockCitationsForTrace,
  mockExtractFileText
} = vi.hoisted(() => ({
  mockListDocs: vi.fn(),
  mockListJobs: vi.fn(),
  mockArchive: vi.fn(),
  mockRestore: vi.fn(),
  mockIngest: vi.fn(),
  mockRetry: vi.fn(),
  mockCreateJob: vi.fn(),
  mockRunJob: vi.fn(),
  mockRefresh: vi.fn(),
  mockCreateInspector: vi.fn(),
  mockCitationsForTrace: vi.fn(),
  mockExtractFileText: vi.fn()
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: () => ({ currentProjectId: 'p1' })
}))
vi.mock('@/services/knowledgeBase', () => ({
  listKnowledgeDocuments: mockListDocs,
  listKnowledgeJobs: mockListJobs,
  recoverInterruptedKnowledgeJobs: vi.fn(async () => []),
  archiveKnowledgeDocument: mockArchive,
  restoreKnowledgeDocument: mockRestore,
  ingestKnowledgeSource: mockIngest,
  retryKnowledgeJob: mockRetry,
  createKnowledgeJob: mockCreateJob,
  runKnowledgeJob: mockRunJob,
  refreshKnowledgeDocument: mockRefresh
}))
vi.mock('@/services/retrievalInspector', () => ({
  createRetrievalInspector: mockCreateInspector,
  citationsForTrace: mockCitationsForTrace
}))
vi.mock('@/services/pdfExtractorService', () => ({
  extractFileText: mockExtractFileText
}))

import KnowledgePanel from '@/components/knowledge/KnowledgePanel.vue'

const stubs = {
  BasePanelHeader: {
    template: '<header><h2>{{ title }}</h2><slot name="actions" /></header>',
    props: ['title', 'icon', 'meta']
  },
  BaseSection: {
    template:
      '<section :data-test="$attrs[\'data-test\']"><h3>{{ title }}</h3><slot /><slot name="actions" /></section>',
    props: ['title', 'description', 'meta', 'first', 'dense']
  },
  BaseButton: {
    template:
      '<button type="button" :data-test="$attrs[\'data-test\']" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
    props: ['variant', 'size', 'icon', 'loading', 'disabled']
  },
  BaseChip: {
    template: '<span :data-test="$attrs[\'data-test\']"><slot /></span>',
    props: ['color', 'size', 'variant', 'active']
  },
  BaseAlert: {
    template: "<div :data-test=\"$attrs['data-test'] || 'alert'\"><slot /></div>",
    props: ['variant', 'title']
  },
  BaseField: {
    template:
      '<label>{{ label }}<input :data-test="$attrs[\'data-test\']" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" /></label>',
    props: ['modelValue', 'label', 'placeholder', 'rows', 'hint', 'error']
  },
  BaseSelect: {
    template:
      '<select :aria-label="ariaLabel" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value || null)"><option value="">All sources</option><option v-for="o in options" :key="o.value" :value="o.value">{{ o.label }}</option></select>',
    props: ['modelValue', 'options', 'label', 'placeholder', 'ariaLabel', 'size']
  },
  BaseSegmented: {
    template:
      '<div role="group"><button v-for="o in options" :key="o.value" :data-test="`seg-${o.value}`" @click="$emit(\'update:modelValue\', o.value)">{{ o.label }}</button></div>',
    props: ['modelValue', 'options', 'size', 'ariaLabel']
  },
  EmptyState: {
    template:
      '<div data-test="empty">{{ title }}<button data-test="empty-action" @click="$emit(\'action\')">action</button></div>',
    props: ['icon', 'title', 'description', 'actionLabel']
  },
  Skeleton: { template: '<div data-test="skeleton" />', props: ['variant', 'count'] }
}

const doc = (over = {}) => ({
  id: 1,
  projectId: 'p1',
  fileName: 'Harbour Notes.txt',
  title: 'Harbour Notes',
  kbStatus: 'ready',
  chunkCount: 3,
  indexedCount: 3,
  failedCount: 0,
  storageBackend: 'idb',
  blobSize: 1200,
  checksum: 'abc123',
  archivedAt: null,
  lastError: null,
  importedAt: Date.now(),
  ...over
})

const trace = {
  query: 'harbour',
  projectId: 'p1',
  scope: { documentIds: [] },
  startedAt: new Date().toISOString(),
  durationMs: 12,
  config: {
    retriever: 'multi-hop-hybrid',
    embeddingModel: 'nomic-embed-text',
    lexicalEnabled: true,
    semanticEnabled: true,
    rerankEnabled: false
  },
  counts: { candidates: 2, selected: 1, lexicalCandidates: 1, semanticCandidates: 1 },
  budget: { maxTokens: 1000, usedTokens: 50 },
  candidates: [
    {
      chunkId: 'c1',
      documentId: 'doc-a',
      documentTitle: 'Harbour Notes',
      heading: 'Tariffs',
      lexicalScore: 0.8,
      semanticScore: 0.9,
      rrfScore: 0.03,
      finalScore: 0.03,
      rank: 1,
      selected: true,
      exclusionReason: null,
      provenance: { sourceKind: 'research_chunk', sourceId: 'c1', projectId: 'p1' }
    },
    {
      chunkId: 'c2',
      documentId: 'doc-a',
      documentTitle: 'Harbour Notes',
      lexicalScore: 0.05,
      semanticScore: null,
      rrfScore: null,
      finalScore: null,
      rank: null,
      selected: false,
      exclusionReason: 'below_lexical_threshold',
      provenance: { sourceKind: 'research_chunk', sourceId: 'c2', projectId: 'p1' }
    }
  ],
  selectedChunkIds: ['c1'],
  persisted: true,
  persistedTraceId: 7
}

function mountPanel() {
  return mount(KnowledgePanel, { global: { stubs } })
}

describe('KnowledgePanel (P4.4/P4.5)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListDocs.mockResolvedValue([])
    mockListJobs.mockResolvedValue([])
    mockArchive.mockResolvedValue(doc({ kbStatus: 'archived' }))
    mockRestore.mockResolvedValue({
      document: doc({ kbStatus: 'indexing' }),
      job: { id: 2, status: 'completed' }
    })
    mockIngest.mockResolvedValue({ document: doc(), job: { id: 3, status: 'completed' } })
    mockRetry.mockResolvedValue({ id: 4, status: 'completed' })
    mockCreateJob.mockResolvedValue({ id: 5, status: 'queued' })
    mockRunJob.mockResolvedValue({ id: 5, status: 'completed' })
    mockRefresh.mockResolvedValue({ kbStatus: 'ready', indexedCount: 3 })
    mockCreateInspector.mockReturnValue({ inspect: vi.fn(async () => trace) })
    mockCitationsForTrace.mockResolvedValue([
      {
        chunkId: 'c1',
        documentId: 'doc-a',
        documentTitle: 'Harbour Notes',
        snippet: 'Harbour tariffs were paid in salt.'
      }
    ])
  })

  it('renders loading, empty with an action, and error with retry', async () => {
    let resolveDocs
    mockListDocs.mockReturnValue(
      new Promise((r) => {
        resolveDocs = r
      })
    )
    const w = mountPanel()
    await w.vm.$nextTick()
    expect(w.find('[data-test="knowledge-loading"]').exists()).toBe(true)
    resolveDocs([])
    await flushPromises()
    expect(w.find('[data-test="knowledge-empty"]').exists()).toBe(true)
    await w.find('[data-test="empty-action"]').trigger('click')
    expect(w.find('[data-test="knowledge-register"]').exists()).toBe(true)

    mockListDocs.mockRejectedValueOnce(new Error('db down'))
    await w.find('[data-test="knowledge-refresh"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="knowledge-error"]').exists()).toBe(true)
    expect(w.text()).toContain('db down')
  })

  it('shows document statuses, filters archived, and archives/restores', async () => {
    const active = doc({ id: 1, kbStatus: 'ready' })
    const archived = doc({
      id: 2,
      fileName: 'Old.txt',
      kbStatus: 'archived',
      archivedAt: '2026-01-01'
    })
    const failed = doc({
      id: 3,
      fileName: 'Failed.txt',
      kbStatus: 'failed',
      lastError: 'Storage quota exceeded.',
      chunkCount: 2,
      indexedCount: 0,
      failedCount: 2
    })
    mockListDocs.mockResolvedValue([active, archived, failed])
    const w = mountPanel()
    await flushPromises()
    expect(w.find('[data-test="knowledge-doc-1"]').text()).toContain('Ready')
    expect(w.find('[data-test="knowledge-doc-1"]').text()).toContain('3 / 3')
    expect(w.find('[data-test="knowledge-doc-3"]').text()).toContain('Failed')
    expect(w.find('[data-test="knowledge-doc-3"]').text()).toContain('Storage quota exceeded')

    await w.find('[data-test="knowledge-doc-1"] [data-test="kb-archive-1"]').trigger('click')
    await flushPromises()
    expect(mockArchive).toHaveBeenCalledWith(1)

    await w.find('[data-test="seg-archived"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="knowledge-doc-1"]').exists()).toBe(false)
    expect(w.find('[data-test="knowledge-doc-2"]').exists()).toBe(true)
    await w.find('[data-test="kb-restore-2"]').trigger('click')
    await flushPromises()
    expect(mockRestore).toHaveBeenCalledWith(2)

    await w.find('[data-test="seg-all"]').trigger('click')
    await flushPromises()
    await w.find('[data-test="kb-retry-3"]').trigger('click')
    await flushPromises()
    expect(mockCreateJob).toHaveBeenCalled()
    expect(mockRunJob).toHaveBeenCalled()
  })

  it('registers a file source through the ingestion service', async () => {
    mockListDocs.mockResolvedValue([doc()])
    mockExtractFileText.mockResolvedValue({
      text: 'Harbour tariffs.',
      isScanned: false,
      fileName: 'notes.txt'
    })
    const w = mountPanel()
    await flushPromises()
    const input = w.find('[data-test="knowledge-file-input"]')
    const file = new File(['Harbour tariffs.'], 'notes.txt', { type: 'text/plain' })
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')
    await flushPromises()
    expect(mockIngest).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'p1',
        fileName: 'notes.txt',
        text: 'Harbour tariffs.'
      })
    )
  })

  it('applies the PDF parser preset, passes layout metadata, and surfaces layout warnings', async () => {
    mockListDocs.mockResolvedValue([])
    const layout = {
      text: '  Two column body  ',
      blocks: [],
      pageCount: 1,
      usedLayout: true,
      lowConfidence: false,
      warnings: ['Auto preset resolved to academic.'],
      preset: 'academic',
      resolvedPreset: 'academic'
    }
    mockExtractFileText.mockResolvedValue({
      text: layout.text,
      isScanned: false,
      fileName: 'paper.pdf',
      layout
    })
    mockIngest.mockResolvedValue({
      document: doc({ fileName: 'paper.pdf' }),
      job: {
        id: 3,
        status: 'completed',
        meta: { layoutWarnings: ['Heuristic layout may be incomplete.'] }
      }
    })
    const w = mountPanel()
    await flushPromises()
    expect(w.text()).toMatch(/heuristic/i)

    await w.find('[data-test="seg-academic"]').trigger('click')
    const input = w.find('[data-test="knowledge-file-input"]')
    const file = new File(['  Two column body  '], 'paper.pdf', { type: 'application/pdf' })
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')
    await flushPromises()

    expect(mockExtractFileText).toHaveBeenCalledWith(file, undefined, { preset: 'academic' })
    expect(mockIngest).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'p1',
        fileName: 'paper.pdf',
        text: '  Two column body  ',
        layout: expect.objectContaining({ preset: 'academic' })
      })
    )
    expect(w.find('[data-test="knowledge-layout-warnings"]').text()).toContain(
      'Heuristic layout may be incomplete.'
    )
  })

  it('runs a recall test, shows trace scores/provenance/citations, and labels unmeasured eval', async () => {
    mockListDocs.mockResolvedValue([doc()])
    const w = mountPanel()
    await flushPromises()
    await w.find('[data-test="recall-query"] input').setValue('harbour')
    await w.find('[data-test="recall-run"]').trigger('click')
    await flushPromises()
    expect(mockCreateInspector).toHaveBeenCalled()
    const inspect = mockCreateInspector.mock.results[0].value.inspect
    expect(inspect).toHaveBeenCalledWith(
      'harbour',
      expect.objectContaining({ projectId: 'p1', persist: true })
    )
    expect(w.find('[data-test="recall-trace"]').exists()).toBe(true)
    expect(w.find('[data-test="recall-trace"]').text()).toContain('multi-hop-hybrid')
    expect(w.find('[data-test="recall-trace"]').text()).toContain('Harbour Notes')
    expect(w.find('[data-test="recall-candidate-c1"]').text()).toContain('0.800')
    expect(w.find('[data-test="recall-candidate-c2"]').text()).toContain('below_lexical_threshold')
    expect(w.find('[data-test="recall-citations"]').text()).toContain(
      'Harbour tariffs were paid in salt.'
    )
    expect(w.find('[data-test="recall-unmeasured"]').text()).toContain('not measured')
    expect(w.find('[data-test="recall-persisted"]').text()).toContain('7')

    mockCreateInspector.mockReturnValue({
      inspect: vi.fn(async () => {
        throw new Error('retrieval offline')
      })
    })
    await w.find('[data-test="recall-run"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test="recall-error"]').text()).toContain('retrieval offline')
  })
})
