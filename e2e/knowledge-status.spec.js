import { test, expect } from '@playwright/test'

/**
 * P4/P5 E2E:
 *  - Knowledge panel: document statuses, archive/restore, file registration,
 *    and recall test trace/citations with explicit unmeasured eval.
 *  - Status panel: derive-only cards and working deep links + ?panel= query.
 */

async function loginAndCreateProject(page, name) {
  await page.goto('/login')
  await page.fill('#login-username', 'test')
  await page.fill('#login-password', 'test123')
  await page.click('button[type="submit"]')
  await expect(page).toHaveURL(/\/workspace$/)

  await page.getByRole('button', { name: 'New' }).click()
  await page.getByLabel('Project name').fill(name)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page).toHaveURL(/\/editor\//)
  const url = page.url()
  const raw = url.split('/editor/')[1]?.split(/[?#]/)[0]
  const n = Number(raw)
  return Number.isFinite(n) ? n : raw
}

async function seedKnowledge(page, projectId) {
  return page.evaluate(async (pid) => {
    function openDb() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open('VersatileDB')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => resolve(req.result)
      })
    }
    function txDone(tx) {
      return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
    }
    function add(store, value) {
      return new Promise((resolve, reject) => {
        const req = store.add(value)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
    }
    const db = await openDb()
    const tx = db.transaction(
      ['researchDocuments', 'researchChunks', 'knowledgeJobs', 'retrievalTraces'],
      'readwrite'
    )
    const docs = tx.objectStore('researchDocuments')
    const chunks = tx.objectStore('researchChunks')
    const jobs = tx.objectStore('knowledgeJobs')
    const traces = tx.objectStore('retrievalTraces')
    for (const s of [docs, chunks, jobs, traces]) {
      try {
        s.clear()
      } catch {
        /* ignore */
      }
    }
    const now = Date.now()
    const text =
      'Harbour tariffs were paid in salt. The manifest listed nine crates and a sealed map.'
    const activeId = await add(docs, {
      projectId: pid,
      fileName: 'Harbour Notes.txt',
      title: 'Harbour Notes',
      fileType: 'txt',
      charCount: text.length,
      importedAt: now,
      kbStatus: 'ready',
      archivedAt: null,
      lastError: null,
      chunkCount: 1,
      indexedCount: 1,
      storageBackend: 'idb',
      blobSize: text.length,
      checksum: 'seed-1',
      text
    })
    await add(chunks, {
      documentId: activeId,
      projectId: pid,
      text,
      chunkIndex: 0,
      heading: 'Tariffs',
      embeddingStatus: 'READY',
      embeddingProvider: 'ollama',
      embeddingModel: 'nomic-embed-text',
      embeddingVersion: 1,
      embeddedAt: now
    })
    const archivedId = await add(docs, {
      projectId: pid,
      fileName: 'Old Atlas.txt',
      title: 'Old Atlas',
      fileType: 'txt',
      charCount: 40,
      importedAt: now - 1000,
      kbStatus: 'archived',
      archivedAt: new Date(now - 1000).toISOString(),
      lastError: null,
      chunkCount: 0,
      indexedCount: 0,
      storageBackend: 'idb',
      text: 'Archived atlas notes.'
    })
    const failedId = await add(docs, {
      projectId: pid,
      fileName: 'Broken Scan.txt',
      title: 'Broken Scan',
      fileType: 'txt',
      charCount: 30,
      importedAt: now - 2000,
      kbStatus: 'failed',
      archivedAt: null,
      lastError: 'Storage quota exceeded while saving this source.',
      chunkCount: 1,
      indexedCount: 0,
      storageBackend: 'idb',
      text: 'Broken scan text.'
    })
    await add(chunks, {
      documentId: failedId,
      projectId: pid,
      text: 'Broken scan text.',
      chunkIndex: 0,
      embeddingStatus: 'FAILED'
    })
    await add(jobs, {
      projectId: pid,
      documentId: failedId,
      kind: 'ingest',
      status: 'failed',
      error: 'Storage quota exceeded while saving this source.',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    })
    await txDone(tx)
    db.close()
    return { activeId, archivedId, failedId }
  }, projectId)
}

async function seedStatusRows(page, projectId) {
  return page.evaluate(async (pid) => {
    function openDb() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open('VersatileDB')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => resolve(req.result)
      })
    }
    function txDone(tx) {
      return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
    }
    function add(store, value) {
      return new Promise((resolve, reject) => {
        const req = store.add(value)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
    }
    const db = await openDb()
    const tx = db.transaction(
      [
        'sections',
        'subsections',
        'genRuns',
        'analysisFindings',
        'researchDocuments',
        'researchChunks',
        'knowledgeJobs',
        'generationCallLedger'
      ],
      'readwrite'
    )
    const sections = tx.objectStore('sections')
    const subsections = tx.objectStore('subsections')
    const genRuns = tx.objectStore('genRuns')
    const findings = tx.objectStore('analysisFindings')
    const docs = tx.objectStore('researchDocuments')
    const chunks = tx.objectStore('researchChunks')
    const jobs = tx.objectStore('knowledgeJobs')
    const ledger = tx.objectStore('generationCallLedger')
    for (const s of [sections, subsections, genRuns, findings, docs, chunks, jobs, ledger]) {
      try {
        s.clear()
      } catch {
        /* ignore */
      }
    }
    const now = new Date().toISOString()
    const sectionId = await add(sections, {
      projectId: pid,
      title: 'Chapter 1',
      order: 0,
      status: 'draft',
      content: '',
      wordCount: 0,
      createdAt: now,
      updatedAt: now
    })
    await add(subsections, {
      projectId: pid,
      sectionId,
      title: 'The Harbour',
      order: 0,
      content: '<p>Harbour tariffs were paid in salt and the manifest listed nine crates.</p>',
      wordCount: 12,
      contentStatus: 'generated',
      createdAt: now,
      updatedAt: now
    })
    const stale = Date.now() - 2 * 60 * 60 * 1000
    const genId = await genRuns.add({
      projectId: pid,
      updatedAt: stale,
      runId: 'run-e2e',
      checkpointId: 'ckpt-e2e',
      pauseReason: 'budget_limit',
      pauseDetail: 'Daily budget reached',
      state: {
        version: 2,
        phase: 'paused',
        runId: 'run-e2e',
        checkpointId: 'ckpt-e2e',
        pauseReason: 'budget_limit',
        pauseDetail: 'Daily budget reached',
        currentStage: 'prose',
        stages: { prose: { status: 'running', written: 1, total: 3 } }
      }
    })
    await add(findings, {
      projectId: pid,
      runId: 'run-e2e',
      kind: 'book_analysis_unresolved_alias',
      summary: 'Ambiguous name',
      evidenceStatus: 'unresolved',
      provenance: [],
      createdAt: now,
      updatedAt: now
    })
    const docId = await add(docs, {
      projectId: pid,
      fileName: 'Broken Notes.txt',
      fileType: 'txt',
      kbStatus: 'failed',
      lastError: 'chunk failed',
      importedAt: Date.now()
    })
    await add(chunks, {
      documentId: docId,
      projectId: pid,
      chunkIndex: 0,
      text: 'Failed chunk.',
      embeddingStatus: 'FAILED'
    })
    await add(jobs, {
      projectId: pid,
      documentId: docId,
      kind: 'ingest',
      status: 'failed',
      error: 'chunk failed',
      createdAt: now,
      updatedAt: now
    })
    await add(ledger, {
      projectId: pid,
      runId: 'run-e2e',
      checkpointId: 'ckpt-e2e',
      step: 'run-pause',
      status: 'paused',
      pauseReason: 'budget_limit',
      tokensState: 'not_applicable',
      costState: 'not_applicable',
      cacheState: 'not_applicable',
      timestamp: Date.now()
    })
    await txDone(tx)
    db.close()
    return { genId }
  }, projectId)
}

test.describe('Knowledge panel and status hub (P4/P5)', () => {
  test('knowledge library statuses, archive/restore, file registration, and recall trace', async ({
    page
  }) => {
    const projectId = await loginAndCreateProject(page, 'P4 Knowledge Probe')
    await seedKnowledge(page, projectId)
    await page.reload()

    await page.getByRole('button', { name: 'Knowledge', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Knowledge' })).toBeVisible()
    const activeRow = page.locator('[data-test^="knowledge-doc-"]', { hasText: 'Harbour Notes' })
    await expect(activeRow).toContainText('Ready')
    await expect(activeRow).toContainText('1 / 1 chunk indexed')
    const failedRow = page.locator('[data-test^="knowledge-doc-"]', { hasText: 'Broken Scan' })
    await expect(failedRow).toContainText('Failed')
    await expect(failedRow).toContainText('Storage quota exceeded')
    await expect(
      page.locator('[data-test^="knowledge-doc-"]', { hasText: 'Old Atlas' })
    ).toHaveCount(0)

    // Archive active doc and restore it from the archived filter.
    await activeRow.locator('[data-test^="kb-archive-"]').click()
    await expect(page.locator('[data-test="knowledge-action-message"]')).toContainText(
      'Archived Harbour Notes.txt'
    )
    await page.getByRole('radio', { name: 'Archived', exact: true }).click()
    const archivedRow = page.locator('[data-test^="knowledge-doc-"]', { hasText: 'Harbour Notes' })
    await expect(archivedRow).toBeVisible()
    await archivedRow.locator('[data-test^="kb-restore-"]').click()
    await expect(page.locator('[data-test="knowledge-action-message"]')).toContainText(
      'Restored Harbour Notes.txt'
    )
    await page.getByRole('radio', { name: 'Active', exact: true }).click()
    await expect(
      page.locator('[data-test^="knowledge-doc-"]', { hasText: 'Harbour Notes' })
    ).toBeVisible()

    // Register a new text source through the real file input + ingestion service.
    await page.locator('[data-test="knowledge-file-input"]').setInputFiles({
      name: 'Field Notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Harbour tariffs were paid in salt. The manifest listed nine crates.')
    })
    await expect(page.locator('[data-test="knowledge-action-message"]')).toContainText(
      'Registered Field Notes.txt'
    )
    await expect(
      page.locator('[data-test^="knowledge-doc-"]', { hasText: 'Field Notes' })
    ).toBeVisible()

    // Run an explicit recall test; trace/citations show while eval stays unmeasured.
    await page.getByLabel('Query').fill('harbour tariffs')
    await page.getByRole('button', { name: 'Run recall test', exact: true }).click()
    await expect(page.locator('[data-test="recall-trace"]')).toBeVisible()
    await expect(page.locator('[data-test="recall-trace"]')).toContainText('multi-hop-hybrid')
    await expect(page.locator('[data-test="recall-citations"]')).toContainText(
      'Harbour tariffs were paid in salt.'
    )
    await expect(page.locator('[data-test="recall-unmeasured"]')).toContainText('not measured')
    await expect(page.locator('[data-test="recall-persisted"]')).toContainText(
      'Trace saved locally'
    )

    const traceCount = await page.evaluate(async (pid) => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('VersatileDB')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => resolve(req.result)
      })
      const rows = await new Promise((resolve, reject) => {
        const tx = db.transaction(['retrievalTraces'], 'readonly')
        const req = tx.objectStore('retrievalTraces').getAll()
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      db.close()
      return rows.filter((r) => r.projectId === pid).length
    }, projectId)
    expect(traceCount).toBeGreaterThanOrEqual(1)
  })

  test('status hub shows read-only cards and deep links open the owning panel', async ({
    page
  }) => {
    const projectId = await loginAndCreateProject(page, 'P5 Status Probe')
    await seedStatusRows(page, projectId)
    await page.reload()

    await page.getByRole('button', { name: 'Status', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Status' })).toBeVisible()
    await expect(page.getByText('Read-only snapshot')).toBeVisible()
    await expect(page.locator('[data-test="status-item-manuscript"]')).toContainText('Ok')
    await expect(page.locator('[data-test="status-item-manuscript"]')).toContainText('1 scene')
    await expect(page.locator('[data-test="status-item-generation-run"]')).toContainText('Warn')
    await expect(page.locator('[data-test="status-item-generation-run"]')).toContainText(
      'budget_limit'
    )
    await expect(page.locator('[data-test="status-item-generation-run"]')).toContainText(
      'Stale checkpoint'
    )
    await expect(page.locator('[data-test="status-item-kb-indexing"]')).toContainText('Warn')
    await expect(page.locator('[data-test="status-item-kb-indexing"]')).toContainText('failed')
    await expect(page.locator('[data-test="status-item-review-items"]')).toContainText('unresolved')
    await expect(page.locator('[data-test="status-item-budget-pauses"]')).toContainText(
      'budget limit'
    )

    // No mutation controls besides Refresh.
    const buttons = page.locator('[data-test="status-panel"] button')
    await expect(buttons).toHaveCount(1)
    await expect(buttons.first()).toContainText('Refresh')

    // Deep link opens the generator panel and updates the query string.
    await page.locator('[data-test="status-link-generation-run"]').click()
    await expect(page).toHaveURL(/panel=story-generator/)
    await expect(page.getByRole('heading', { name: 'Story tools' })).toBeVisible()

    // Query-string deep links open the panel directly on load.
    await page.goto(`/editor/${projectId}?panel=knowledge`)
    await expect(page.getByRole('heading', { name: 'Knowledge' })).toBeVisible({ timeout: 10_000 })
  })
})
