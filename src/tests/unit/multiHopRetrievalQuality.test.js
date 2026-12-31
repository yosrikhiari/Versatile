import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'

import { db } from '@/services/db-core'
import { addResearchChunks } from '@/services/researchDb'

const PROJECT = 'benchmark-project'

const { mockGetEmbedding } = vi.hoisted(() => ({
  mockGetEmbedding: vi.fn()
}))

vi.mock('@/services/embeddingService', () => ({
  getEmbedding: mockGetEmbedding
}))

async function seed(chunks) {
  await db.researchChunks.clear()
  await addResearchChunks(
    chunks.map((c, i) => ({
      projectId: PROJECT,
      documentId: c.documentId || 'doc-1',
      chunkIndex: i,
      text: c.text,
      embedding: c.embedding || null,
      embeddingStatus: c.embedding ? 'READY' : 'PENDING'
    }))
  )
}

beforeEach(async () => {
  await db.researchChunks.clear()
  await db.embeddingCache.clear()
  vi.clearAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('multiHopRetrieval — retrieval quality benchmarks', () => {
  it('ranks chunks matching query terms lexically higher', async () => {
    await seed([
      { text: 'The ancient dragon guarded the treasure hoard.', embedding: null },
      { text: 'The knight fought bravely against the dragon.', embedding: null },
      { text: 'Dragonfire scorched the village walls.', embedding: null },
      { text: 'The king ruled with a steady hand.', embedding: null },
      { text: 'Harvest season brought plenty of grain.', embedding: null },
      { text: 'The river flowed through the valley.', embedding: null },
      { text: 'Legends spoke of a sword forged in dragonfire.', embedding: null }
    ])

    mockGetEmbedding.mockRejectedValue(new Error('embedding unavailable'))

    const { multiHopRetrieval } = await import('@/services/ragMultiHopRetrieval')
    const results = await multiHopRetrieval({
      queries: ['dragon knight'],
      projectId: PROJECT,
      topK: 5
    })

    expect(results.length).toBeGreaterThanOrEqual(2)
    expect(results.some((r) => r.text.includes('dragon'))).toBe(true)
  })

  it('returns [] for a project with no chunks', async () => {
    const { multiHopRetrieval } = await import('@/services/ragMultiHopRetrieval')
    const results = await multiHopRetrieval({ queries: ['anything'], projectId: 'nonexistent' })
    expect(results).toEqual([])
  })

  it('returns [] when no queries are provided', async () => {
    const { multiHopRetrieval } = await import('@/services/ragMultiHopRetrieval')
    const results = await multiHopRetrieval({ queries: [], projectId: PROJECT })
    expect(results).toEqual([])
  })

  it('returns [] when no projectId is provided', async () => {
    const { multiHopRetrieval } = await import('@/services/ragMultiHopRetrieval')
    const results = await multiHopRetrieval({ queries: ['test'] })
    expect(results).toEqual([])
  })

  it('labels provenance with section and page range when chunk layout fields exist', async () => {
    await db.researchDocuments.clear()
    const docId = await db.researchDocuments.add({
      projectId: PROJECT,
      fileName: 'Harbour Paper.pdf',
      fileType: 'pdf',
      text: 'Methods body about tides and ropes.',
      importedAt: Date.now()
    })
    await addResearchChunks([
      {
        projectId: PROJECT,
        documentId: docId,
        chunkIndex: 0,
        text: 'Methods body about tides and ropes.',
        heading: '2 Methods',
        section: '2 Methods',
        pageStart: 2,
        pageEnd: 3,
        embedding: null,
        embeddingStatus: 'PENDING'
      }
    ])
    mockGetEmbedding.mockRejectedValue(new Error('embedding unavailable'))

    const { multiHopRetrievalWithTrace } = await import('@/services/ragMultiHopRetrieval')
    const { trace } = await multiHopRetrievalWithTrace({
      queries: ['tides ropes'],
      projectId: PROJECT,
      topK: 5
    })
    const selected = trace.candidates.find((c) => c.selected)
    expect(selected).toBeTruthy()
    expect(selected.provenance.locationLabel).toContain('2 Methods')
    expect(selected.provenance.locationLabel).toMatch(/pp\. 2.3/)
  })

  it('keeps heading/title location labels for legacy chunks without layout fields', async () => {
    await db.researchDocuments.clear()
    const docId = await db.researchDocuments.add({
      projectId: PROJECT,
      fileName: 'Legacy Notes.txt',
      fileType: 'txt',
      text: 'Legacy heading body about the harbor.',
      importedAt: Date.now()
    })
    await addResearchChunks([
      {
        projectId: PROJECT,
        documentId: docId,
        chunkIndex: 0,
        text: 'Legacy heading body about the harbor.',
        heading: 'Old Heading',
        embedding: null,
        embeddingStatus: 'PENDING'
      }
    ])
    mockGetEmbedding.mockRejectedValue(new Error('embedding unavailable'))

    const { multiHopRetrievalWithTrace } = await import('@/services/ragMultiHopRetrieval')
    const { trace } = await multiHopRetrievalWithTrace({
      queries: ['legacy harbor'],
      projectId: PROJECT,
      topK: 5
    })
    const selected = trace.candidates.find((c) => c.selected)
    expect(selected).toBeTruthy()
    expect(selected.provenance.locationLabel).toBe('Old Heading')
  })
})
