import { test, expect } from '@playwright/test'

/**
 * P3 E2E smoke: evidence-linked findings, filters, source jump, and
 * draft/apply promote actions with explicit review for inferred evidence.
 */

async function loginAndCreateProject(page, name = 'P3 Evidence Probe') {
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

async function seedEvidence(page, projectId) {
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
        'analysisFindings',
        'analysisRuns',
        'promoteDrafts',
        'voiceExamples'
      ],
      'readwrite'
    )
    const sections = tx.objectStore('sections')
    const subsections = tx.objectStore('subsections')
    const findings = tx.objectStore('analysisFindings')
    const runs = tx.objectStore('analysisRuns')
    const drafts = tx.objectStore('promoteDrafts')
    const examples = tx.objectStore('voiceExamples')
    for (const s of [sections, subsections, findings, runs, drafts, examples]) {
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
      summary: '',
      wordCount: 0,
      tags: [],
      createdAt: now,
      updatedAt: now
    })
    const html = '<p>Ethan searched the barn. The map was cold in his hand.</p>'
    const subsectionId = await add(subsections, {
      projectId: pid,
      sectionId,
      title: 'The Barn',
      order: 0,
      content: html,
      summary: '',
      wordCount: 10,
      contentStatus: 'generated',
      status: 'draft',
      tags: [],
      createdAt: now,
      updatedAt: now
    })
    await add(runs, {
      projectId: pid,
      runId: 'book-run-e2e',
      kind: 'book_analysis',
      status: 'completed',
      startedAt: now,
      finishedAt: now,
      summary: { findings: 3 },
      error: null,
      createdAt: now,
      updatedAt: now
    })
    const resolvedId = await add(findings, {
      projectId: pid,
      runId: 'book-run-e2e',
      kind: 'book_analysis_character',
      summary: 'Ethan appears in Chapter 1 / The Barn',
      detail: 'protagonist — searching',
      confidence: null,
      evidenceStatus: 'resolved',
      provenance: [
        {
          sourceKind: 'scene',
          sourceId: subsectionId,
          projectId: pid,
          locationLabel: 'Chapter 1 / The Barn',
          quote: 'Ethan searched the barn.',
          offsets: { start: 0, end: 23 },
          inferred: false,
          evidenceStatus: 'resolved'
        }
      ],
      createdAt: now,
      updatedAt: now
    })
    const inferredId = await add(findings, {
      projectId: pid,
      runId: 'book-run-e2e',
      kind: 'book_analysis_key_fact',
      summary: 'The map is a burden.',
      detail: 'From Chapter 1 / The Barn',
      confidence: null,
      evidenceStatus: 'inferred',
      provenance: [
        {
          sourceKind: 'scene',
          sourceId: subsectionId,
          projectId: pid,
          locationLabel: 'Chapter 1 / The Barn',
          quote: '',
          inferred: true,
          inferenceReason: 'Model-extracted key fact; verify it against the scene.',
          evidenceStatus: 'inferred'
        }
      ],
      createdAt: now,
      updatedAt: now
    })
    const unresolvedId = await add(findings, {
      projectId: pid,
      runId: 'book-run-e2e',
      kind: 'book_analysis_unresolved_alias',
      summary: 'Name "E" was not merged into one character',
      detail: 'Possible matches: Ethan, Ellen',
      confidence: null,
      evidenceStatus: 'unresolved',
      provenance: [
        {
          sourceKind: 'unknown',
          projectId: pid,
          inferred: true,
          inferenceReason: 'Ambiguous name left unmerged for review.',
          evidenceStatus: 'unresolved'
        }
      ],
      createdAt: now,
      updatedAt: now
    })
    await txDone(tx)
    // Read voiceExamples later via a helper query on this page.
    db.close()
    return { sectionId, subsectionId, resolvedId, inferredId, unresolvedId }
  }, projectId)
}

test.describe('Evidence-linked analysis (P3)', () => {
  test('shows explicit evidence labels, filters, jumps to source, and requires review to promote inferred evidence', async ({
    page
  }) => {
    const projectId = await loginAndCreateProject(page)
    const ids = await seedEvidence(page, projectId)

    await page.reload()
    await expect(page).toHaveURL(/\/editor\//)

    await page.getByRole('button', { name: 'Evidence', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Evidence' })).toBeVisible()
    await expect(page.locator(`[data-test="evidence-finding-${ids.resolvedId}"]`)).toContainText(
      'Resolved'
    )
    await expect(page.locator(`[data-test="evidence-finding-${ids.inferredId}"]`)).toContainText(
      'Inferred'
    )
    await expect(page.locator(`[data-test="evidence-finding-${ids.unresolvedId}"]`)).toContainText(
      'Unresolved'
    )
    await expect(page.locator('[data-test="evidence-filter-all"]')).toContainText('3')
    await expect(page.locator('[data-test="evidence-filter-resolved"]')).toContainText('1')

    await page.locator(`[data-test="evidence-finding-${ids.resolvedId}"]`).click()
    await expect(page.locator('[data-test="evidence-detail"]')).toContainText(
      'Ethan searched the barn.'
    )
    await page.locator('[data-test="evidence-source-jump"]').click()
    await expect(page.getByText('The Barn').first()).toBeVisible()

    await page.getByRole('button', { name: 'Evidence', exact: true }).click()
    await page.locator('[data-test="evidence-filter-inferred"]').click()
    await expect(page.locator(`[data-test="evidence-finding-${ids.resolvedId}"]`)).toHaveCount(0)
    await expect(page.locator(`[data-test="evidence-finding-${ids.inferredId}"]`)).toBeVisible()

    await page.locator(`[data-test="evidence-finding-${ids.inferredId}"]`).click()
    await expect(page.locator('[data-test="evidence-detail"]')).toContainText(
      'Model-extracted key fact; verify it against the scene.'
    )
    await page.locator('[data-test="promote-style"]').click()
    await expect(page.locator('[data-test="promote-drafts"]')).toBeVisible()
    await expect(page.getByText(/evidence inferred/)).toBeVisible()

    await page.locator('[data-test="apply-draft"]').click()
    await expect(page.locator('[data-test="promote-message"]')).toContainText(
      'explicit review is required'
    )

    const before = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('VersatileDB')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => resolve(req.result)
      })
      const count = await new Promise((resolve, reject) => {
        const tx = db.transaction(['voiceExamples'], 'readonly')
        const req = tx.objectStore('voiceExamples').count()
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      db.close()
      return count
    })
    expect(before).toBe(0)

    await page.locator('[data-test="review-apply-draft"]').click()
    await expect(page.locator('[data-test="promote-message"]')).toContainText('Applied as #')
    const after = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('VersatileDB')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => resolve(req.result)
      })
      const rows = await new Promise((resolve, reject) => {
        const tx = db.transaction(['voiceExamples'], 'readonly')
        const req = tx.objectStore('voiceExamples').getAll()
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      db.close()
      return rows
    })
    expect(after.length).toBe(1)
    expect(after[0].label).toContain('The map is a burden')
  })
})
