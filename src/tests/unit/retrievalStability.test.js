import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/services/researchDb', () => ({
  semanticSearch: vi.fn(),
  searchLexical: vi.fn(),
  getAllResearchDocuments: vi.fn()
}))
vi.mock('@/services/embeddingService', () => ({
  getEmbedding: vi.fn()
}))

const researchDb = await import('@/services/researchDb')
const embeddingService = await import('@/services/embeddingService')
const { compareRetrievalTraces, runRetrievalStabilityCheck } =
  await import('@/services/retrievalStability')

function trace(selectedChunkIds, opts = {}) {
  return {
    query: opts.query || 'harbour',
    projectId: 'p1',
    scope: {},
    startedAt: new Date().toISOString(),
    config: { retriever: 'multi-hop-hybrid' },
    counts: {
      candidates: opts.candidates?.length ?? selectedChunkIds.length,
      selected: selectedChunkIds.length
    },
    budget: { maxTokens: 1000, usedTokens: 10 },
    candidates:
      opts.candidates ??
      selectedChunkIds.map((id) => ({
        chunkId: id,
        selected: true,
        provenance: { sourceKind: 'research_chunk', sourceId: id, projectId: 'p1' }
      })),
    selectedChunkIds,
    persisted: false
  }
}

describe('retrieval stability check (P4.6)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    researchDb.searchLexical.mockResolvedValue([])
    researchDb.semanticSearch.mockResolvedValue([])
    researchDb.getAllResearchDocuments.mockResolvedValue([])
    embeddingService.getEmbedding.mockResolvedValue(null)
  })

  it('flags unstable citations and null evidence across reruns', () => {
    const stable = compareRetrievalTraces([
      { label: 'run-1', trace: trace(['c1', 'c2']) },
      { label: 'run-2', trace: trace(['c1', 'c2']) }
    ])
    expect(stable.stable).toBe(true)
    expect(stable.stableChunkIds).toEqual(['c1', 'c2'])
    expect(stable.unstableChunkIds).toEqual([])
    expect(stable.nullEvidenceRuns).toEqual([])

    const unstable = compareRetrievalTraces([
      { label: 'run-1', trace: trace(['c1', 'c2']) },
      { label: 'run-2', trace: trace(['c1', 'c3']) }
    ])
    expect(unstable.stable).toBe(false)
    expect(unstable.stableChunkIds).toEqual(['c1'])
    expect(unstable.unstableChunkIds.sort()).toEqual(['c2', 'c3'])

    const nullEvidence = compareRetrievalTraces([
      { label: 'run-1', trace: trace(['c1']) },
      { label: 'run-2', trace: trace([]) }
    ])
    expect(nullEvidence.stable).toBe(false)
    expect(nullEvidence.nullEvidenceRuns).toEqual(['run-2'])

    const missingProvenance = compareRetrievalTraces([
      {
        label: 'run-1',
        trace: trace(['c1'], {
          candidates: [{ chunkId: 'c1', selected: true, provenance: null }]
        })
      }
    ])
    expect(missingProvenance.stable).toBe(false)
    expect(missingProvenance.missingProvenance).toEqual([{ run: 'run-1', chunkId: 'c1' }])
  })

  it('runs the inspector across reruns/configs with persisted traces disabled and reports instability', async () => {
    researchDb.searchLexical
      .mockResolvedValueOnce([
        { id: 'c1', documentId: 'doc-a', text: 'Harbour tariffs.', _score: 0.8 }
      ])
      .mockResolvedValueOnce([
        { id: 'c2', documentId: 'doc-a', text: 'Manifest ledger.', _score: 0.9 }
      ])
    const report = await runRetrievalStabilityCheck({
      queries: ['harbour'],
      scope: { projectId: 'p1' },
      runs: 2
    })
    expect(report.runs).toBe(2)
    expect(report.stable).toBe(false)
    expect(report.unstableChunkIds.sort()).toEqual(['c1', 'c2'])
    expect(report.persistedAny).toBe(false)

    const configReport = await runRetrievalStabilityCheck({
      queries: ['harbour'],
      scope: { projectId: 'p1' },
      runs: 1,
      configs: [
        { label: 'lexical', scope: { rerank: false } },
        { label: 'rerank', scope: { rerank: true } }
      ]
    })
    expect(configReport.runs).toBe(2)
    expect(configReport.runLabels).toEqual(['lexical:harbour#1', 'rerank:harbour#1'])
  })
})
