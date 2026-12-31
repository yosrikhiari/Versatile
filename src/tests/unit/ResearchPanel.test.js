import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, nextTick } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'

const state = vi.hoisted(() => ({
  addToast: vi.fn(),
  importFiles: vi.fn(async () => {}),
  checkFileSizes: vi.fn(() => true),
  retryFailedChunks: vi.fn(),
  onAsyncError: vi.fn()
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: () => ({
    currentProjectId: 'p1',
    currentProjectName: 'Harbour Book',
    currentAuthorName: 'Tester',
    updateProjectInfo: vi.fn()
  })
}))

vi.mock('@/composables/useResearchDocuments', async () => {
  const { ref: vueRef } = await import('vue')
  state.documents = vueRef([])
  state.isImporting = vueRef(false)
  state.importProgress = vueRef('')
  state.importPercent = vueRef(0)
  state.importError = vueRef(null)
  state.showSizeWarning = vueRef(false)
  state.pendingImportInfo = vueRef({ files: [], totalChars: 0 })
  state.truncationInfo = vueRef(null)
  state.pdfPreset = vueRef('auto')
  state.layoutWarnings = vueRef([])
  return {
    useResearchDocuments: () => ({
      documents: state.documents,
      isImporting: state.isImporting,
      importProgress: state.importProgress,
      importPercent: state.importPercent,
      importError: state.importError,
      showSizeWarning: state.showSizeWarning,
      pendingImportInfo: state.pendingImportInfo,
      truncationInfo: state.truncationInfo,
      pdfPreset: state.pdfPreset,
      layoutWarnings: state.layoutWarnings,
      loadDocuments: vi.fn(async () => {}),
      importFiles: state.importFiles,
      importFromUrl: vi.fn(async () => {}),
      checkFileSizes: state.checkFileSizes,
      confirmImport: vi.fn(),
      cancelImport: vi.fn(),
      removeDocument: vi.fn(async () => {}),
      getDocumentChunks: vi.fn(async () => []),
      getAllChunks: vi.fn(async () => []),
      reindexDocument: vi.fn(async () => {}),
      isExtracting: vueRef(false),
      entityExtractionError: vueRef(''),
      entityExtractionResult: vueRef(null),
      extractEntities: vi.fn(async () => {}),
      acceptEntityExtraction: vi.fn(),
      clearEntityExtraction: vi.fn()
    })
  }
})

vi.mock('@/composables/useEmbeddingIndexer', () => ({
  useEmbeddingIndexer: () => ({
    indexProgress: ref({}),
    retryFailedChunks: state.retryFailedChunks
  })
}))
vi.mock('@/composables/useNotifications', () => ({
  useNotifications: () => ({ addToast: state.addToast })
}))
vi.mock('@/composables/useAsyncError', () => ({
  useAsyncError: () => ({ onAsyncError: state.onAsyncError })
}))
vi.mock('@/services/researchDb', () => ({
  getDocumentStatusCounts: vi.fn(async () => ({ total: 0, READY: 0, FAILED: 0 })),
  searchLexical: vi.fn(async () => []),
  semanticSearch: vi.fn(async () => [])
}))
vi.mock('@/services/embeddingService', () => ({
  getEmbeddings: vi.fn(async () => ({ vectors: [] }))
}))
vi.mock('@/services/embeddingQueue', () => ({
  resume: vi.fn(async () => 0)
}))
vi.mock('@/services/openLibraryService', () => ({
  searchOpenLibraryMetadata: vi.fn(async () => ({ results: [] }))
}))

import ResearchPanel from '@/components/research/ResearchPanel.vue'

const stubs = {
  ErrorBoundary: {
    template: '<div><slot /></div>',
    props: ['fallbackTitle', 'fallbackDescription']
  },
  BaseIcon: { template: '<span />', props: ['name', 'size'] },
  BasePanelHeader: {
    template: '<header><h2>{{ title }}</h2><slot name="actions" /></header>',
    props: ['title', 'icon', 'meta']
  },
  BaseButton: {
    template:
      '<button type="button" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
    props: ['variant', 'size', 'icon', 'loading', 'disabled', 'title', 'ariaPressed', 'ariaLabel']
  },
  BaseSegmented: {
    template:
      '<div role="group"><button v-for="o in options" :key="o.value" :data-test="`seg-${o.value}`" @click="$emit(\'update:modelValue\', o.value)">{{ o.label }}</button></div>',
    props: ['modelValue', 'options', 'size', 'ariaLabel']
  },
  BaseAlert: {
    template: "<div :data-test=\"$attrs['data-test'] || 'alert'\"><slot /></div>",
    props: ['variant', 'title']
  },
  VirtualScrollList: { template: '<div><slot /></div>', props: ['items', 'itemHeight', 'keyProp'] },
  Skeleton: { template: '<div />', props: ['variant', 'count', 'size', 'label'] }
}

describe('ResearchPanel parser preset and layout warnings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.checkFileSizes.mockReturnValue(true)
  })

  it('shows the preset selector and heuristic note, and forwards the chosen preset on import', async () => {
    const w = mount(ResearchPanel, { global: { stubs } })
    await flushPromises()
    expect(w.text()).toMatch(/heuristic/i)
    expect(w.find('[data-test="seg-auto"]').text()).toBe('Auto')

    await w.find('[data-test="seg-academic"]').trigger('click')
    expect(state.pdfPreset.value).toBe('academic')

    const input = w.find('[data-test="research-file-input"]')
    const file = new File(['paper'], 'paper.pdf', { type: 'application/pdf' })
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')
    await flushPromises()

    expect(state.checkFileSizes).toHaveBeenCalled()
    expect(state.importFiles).toHaveBeenCalledWith(
      [expect.objectContaining({ name: 'paper.pdf' })],
      {
        preset: 'academic'
      }
    )
    expect(state.addToast).toHaveBeenCalledWith('Import complete.', 'success')
  })

  it('renders layout warnings from the composable after an import', async () => {
    const w = mount(ResearchPanel, { global: { stubs } })
    await flushPromises()
    expect(w.find('[data-test="research-layout-warnings"]').exists()).toBe(false)

    state.layoutWarnings.value = [
      'Stored PDF layout metadata did not match this document; used plain text chunking.'
    ]
    await nextTick()
    const alert = w.find('[data-test="research-layout-warnings"]')
    expect(alert.exists()).toBe(true)
    expect(alert.text()).toContain('used plain text chunking')
  })
})
