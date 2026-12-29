import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db } from '@/services/db-core'
import { createProject } from '@/services/db-projects'
import { createProjectStatusProvider, projectStatusProvider } from '@/services/projectStatus'

async function seedProjectRows(projectId) {
  const now = new Date().toISOString()
  const sectionId = await db.sections.add({
    projectId,
    title: 'Chapter 1',
    order: 0,
    status: 'draft',
    content: '',
    wordCount: 0,
    createdAt: now,
    updatedAt: now
  })
  await db.subsections.add({
    projectId,
    sectionId,
    title: 'Scene 1',
    order: 0,
    content: '<p>One two three four five.</p>',
    wordCount: 5,
    contentStatus: 'generated',
    createdAt: now,
    updatedAt: now
  })
}

function itemById(snapshot, id) {
  return snapshot.items.find((item) => item.id === id)
}

describe('ProjectStatusProvider (P5.1/P5.3)', () => {
  beforeEach(async () => {
    await db.open()
    await Promise.all([
      db.sections.clear(),
      db.subsections.clear(),
      db.genRuns.clear(),
      db.analysisQueue.clear(),
      db.analysisRuns.clear(),
      db.analysisFindings.clear(),
      db.promoteDrafts.clear(),
      db.researchDocuments.clear(),
      db.researchChunks.clear(),
      db.knowledgeJobs.clear(),
      db.generationCallLedger.clear()
    ])
  })

  it('returns derive-only snapshot items with source refs and deep links for an empty project', async () => {
    const projectId = await createProject('Status empty', 'Literary', '')
    const snapshot = await projectStatusProvider.getStatus(projectId)
    expect(snapshot.projectId).toBe(projectId)
    expect(snapshot.generatedAt).toBeTruthy()
    expect(snapshot.items.map((i) => i.id)).toEqual([
      'manuscript',
      'generation-run',
      'analysis-queue',
      'kb-indexing',
      'review-items',
      'budget-pauses'
    ])
    expect(itemById(snapshot, 'manuscript').status).toBe('warn')
    expect(itemById(snapshot, 'manuscript').detail).toContain('No scenes yet')
    expect(itemById(snapshot, 'manuscript').to).toBe(`/editor/${projectId}?panel=sections`)
    expect(itemById(snapshot, 'manuscript').sourceRef?.sourceKind).toBe('book')
    expect(itemById(snapshot, 'generation-run').to).toBe(
      `/editor/${projectId}?panel=story-generator`
    )
    expect(itemById(snapshot, 'kb-indexing').to).toBe(`/editor/${projectId}?panel=knowledge`)
    expect(itemById(snapshot, 'review-items').to).toBe(`/editor/${projectId}?panel=evidence`)
    expect(itemById(snapshot, 'budget-pauses').to).toBe(`/editor/${projectId}?panel=cost-dashboard`)
    expect(itemById(snapshot, 'analysis-queue').status).not.toBe('error')
  })

  it('aggregates manuscript, failed/stuck runs, queue, KB failures, review items and budget pauses', async () => {
    const projectId = await createProject('Status full', 'Literary', '')
    await seedProjectRows(projectId)
    const stale = Date.now() - 2 * 60 * 60 * 1000
    await db.genRuns.add({
      projectId,
      updatedAt: stale,
      runId: 'run-paused',
      checkpointId: 'ckpt-1',
      pauseReason: 'budget_limit',
      pauseDetail: 'Daily budget reached',
      state: {
        version: 2,
        phase: 'paused',
        runId: 'run-paused',
        checkpointId: 'ckpt-1',
        pauseReason: 'budget_limit',
        pauseDetail: 'Daily budget reached',
        currentStage: 'prose',
        stages: {
          bible: { status: 'done' },
          prose: { status: 'running', written: 1, total: 3 }
        }
      }
    })
    await db.analysisQueue.bulkAdd([
      {
        projectId,
        taskType: 'bookScene',
        payload: {},
        status: 'pending',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      },
      {
        projectId,
        taskType: 'bookScene',
        payload: {},
        status: 'failed',
        error: 'boom',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }
    ])
    await db.analysisRuns.add({
      projectId,
      runId: 'book-run',
      kind: 'book_analysis',
      status: 'failed',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      error: 'provider down',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    })
    await db.analysisFindings.add({
      projectId,
      runId: 'book-run',
      kind: 'book_analysis_unresolved_alias',
      summary: 'Ambiguous name',
      evidenceStatus: 'unresolved',
      provenance: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    })
    await db.analysisFindings.add({
      projectId,
      runId: 'book-run',
      kind: 'book_analysis_key_fact',
      summary: 'Inferred fact',
      evidenceStatus: 'inferred',
      provenance: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    })
    await db.promoteDrafts.add({
      draftId: 'promote-conflict',
      projectId,
      sourceKind: 'analysis',
      sourceId: 1,
      targetKind: 'bible_candidate',
      status: 'conflict',
      applyKey: 'k1',
      payload: {},
      provenance: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    })
    const docId = await db.researchDocuments.add({
      projectId,
      fileName: 'Notes.txt',
      fileType: 'txt',
      kbStatus: 'failed',
      lastError: 'chunk failed',
      importedAt: Date.now()
    })
    await db.researchChunks.add({
      documentId: docId,
      projectId,
      chunkIndex: 0,
      text: 'Harbour notes',
      embeddingStatus: 'FAILED'
    })
    await db.knowledgeJobs.add({
      projectId,
      documentId: docId,
      kind: 'ingest',
      status: 'failed',
      error: 'chunk failed',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    })
    await db.generationCallLedger.add({
      projectId,
      runId: 'run-paused',
      checkpointId: 'ckpt-1',
      step: 'run-pause',
      status: 'paused',
      pauseReason: 'budget_limit',
      tokensState: 'not_applicable',
      costState: 'not_applicable',
      cacheState: 'not_applicable',
      timestamp: Date.now()
    })

    const snapshot = await createProjectStatusProvider().getStatus(projectId)
    expect(itemById(snapshot, 'manuscript').status).toBe('ok')
    expect(itemById(snapshot, 'manuscript').detail).toContain('1 scene')
    expect(itemById(snapshot, 'manuscript').detail).toContain('5 words')

    const run = itemById(snapshot, 'generation-run')
    expect(run.status).toBe('warn')
    expect(run.detail).toMatch(/budget_limit|budget limit/i)
    expect(run.detail).toMatch(/stale/i)

    const analysis = itemById(snapshot, 'analysis-queue')
    expect(analysis.status).toBe('error')
    expect(analysis.detail).toMatch(/1 failed/i)
    expect(analysis.detail).toMatch(/provider down/i)

    const kb = itemById(snapshot, 'kb-indexing')
    expect(kb.status).toBe('warn')
    expect(kb.detail).toMatch(/failed/i)

    const review = itemById(snapshot, 'review-items')
    expect(review.status).toBe('warn')
    expect(review.detail).toMatch(/unresolved/i)
    expect(review.detail).toMatch(/inferred/i)
    expect(review.detail).toMatch(/conflict/i)

    const budget = itemById(snapshot, 'budget-pauses')
    expect(budget.status).toBe('warn')
    expect(budget.detail).toMatch(/budget limit/i)
    expect(snapshot.items.every((i) => i.sourceRef?.sourceKind === 'book')).toBe(true)
  })

  it('isolates per-card failures as unknown instead of failing the whole hub', async () => {
    const projectId = await createProject('Status partial', 'Literary', '')
    await seedProjectRows(projectId)
    const provider = createProjectStatusProvider({
      loaders: {
        loadSections: async () => {
          throw new Error('sections unavailable')
        },
        loadFindings: async () => {
          throw new Error('findings unavailable')
        }
      }
    })
    const snapshot = await provider.getStatus(projectId)
    expect(snapshot.items).toHaveLength(6)
    const manuscript = itemById(snapshot, 'manuscript')
    expect(manuscript.status).toBe('unknown')
    expect(manuscript.detail).toContain('sections unavailable')
    const review = itemById(snapshot, 'review-items')
    expect(review.status).toBe('unknown')
    expect(review.detail).toContain('findings unavailable')
    // Unaffected cards still resolve.
    expect(itemById(snapshot, 'generation-run').status).toBe('unknown')
    expect(itemById(snapshot, 'kb-indexing').status).toBe('ok')
  })

  it('excludes archived documents from KB failure counts and counts cancelled failed docs', async () => {
    const projectId = await createProject('Status archived kb', 'Literary', '')
    const archivedId = await db.researchDocuments.add({
      projectId,
      fileName: 'Archived.txt',
      fileType: 'txt',
      kbStatus: 'archived',
      archivedAt: new Date().toISOString(),
      importedAt: Date.now()
    })
    await db.researchChunks.add({
      documentId: archivedId,
      projectId,
      chunkIndex: 0,
      text: 'Old failed chunk',
      embeddingStatus: 'FAILED'
    })
    await db.knowledgeJobs.add({
      projectId,
      documentId: archivedId,
      kind: 'ingest',
      status: 'failed',
      error: 'old failure',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    })
    let snapshot = await projectStatusProvider.getStatus(projectId)
    expect(itemById(snapshot, 'kb-indexing').status).toBe('ok')
    expect(itemById(snapshot, 'kb-indexing').detail).toContain('No knowledge sources')

    const cancelledDocId = await db.researchDocuments.add({
      projectId,
      fileName: 'Cancelled.txt',
      fileType: 'txt',
      kbStatus: 'failed',
      lastError: 'Indexing cancelled.',
      importedAt: Date.now()
    })
    await db.knowledgeJobs.add({
      projectId,
      documentId: cancelledDocId,
      kind: 'ingest',
      status: 'cancelled',
      error: 'Indexing cancelled.',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    })
    snapshot = await projectStatusProvider.getStatus(projectId)
    expect(itemById(snapshot, 'kb-indexing').status).toBe('warn')
    expect(itemById(snapshot, 'kb-indexing').detail).toMatch(/failed/i)
  })

  it('marks malformed checkpoint state and missing update timestamps unknown, and any pause reason as paused', async () => {
    const projectId = await createProject('Status malformed', 'Literary', '')
    await db.genRuns.add({
      projectId,
      updatedAt: Date.now(),
      runId: 'run-bad',
      checkpointId: 'ckpt-bad',
      state: {}
    })
    let snapshot = await projectStatusProvider.getStatus(projectId)
    expect(itemById(snapshot, 'generation-run').status).toBe('unknown')
    expect(itemById(snapshot, 'generation-run').detail).toMatch(/v2 state/i)

    await db.genRuns.clear()
    await db.genRuns.add({
      projectId,
      updatedAt: 0,
      runId: 'run-no-ts',
      checkpointId: 'ckpt-no-ts',
      pauseReason: 'user_pause',
      state: { version: 2, phase: 'paused', stages: {} }
    })
    snapshot = await projectStatusProvider.getStatus(projectId)
    const run = itemById(snapshot, 'generation-run')
    expect(run.status).toBe('unknown')
    expect(run.detail).toMatch(/user_pause/)
    expect(run.detail).toMatch(/timestamp/i)
  })

  it('marks failed generation stages as error and stale active runs as warn', async () => {
    const projectId = await createProject('Status stage', 'Literary', '')
    await db.genRuns.add({
      projectId,
      updatedAt: Date.now() - 2 * 60 * 60 * 1000,
      runId: 'run-a',
      checkpointId: 'ckpt-a',
      pauseReason: null,
      state: {
        version: 2,
        phase: 'writing',
        currentStage: 'prose',
        stages: { prose: { status: 'running', error: null } }
      }
    })
    let snapshot = await projectStatusProvider.getStatus(projectId)
    expect(itemById(snapshot, 'generation-run').status).toBe('warn')
    expect(itemById(snapshot, 'generation-run').detail).toMatch(/stale/i)

    await db.genRuns.clear()
    await db.genRuns.add({
      projectId,
      updatedAt: Date.now(),
      runId: 'run-b',
      checkpointId: 'ckpt-b',
      state: {
        version: 2,
        phase: 'writing',
        currentStage: 'prose',
        stages: { prose: { status: 'failed', error: 'no progress for 1500s' } }
      }
    })
    snapshot = await projectStatusProvider.getStatus(projectId)
    expect(itemById(snapshot, 'generation-run').status).toBe('error')
    expect(itemById(snapshot, 'generation-run').detail).toContain('no progress for 1500s')
  })
})
