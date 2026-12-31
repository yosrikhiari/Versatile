import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockExtractFileText } = vi.hoisted(() => ({
  mockExtractFileText: vi.fn()
}))

vi.mock('@/services/pdfExtractorService', () => ({
  extractFileText: mockExtractFileText
}))
vi.mock('@/services/embeddingService', () => ({
  getEmbeddings: vi.fn(async (inputs) => ({
    vectors: inputs.map(() => [1, 0, 0])
  }))
}))
vi.mock('@/composables/useEmbeddingIndexer', () => ({
  useEmbeddingIndexer: () => ({ enqueueChunks: vi.fn(), clearDocumentProgress: vi.fn() })
}))

import { db } from '@/services/db-core'
import { parsePdfLayout } from '@/services/pdfLayout'
import {
  getChunksForDocument,
  getResearchDocumentLayout,
  saveResearchDocumentLayout
} from '@/services/researchDb'
import { useResearchDocuments } from '@/composables/useResearchDocuments'

function item(str, x, y, height = 10) {
  return {
    str,
    dir: 'ltr',
    width: 200,
    height,
    transform: [height, 0, 0, height, x, y],
    fontName: 'Helvetica',
    hasEOL: false
  }
}

function academicLayout() {
  return parsePdfLayout(
    [
      {
        page: 1,
        width: 600,
        height: 800,
        items: [
          item('1 Introduction', 50, 700, 16),
          item('First body sentence about the method.', 50, 680),
          item('Second body sentence about the results.', 50, 666)
        ]
      },
      {
        page: 2,
        width: 600,
        height: 800,
        items: [item('2 Methods', 50, 700, 16), item('Methods body sentence on page two.', 50, 680)]
      }
    ],
    { preset: 'academic' }
  )
}

function lowConfidenceLayout() {
  return parsePdfLayout(
    [
      {
        page: 1,
        width: 600,
        height: 800,
        items: [item('Same place one.', 50, 700), item('Same place two.', 50, 700)]
      }
    ],
    { preset: 'auto' }
  )
}

function pdfFile(name = 'paper.pdf') {
  return { name, size: 1024 }
}

function research(projectId = 'p1') {
  return useResearchDocuments({ value: projectId })
}

beforeEach(async () => {
  vi.clearAllMocks()
  await Promise.all([
    db.researchDocuments.clear(),
    db.researchChunks.clear(),
    db.researchDocumentLayouts.clear()
  ])
})

describe('research import layout wiring', () => {
  it('passes the parser preset to extraction and persists layout provenance on chunks', async () => {
    const layout = academicLayout()
    mockExtractFileText.mockResolvedValue({
      text: layout.text,
      isScanned: false,
      fileName: 'paper.pdf',
      layout
    })

    const { importFiles, layoutWarnings } = research('p1')
    await importFiles([pdfFile()], { preset: 'academic' })

    expect(mockExtractFileText).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'paper.pdf' }),
      expect.any(Function),
      { preset: 'academic' }
    )

    const docs = await db.researchDocuments.where({ projectId: 'p1' }).toArray()
    expect(docs).toHaveLength(1)
    const doc = docs[0]

    const stored = await getResearchDocumentLayout(doc.id)
    expect(stored).toBeTruthy()
    expect(stored.preset).toBe('academic')
    expect(stored.usedLayout).toBe(true)

    const chunks = await getChunksForDocument(doc.id)
    expect(chunks.length).toBeGreaterThanOrEqual(2)
    const intro = chunks.find((c) => c.text.includes('First body sentence'))
    const methods = chunks.find((c) => c.text.includes('Methods body sentence'))
    expect(intro).toBeTruthy()
    expect(intro.pageStart).toBe(1)
    expect(intro.pageEnd).toBe(1)
    expect(intro.section).toBe('1 Introduction')
    expect(methods).toBeTruthy()
    expect(methods.pageStart).toBe(2)
    expect(methods.pageEnd).toBe(2)
    expect(methods.section).toBe('2 Methods')
    expect(layoutWarnings.value).toEqual([])
    expect(doc.chunkCount).toBe(chunks.length)
  })

  it('warns and skips layout storage when geometry is low confidence', async () => {
    const layout = lowConfidenceLayout()
    expect(layout.lowConfidence).toBe(true)
    mockExtractFileText.mockResolvedValue({
      text: layout.text,
      isScanned: false,
      fileName: 'scan.pdf',
      layout
    })

    const { importFiles, layoutWarnings } = research('p1')
    await importFiles([pdfFile('scan.pdf')])

    expect(mockExtractFileText.mock.calls[0][2]).toEqual({ preset: 'auto' })

    const doc = (await db.researchDocuments.where({ projectId: 'p1' }).toArray())[0]
    const chunks = await getChunksForDocument(doc.id)
    expect(chunks.length).toBeGreaterThan(0)
    for (const chunk of chunks) {
      expect(chunk.pageStart).toBeUndefined()
      expect(chunk.section).toBeUndefined()
    }
    expect(await getResearchDocumentLayout(doc.id)).toBeUndefined()
    expect(layoutWarnings.value.join(' ')).toMatch(/position|geometry|layout/i)
  })

  it('warns for the plain preset and does not leave a layout for re-indexing', async () => {
    const layout = parsePdfLayout(
      [
        {
          page: 1,
          width: 600,
          height: 800,
          items: [item('Heading text here', 50, 700, 16), item('Plain body sentence.', 50, 680)]
        }
      ],
      { preset: 'plain' }
    )
    mockExtractFileText.mockResolvedValue({
      text: layout.text,
      isScanned: false,
      fileName: 'plain.pdf',
      layout
    })

    const { importFiles, layoutWarnings } = research('p1')
    await importFiles([pdfFile('plain.pdf')], { preset: 'plain' })

    const doc = (await db.researchDocuments.where({ projectId: 'p1' }).toArray())[0]
    expect(await getResearchDocumentLayout(doc.id)).toBeUndefined()
    expect(layoutWarnings.value.join(' ')).toMatch(/plain|layout/i)
  })

  it('re-indexes from the stored layout without re-extracting and keeps provenance through embedding reuse', async () => {
    const layout = academicLayout()
    mockExtractFileText.mockResolvedValue({
      text: layout.text,
      isScanned: false,
      fileName: 'paper.pdf',
      layout
    })
    const { importFiles, reindexDocument } = research('p1')
    await importFiles([pdfFile()], { preset: 'academic' })
    const doc = (await db.researchDocuments.where({ projectId: 'p1' }).toArray())[0]
    const before = await getChunksForDocument(doc.id)
    const readyText = before[0].text
    await db.researchChunks.update(before[0].id, {
      embedding: [0.1, 0.2],
      embeddingStatus: 'READY',
      embeddingProvider: 'ollama',
      embeddingModel: 'nomic-embed-text',
      embeddingVersion: '1',
      embeddedAt: 1
    })

    await reindexDocument(doc.id)

    expect(mockExtractFileText).toHaveBeenCalledTimes(1)
    const after = await getChunksForDocument(doc.id)
    expect(after.length).toBe(before.length)
    for (const chunk of after) {
      expect(chunk.pageStart).toBeGreaterThanOrEqual(1)
      expect(chunk.section).toBeTruthy()
    }
    const reused = after.find((c) => c.text === readyText)
    expect(reused.embeddingStatus).toBe('READY')
    expect(reused.embedding).toEqual([0.1, 0.2])
    expect(reused.pageStart).toBeGreaterThanOrEqual(1)
    const pending = after.filter((c) => c.embeddingStatus === 'PENDING')
    expect(pending.length).toBeGreaterThan(0)
    for (const chunk of pending) {
      expect(chunk.pageStart).toBeGreaterThanOrEqual(1)
      expect(chunk.section).toBeTruthy()
    }
    expect(await getResearchDocumentLayout(doc.id)).toBeTruthy()
  })

  it('drops a stale stored layout during re-index and falls back to plain chunks with a warning', async () => {
    const oldLayout = academicLayout()
    const text = 'A plain document about the harbor and its boats.'
    const documentId = await db.researchDocuments.add({
      projectId: 'p1',
      fileName: 'changed.pdf',
      fileType: 'pdf',
      text,
      tags: [],
      importedAt: Date.now()
    })
    await saveResearchDocumentLayout({
      documentId,
      projectId: 'p1',
      text: oldLayout.text,
      layout: oldLayout
    })
    // Force a hash mismatch: this row was stored for different text.
    await db.researchDocumentLayouts.put({
      ...(await db.researchDocumentLayouts.get(documentId)),
      textHash: 'not-the-current-hash'
    })

    const { reindexDocument, layoutWarnings } = research('p1')
    await reindexDocument(documentId)

    expect(await getResearchDocumentLayout(documentId)).toBeUndefined()
    const chunks = await getChunksForDocument(documentId)
    expect(chunks.length).toBeGreaterThan(0)
    for (const chunk of chunks) {
      expect(chunk.pageStart).toBeUndefined()
      expect(chunk.section).toBeUndefined()
    }
    expect(layoutWarnings.value.join(' ')).toMatch(/layout|match|plain/i)
  })
})
