import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/services/embeddingService', () => ({
  getEmbeddings: vi.fn(async (inputs) => ({
    vectors: inputs.map(() => [1, 0, 0])
  }))
}))

const { db } = await import('@/services/db-core')
const {
  archiveKnowledgeDocument,
  createKnowledgeJob,
  ingestKnowledgeSource,
  restoreKnowledgeDocument,
  runKnowledgeJob
} = await import('@/services/knowledgeBase')
const { getChunksForDocument, getResearchDocumentLayout, saveResearchDocumentLayout } =
  await import('@/services/researchDb')
const { parsePdfLayout } = await import('@/services/pdfLayout')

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

const LAYOUT_META = {
  preset: 'academic',
  resolvedPreset: 'academic',
  parserVersion: 1,
  usedLayout: true,
  lowConfidence: false,
  warnings: ['Heuristic layout may be incomplete.']
}

function chunkRuntime() {
  const calls = []
  const chunk = vi.fn(async (text, _onProgress, options) => {
    calls.push(options)
    const out = [
      {
        text: 'First body sentence about the method.',
        heading: '1 Introduction',
        sentenceCount: 1,
        charCount: 38,
        tokenEstimate: 10,
        tags: [],
        pageStart: 1,
        pageEnd: 1,
        section: '1 Introduction'
      },
      {
        text: 'Methods body sentence on page two.',
        heading: '2 Methods',
        sentenceCount: 1,
        charCount: 34,
        tokenEstimate: 9,
        tags: [],
        pageStart: 2,
        pageEnd: 2,
        section: '2 Methods'
      }
    ]
    if (options?.layout) out.layout = LAYOUT_META
    return out
  })
  return {
    calls,
    chunk,
    readSource: vi.fn(async (doc) => doc.text || ''),
    enqueue: vi.fn()
  }
}

beforeEach(async () => {
  await db.open()
  await Promise.all([
    db.researchDocuments.clear(),
    db.researchChunks.clear(),
    db.researchDocumentLayouts.clear(),
    db.knowledgeJobs.clear()
  ])
})

describe('knowledge base layout wiring', () => {
  it('ingests a PDF layout with the real chunker and stores page/section provenance', async () => {
    const layout = academicLayout()
    const { document, job } = await ingestKnowledgeSource(
      {
        projectId: 'kb-layout',
        fileName: 'paper.pdf',
        fileType: 'pdf',
        text: layout.text,
        layout
      },
      { runtime: { enqueue: vi.fn() } }
    )

    expect(job.status).toBe('completed')
    const stored = await getResearchDocumentLayout(document.id)
    expect(stored).toBeTruthy()
    expect(stored.preset).toBe('academic')
    expect(stored.usedLayout).toBe(true)
    const chunks = await getChunksForDocument(document.id)
    const intro = chunks.find((c) => c.text.includes('First body sentence'))
    const methods = chunks.find((c) => c.text.includes('Methods body sentence'))
    expect(intro).toBeTruthy()
    expect(intro.pageStart).toBe(1)
    expect(intro.section).toBe('1 Introduction')
    expect(methods).toBeTruthy()
    expect(methods.pageStart).toBe(2)
    expect(methods.section).toBe('2 Methods')
  })

  it('passes the stored layout to the runtime and persists provenance plus warnings on the job', async () => {
    const layout = academicLayout()
    const docId = await db.researchDocuments.add({
      projectId: 'p1',
      fileName: 'paper.pdf',
      fileType: 'pdf',
      text: layout.text,
      kbStatus: 'queued',
      importedAt: Date.now()
    })
    await saveResearchDocumentLayout({
      documentId: docId,
      projectId: 'p1',
      text: layout.text,
      layout
    })
    const job = await createKnowledgeJob({ projectId: 'p1', documentId: docId, kind: 'reindex' })
    const rt = chunkRuntime()
    const finished = await runKnowledgeJob(job.id, { runtime: rt })

    expect(finished.status).toBe('completed')
    expect(rt.calls).toHaveLength(1)
    expect(rt.calls[0].layout.text).toBe(layout.text)
    expect(rt.calls[0].layout.preset).toBe('academic')
    const chunks = await getChunksForDocument(docId)
    expect(chunks).toHaveLength(2)
    expect(chunks[0].pageStart).toBe(1)
    expect(chunks[0].pageEnd).toBe(1)
    expect(chunks[0].section).toBe('1 Introduction')
    expect(chunks[1].pageStart).toBe(2)
    expect(chunks[1].section).toBe('2 Methods')
    expect(finished.meta.layoutWarnings).toEqual(['Heuristic layout may be incomplete.'])
  })

  it('restores an archived document using its stored layout', async () => {
    const layout = academicLayout()
    const docId = await db.researchDocuments.add({
      projectId: 'p1',
      fileName: 'paper.pdf',
      fileType: 'pdf',
      text: layout.text,
      kbStatus: 'ready',
      importedAt: Date.now()
    })
    await saveResearchDocumentLayout({
      documentId: docId,
      projectId: 'p1',
      text: layout.text,
      layout
    })
    await archiveKnowledgeDocument(docId)
    const rt = chunkRuntime()
    const { document, job } = await restoreKnowledgeDocument(docId, { runtime: rt })

    expect(job.kind).toBe('restore')
    expect(job.status).toBe('completed')
    expect(rt.calls[0].layout.text).toBe(layout.text)
    const chunks = await getChunksForDocument(docId)
    expect(chunks[1].pageStart).toBe(2)
    expect(document.kbStatus).toBe('indexing')
  })

  it('drops a stale layout during indexing and falls back to plain chunking', async () => {
    const oldLayout = academicLayout()
    const text = 'Current source text about a different harbor.'
    const docId = await db.researchDocuments.add({
      projectId: 'p1',
      fileName: 'changed.pdf',
      fileType: 'pdf',
      text,
      kbStatus: 'queued',
      importedAt: Date.now()
    })
    await saveResearchDocumentLayout({
      documentId: docId,
      projectId: 'p1',
      text: oldLayout.text,
      layout: oldLayout
    })
    await db.researchDocumentLayouts.put({
      ...(await db.researchDocumentLayouts.get(docId)),
      textHash: 'not-the-current-hash'
    })
    const job = await createKnowledgeJob({ projectId: 'p1', documentId: docId, kind: 'index' })
    const rt = chunkRuntime()
    rt.readSource = vi.fn(async () => text)
    const finished = await runKnowledgeJob(job.id, { runtime: rt })

    expect(finished.status).toBe('completed')
    expect(rt.calls[0]?.layout).toBeUndefined()
    expect(await getResearchDocumentLayout(docId)).toBeUndefined()
    const chunks = await getChunksForDocument(docId)
    expect(chunks[0].pageStart).toBe(1)
    // Provenance comes from the runtime's own output; the stale layout row is gone.
    expect(finished.meta.layoutWarnings).toBeUndefined()
  })

  it('does not persist a layout whose text does not match the ingested source', async () => {
    const layout = academicLayout()
    const { document, job } = await ingestKnowledgeSource(
      {
        projectId: 'p1',
        fileName: 'mismatch.pdf',
        fileType: 'pdf',
        text: 'Unrelated source text that does not match the extracted layout.',
        layout
      },
      { runtime: { enqueue: vi.fn() } }
    )

    expect(job.status).toBe('completed')
    expect(await getResearchDocumentLayout(document.id)).toBeUndefined()
    expect(job.meta.layoutWarnings.join(' ')).toMatch(/match|layout|source text/i)
  })
})
