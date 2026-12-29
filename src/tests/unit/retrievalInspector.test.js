import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/services/researchDb', () => ({
  semanticSearch: vi.fn(),
  searchLexical: vi.fn(),
  getAllResearchDocuments: vi.fn()
}))
vi.mock('@/services/embeddingService', () => ({
  getEmbedding: vi.fn()
}))
vi.mock('@/services/rerankingService', () => ({
  rerankChunks: vi.fn(async ({ chunks }) => chunks)
}))

const { db } = await import('@/services/db-core')
const researchDb = await import('@/services/researchDb')
const embeddingService = await import('@/services/embeddingService')
const { multiHopRetrievalWithTrace } = await import('@/services/ragMultiHopRetrieval')
const { createRetrievalInspector, listRetrievalTraces } =
  await import('@/services/retrievalInspector')

function chunk(id, documentId, text, score = 0.9) {
  return { id, documentId, text, _score: score, heading: 'H' }
}

describe('RetrievalInspector (P4.3)', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await db.open()
    await db.retrievalTraces.clear()
    researchDb.searchLexical.mockResolvedValue([])
    researchDb.semanticSearch.mockResolvedValue([])
    researchDb.getAllResearchDocuments.mockResolvedValue([
      { id: 'doc-a', title: 'Harbour Notes' },
      { id: 'doc-b', title: 'Manifest Ledger' }
    ])
    embeddingService.getEmbedding.mockResolvedValue(new Float32Array([0.1, 0.2]))
  })

  it('captures a lightweight trace with scores, ranks, exclusions, budget and provenance', async () => {
    researchDb.searchLexical.mockResolvedValue([
      chunk('c1', 'doc-a', 'Harbour tariffs were paid in salt.', 0.8),
      chunk('c2', 'doc-b', 'A low lexical match.', 0.05)
    ])
    researchDb.semanticSearch.mockResolvedValue([
      chunk('c1', 'doc-a', 'Harbour tariffs were paid in salt.', 0.9),
      chunk('c3', 'doc-b', 'Manifest listed nine crates.', 0.7),
      chunk('c4', 'doc-b', 'Outside scope chunk.', 0.8)
    ])
    const { chunks, trace } = await multiHopRetrievalWithTrace({
      queries: ['harbour manifest'],
      projectId: 'p1',
      topK: 2,
      documentIds: ['doc-a', 'doc-b'],
      rerank: false
    })
    expect(chunks.length).toBeGreaterThan(0)
    expect(trace.query).toBe('harbour manifest')
    expect(trace.projectId).toBe('p1')
    expect(trace.persisted).toBe(false)
    expect(trace.config.retriever).toBe('multi-hop-hybrid')
    expect(trace.config.lexicalEnabled).toBe(true)
    expect(trace.config.semanticEnabled).toBe(true)
    expect(trace.config.embeddingModel).toBeTruthy()
    expect(trace.counts.lexicalCandidates).toBe(2)
    expect(trace.counts.semanticCandidates).toBe(3)
    expect(trace.budget.maxTokens).toBeGreaterThan(0)
    expect(trace.budget.usedTokens).toBeGreaterThanOrEqual(0)
    expect(trace.counts.selected).toBe(chunks.length)
    expect(trace.selectedChunkIds.length).toBe(chunks.length)
    expect(trace.durationMs).toBeGreaterThanOrEqual(0)

    const byId = new Map(trace.candidates.map((c) => [String(c.chunkId), c]))
    const c1 = byId.get('c1')
    expect(c1.selected).toBe(true)
    expect(c1.lexicalScore).toBeCloseTo(0.8)
    expect(c1.semanticScore).toBeCloseTo(0.9)
    expect(c1.rrfScore).toBeGreaterThan(0)
    expect(c1.rank).toBeGreaterThanOrEqual(1)
    expect(c1.provenance?.sourceKind).toBe('research_chunk')
    expect(c1.provenance?.documentId).toBe('doc-a')
    expect(c1.documentTitle).toBe('Harbour Notes')
    expect(JSON.stringify(trace)).not.toContain('Harbour tariffs were paid in salt.')
    expect(byId.get('c2').selected).toBe(false)
    expect(byId.get('c2').exclusionReason).toMatch(/lexical/i)
  })

  it('respects scope, marks out-of-scope exclusions, and records embedding failure', async () => {
    researchDb.searchLexical.mockResolvedValue([
      chunk('c1', 'doc-a', 'Harbour tariffs were paid in salt.', 0.8),
      chunk('c2', 'doc-b', 'Manifest listed nine crates.', 0.8)
    ])
    researchDb.semanticSearch.mockResolvedValue([chunk('c3', 'doc-b', 'Semantic candidate.', 0.9)])
    const { chunks, trace } = await multiHopRetrievalWithTrace({
      queries: ['harbour'],
      projectId: 'p1',
      topK: 5,
      documentIds: ['doc-b']
    })
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks.every((c) => c.documentId === 'doc-b')).toBe(true)
    const byId = new Map(trace.candidates.map((c) => [String(c.chunkId), c]))
    expect(byId.get('c1').selected).toBe(false)
    expect(byId.get('c1').exclusionReason).toMatch(/scope/i)
    expect(byId.get('c2').selected).toBe(true)

    embeddingService.getEmbedding.mockRejectedValue(new Error('embedding offline'))
    const failed = await multiHopRetrievalWithTrace({
      queries: ['harbour'],
      projectId: 'p1'
    })
    expect(failed.trace.config.semanticEnabled).toBe(false)
    expect(failed.trace.candidates.length).toBeGreaterThan(0)
    expect(failed.trace.candidates.every((c) => c.semanticScore == null)).toBe(true)
  })

  it('keeps default retrieval in-memory and persists only explicit inspect', async () => {
    researchDb.searchLexical.mockResolvedValue([
      chunk('c1', 'doc-a', 'Harbour tariffs were paid in salt.', 0.8)
    ])
    const inspector = createRetrievalInspector()
    const memoryTrace = await inspector.inspect('harbour', { projectId: 'p1' })
    expect(memoryTrace.persisted).toBe(false)
    expect(await listRetrievalTraces('p1')).toEqual([])

    const persisted = await inspector.inspect('harbour', {
      projectId: 'p1',
      persist: true,
      documentIds: ['doc-a']
    })
    expect(persisted.persisted).toBe(true)
    const rows = await listRetrievalTraces('p1')
    expect(rows).toHaveLength(1)
    expect(rows[0].query).toBe('harbour')
    expect(rows[0].trace.persisted).toBe(true)
    expect(rows[0].trace.selectedChunkIds).toEqual(['c1'])
    expect(JSON.stringify(rows)).not.toContain('Harbour tariffs were paid in salt.')
  })

  it('records rerank scores when rerank is enabled', async () => {
    researchDb.searchLexical.mockResolvedValue([
      chunk('c1', 'doc-a', 'Harbour tariffs were paid in salt.', 0.8)
    ])
    const reranking = await import('@/services/rerankingService')
    reranking.rerankChunks.mockResolvedValueOnce([
      { ...chunk('c1', 'doc-a', 'Harbour tariffs were paid in salt.', 0.8), _rerankScore: 0.77 }
    ])
    const { trace } = await multiHopRetrievalWithTrace({
      queries: ['harbour'],
      projectId: 'p1',
      rerank: true
    })
    expect(trace.config.rerankEnabled).toBe(true)
    expect(trace.candidates[0].rerankScore).toBeCloseTo(0.77)
    expect(trace.candidates[0].finalScore).toBeCloseTo(0.77)
  })
})
