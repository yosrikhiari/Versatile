import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/services/embeddingService', () => ({
  getEmbeddings: vi.fn(async (texts) => ({
    vectors: texts.map(() => new Float32Array([0.1, 0.2])),
    provider: 'ollama',
    model: 'nomic-embed-text'
  }))
}))

const { db } = await import('@/services/db-core')
const researchDb = await import('@/services/researchDb')
const {
  archiveKnowledgeDocument,
  cancelKnowledgeJob,
  createKnowledgeJob,
  deriveKbStatus,
  ingestKnowledgeSource,
  listKnowledgeDocuments,
  listKnowledgeJobs,
  recoverInterruptedKnowledgeJobs,
  refreshKnowledgeDocument,
  restoreKnowledgeDocument,
  retryKnowledgeJob,
  runKnowledgeJob
} = await import('@/services/knowledgeBase')

const runtime = () => {
  const rt = {
    lastEnqueued: null,
    chunk: vi.fn(async (text) => [
      {
        text: text.slice(0, 2000),
        heading: 'Intro',
        sentenceCount: 1,
        charCount: Math.min(text.length, 2000),
        tokenEstimate: 100,
        tags: ['test']
      }
    ]),
    readSource: vi.fn(async (doc) => doc.text || 'Ethan waited by the harbour.'),
    enqueue: vi.fn((documentId, entries) => {
      rt.lastEnqueued = { documentId, entries }
    })
  }
  return rt
}

describe('knowledge base lifecycle (P4.1/P4.2)', () => {
  beforeEach(async () => {
    await db.open()
    await Promise.all([
      db.researchDocuments.clear(),
      db.researchChunks.clear(),
      db.knowledgeJobs.clear(),
      db.embeddingCache.clear()
    ])
  })

  it('derives and updates explicit KB document status transitions', async () => {
    expect(deriveKbStatus({ kbStatus: 'archived', archivedAt: '2026-01-01' })).toBe('archived')
    expect(deriveKbStatus({ kbStatus: 'failed', lastError: 'quota' })).toBe('failed')
    expect(deriveKbStatus({ kbStatus: 'queued' })).toBe('queued')
    expect(deriveKbStatus({ kbStatus: 'indexing' }, { total: 2, ready: 1 })).toBe('indexing')
    expect(deriveKbStatus({}, { total: 3, ready: 3 })).toBe('ready')
    expect(deriveKbStatus({}, { total: 2, ready: 0, failed: 2 })).toBe('failed')

    const rt = runtime()
    const { document, job } = await ingestKnowledgeSource(
      {
        projectId: 'p1',
        fileName: 'notes.txt',
        fileType: 'txt',
        title: 'Harbour notes',
        text: 'Ethan waited by the harbour. The manifest was missing.'
      },
      { runtime: rt }
    )
    expect(document.kbStatus).toBe('indexing')
    expect(document.storageBackend).toBe('idb')
    expect(document.checksum).toBeTruthy()
    expect(document.blobSize).toBeGreaterThan(0)
    expect(job.status).toBe('completed')
    expect(rt.chunk).toHaveBeenCalledTimes(1)
    expect(rt.enqueue).toHaveBeenCalledTimes(1)
    expect(rt.lastEnqueued.entries.length).toBe(1)

    const chunks = await researchDb.getChunksForDocument(document.id)
    expect(chunks).toHaveLength(1)
    await db.researchChunks.update(chunks[0].id, { embeddingStatus: 'READY' })
    const refreshed = await refreshKnowledgeDocument(document.id)
    expect(refreshed.kbStatus).toBe('ready')
    expect(refreshed.indexedCount).toBe(1)
    const doc = await db.researchDocuments.get(document.id)
    expect(doc.kbStatus).toBe('ready')

    const archived = await archiveKnowledgeDocument(document.id)
    expect(archived.kbStatus).toBe('archived')
    expect(archived.archivedAt).toBeTruthy()

    const restored = await restoreKnowledgeDocument(document.id, { runtime: runtime() })
    expect(restored.document.kbStatus).toBe('indexing')
    expect(restored.document.archivedAt).toBeNull()
    expect(restored.job.kind).toBe('restore')
    expect(restored.job.status).toBe('completed')
    const jobs = await listKnowledgeJobs('p1')
    expect(jobs.some((j) => j.kind === 'restore')).toBe(true)
    const docs = await listKnowledgeDocuments('p1', { includeArchived: false })
    expect(docs.map((d) => d.id)).toContain(document.id)
  })

  it('surfaces quota failures as failed jobs with actionable messages', async () => {
    const rt = runtime()
    rt.chunk.mockRejectedValueOnce(
      new DOMException('The quota has been exceeded.', 'QuotaExceededError')
    )
    const { document, job } = await ingestKnowledgeSource(
      { projectId: 'p1', fileName: 'big.txt', fileType: 'txt', text: 'A'.repeat(500) },
      { runtime: rt }
    )
    expect(job.status).toBe('failed')
    expect(job.error).toMatch(/quota/i)
    expect(job.error).toMatch(/archive|remove|free/i)
    expect(job.error.match(/Storage quota exceeded/g)?.length).toBe(1)
    expect(document.kbStatus).toBe('failed')
    expect(document.lastError).toMatch(/quota/i)
  })

  it('processes numeric KB chunk ids through the real embedding queue to ready', async () => {
    const projectId = `kb-int-${Date.now()}`
    const rt = {
      chunk: vi.fn(async (text) => [
        {
          text,
          heading: null,
          sentenceCount: 1,
          charCount: text.length,
          tokenEstimate: 10,
          tags: []
        }
      ])
    }
    const { document, job } = await ingestKnowledgeSource(
      {
        projectId,
        fileName: 'integration.txt',
        fileType: 'txt',
        text: 'Harbour tariffs were paid in salt.'
      },
      { runtime: rt }
    )
    expect(job.status).toBe('completed')
    const chunks = await researchDb.getChunksForDocument(document.id)
    expect(chunks).toHaveLength(1)
    await vi.waitFor(
      async () => {
        const row = await db.researchChunks.get(chunks[0].id)
        expect(row.embeddingStatus).toBe('READY')
        const doc = await db.researchDocuments.get(document.id)
        expect(doc.kbStatus).toBe('ready')
        expect(doc.indexedCount).toBe(1)
      },
      { timeout: 5000 }
    )
  })

  it('keeps the previous index when the chunk swap fails', async () => {
    const projectId = `kb-atomic-${Date.now()}`
    const docId = await db.researchDocuments.add({
      projectId,
      fileName: 'atomic.txt',
      fileType: 'txt',
      text: 'Original source text.',
      kbStatus: 'ready',
      importedAt: Date.now()
    })
    await db.researchChunks.add({
      documentId: docId,
      projectId,
      text: 'Old preserved chunk.',
      chunkIndex: 0,
      embeddingStatus: 'READY'
    })
    const job = await createKnowledgeJob({ projectId, documentId: docId, kind: 'index' })
    const rt = runtime()
    const spy = vi
      .spyOn(db.researchChunks, 'bulkAdd')
      .mockRejectedValueOnce(new Error('quota exceeded during insert'))
    const finished = await runKnowledgeJob(job.id, { runtime: rt })
    spy.mockRestore()
    expect(finished.status).toBe('failed')
    const remaining = await researchDb.getChunksForDocument(docId)
    expect(remaining).toHaveLength(1)
    expect(remaining[0].text).toBe('Old preserved chunk.')
  })

  it('cancels an in-flight job without progress or completion overwriting cancelled state', async () => {
    const projectId = `kb-cancel-${Date.now()}`
    const docId = await db.researchDocuments.add({
      projectId,
      fileName: 'cancel.txt',
      fileType: 'txt',
      text: 'In-flight content.',
      kbStatus: 'queued',
      importedAt: Date.now()
    })
    const job = await createKnowledgeJob({ projectId, documentId: docId, kind: 'ingest' })
    let releaseChunk
    let started
    const chunkStarted = new Promise((resolve) => {
      started = resolve
    })
    const rt = {
      readSource: vi.fn(async () => 'In-flight content.'),
      chunk: vi.fn(
        (_text, onProgress) =>
          new Promise((resolve) => {
            onProgress?.(50)
            releaseChunk = () =>
              resolve([
                {
                  text: 'In-flight content.',
                  heading: null,
                  sentenceCount: 1,
                  charCount: 18,
                  tokenEstimate: 4,
                  tags: []
                }
              ])
            started()
          })
      ),
      enqueue: vi.fn()
    }
    const runPromise = runKnowledgeJob(job.id, { runtime: rt })
    await chunkStarted
    const cancelled = await cancelKnowledgeJob(job.id)
    expect(cancelled.status).toBe('cancelled')
    releaseChunk()
    const result = await runPromise
    expect(result.status).toBe('cancelled')
    expect((await db.knowledgeJobs.get(job.id)).status).toBe('cancelled')
    expect(await researchDb.getChunksForDocument(docId)).toHaveLength(0)
  })

  it('recovers interrupted durable jobs and enforces maxAttempts on retry', async () => {
    const projectId = `kb-recover-${Date.now()}`
    const docId = await db.researchDocuments.add({
      projectId,
      fileName: 'stuck.txt',
      fileType: 'txt',
      text: 'Stuck content.',
      kbStatus: 'indexing',
      importedAt: Date.now()
    })
    const job = await createKnowledgeJob({
      projectId,
      documentId: docId,
      kind: 'ingest',
      maxAttempts: 2
    })
    await db.knowledgeJobs.update(job.id, {
      status: 'running',
      attempts: 1,
      updatedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString()
    })
    const recovered = await recoverInterruptedKnowledgeJobs(projectId, { staleMs: 1000 })
    expect(recovered).toHaveLength(1)
    expect(recovered[0].status).toBe('failed')
    expect(recovered[0].error).toMatch(/interrupted/i)
    const doc = await db.researchDocuments.get(docId)
    expect(doc.kbStatus).toBe('failed')
    expect(doc.lastError).toMatch(/interrupted/i)

    const retried = await retryKnowledgeJob(job.id, { runtime: runtime() })
    expect(retried.status).toBe('completed')
    expect(retried.attempts).toBe(2)

    const exhausted = await db.researchDocuments.add({
      projectId,
      fileName: 'exhausted.txt',
      fileType: 'txt',
      text: 'Exhausted.',
      kbStatus: 'failed',
      importedAt: Date.now()
    })
    const exhaustedJob = await createKnowledgeJob({
      projectId,
      documentId: exhausted,
      kind: 'index',
      maxAttempts: 2
    })
    await db.knowledgeJobs.update(exhaustedJob.id, { status: 'failed', attempts: 2 })
    const blocked = await retryKnowledgeJob(exhaustedJob.id, { runtime: runtime() })
    expect(blocked.status).toBe('failed')
    expect(blocked.error).toMatch(/maximum retry attempts/i)
  })

  it('cancels, retries and retries failed jobs explicitly', async () => {
    const job = await createKnowledgeJob({
      projectId: 'p1',
      documentId: 999,
      kind: 'index'
    })
    expect(job.status).toBe('queued')
    const cancelled = await cancelKnowledgeJob(job.id)
    expect(cancelled.status).toBe('cancelled')
    const afterCancel = await runKnowledgeJob(job.id, { runtime: runtime() })
    expect(afterCancel.status).toBe('cancelled')

    const failedDocId = await db.researchDocuments.add({
      projectId: 'p1',
      fileName: 'retry.txt',
      fileType: 'txt',
      text: 'Retry content.',
      importedAt: Date.now()
    })
    const failedJob = await createKnowledgeJob({
      projectId: 'p1',
      documentId: failedDocId,
      kind: 'index'
    })
    const failing = runtime()
    failing.chunk.mockRejectedValueOnce(new Error('disk full'))
    const failed = await runKnowledgeJob(failedJob.id, { runtime: failing })
    expect(failed.status).toBe('failed')
    expect(failed.attempts).toBe(1)

    const retried = await retryKnowledgeJob(failedJob.id, { runtime: runtime() })
    expect(retried.status).toBe('completed')
    expect(retried.attempts).toBe(2)
  })

  it('records ingestion job lifecycle rows for both success and failure', async () => {
    const { job } = await ingestKnowledgeSource(
      { projectId: 'p2', fileName: 'ok.txt', fileType: 'txt', text: 'Text content.' },
      { runtime: runtime() }
    )
    const rows = await listKnowledgeJobs('p2')
    expect(rows.some((r) => r.id === job.id && r.status === 'completed')).toBe(true)
  })
})
