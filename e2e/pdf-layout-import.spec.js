import { test, expect } from '@playwright/test'

/**
 * Real-PDF E2E for layout-aware chunking.
 *
 * The PDF is generated in-browser through Chromium's print-to-PDF so the test
 * exercises real pdf.js text items and positions, not synthetic fixtures. The
 * right column is authored before the left in the DOM and positioned with CSS
 * grid, so extraction order differs from reading order; the layout parser must
 * put the left column first and record page/section provenance on chunks.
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

async function generateTwoColumnPdf(context) {
  const pdfPage = await context.newPage()
  await pdfPage.setContent(
    `<!doctype html>
    <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; font-size: 10pt; color: #111; margin: 0; }
          h1 { font-size: 20pt; font-weight: 700; margin: 0 0 18px 0; }
          .cols { display: grid; grid-template-columns: 1fr 1fr; column-gap: 18mm; }
          .left { grid-column: 1; grid-row: 1; }
          .right { grid-column: 2; grid-row: 1; }
          p { margin: 0 0 10px 0; line-height: 1.5; }
        </style>
      </head>
      <body>
        <h1>Introduction</h1>
        <div class="cols">
          <div class="right">
            <p>Right column beta line one about the eastern harbor.</p>
            <p>Right column beta line two about the northern tide.</p>
            <p>Right column beta line three about the ferry schedule.</p>
          </div>
          <div class="left">
            <p>Left column alpha line one about the western harbor.</p>
            <p>Left column alpha line two about the southern tide.</p>
            <p>Left column alpha line three about the ferry schedule.</p>
          </div>
        </div>
      </body>
    </html>`,
    { waitUntil: 'load' }
  )
  const pdf = await pdfPage.pdf({
    format: 'A4',
    printBackground: true,
    margin: { top: '20mm', bottom: '20mm', left: '18mm', right: '18mm' }
  })
  await pdfPage.close()
  return pdf
}

async function readPdfLayoutState(page, projectId, fileName) {
  return page.evaluate(
    async ({ pid, name }) => {
      function openDb() {
        return new Promise((resolve, reject) => {
          const req = indexedDB.open('VersatileDB')
          req.onerror = () => reject(req.error)
          req.onsuccess = () => resolve(req.result)
        })
      }
      function readStore(db, storeName) {
        return new Promise((resolve, reject) => {
          const tx = db.transaction([storeName], 'readonly')
          const req = tx.objectStore(storeName).getAll()
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => reject(req.error)
        })
      }
      const db = await openDb()
      const docs = (await readStore(db, 'researchDocuments')).filter(
        (d) => d.projectId === pid && d.fileName === name
      )
      const doc = docs.at(-1)
      if (!doc) {
        db.close()
        return null
      }
      const chunks = (await readStore(db, 'researchChunks'))
        .filter((c) => c.documentId === doc.id)
        .sort((a, b) => a.chunkIndex - b.chunkIndex)
      const layout = (await readStore(db, 'researchDocumentLayouts')).find(
        (row) => row.documentId === doc.id
      )
      db.close()
      return {
        docId: doc.id,
        text: doc.text,
        fileType: doc.fileType,
        layout: layout
          ? {
              preset: layout.preset,
              resolvedPreset: layout.resolvedPreset,
              usedLayout: layout.usedLayout,
              lowConfidence: layout.lowConfidence,
              pageCount: layout.pageCount,
              blockCount: Array.isArray(layout.blocks) ? layout.blocks.length : 0
            }
          : null,
        chunks: chunks.map((c) => ({
          text: c.text,
          heading: c.heading,
          pageStart: c.pageStart,
          pageEnd: c.pageEnd,
          section: c.section
        }))
      }
    },
    { pid: projectId, name: fileName }
  )
}

test.describe('PDF layout-aware import', () => {
  test('two-column generated PDF keeps reading order and page/section provenance', async ({
    page,
    context
  }) => {
    test.setTimeout(90_000)
    const projectId = await loginAndCreateProject(page, 'Layout PDF Probe')
    const pdf = await generateTwoColumnPdf(context)

    await page.getByRole('button', { name: 'Research', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Research' })).toBeVisible()
    await expect(page.getByText(/Heuristic: low-confidence layouts/)).toBeVisible()

    await page.locator('[data-test="research-file-input"]').setInputFiles({
      name: 'two-column-research.pdf',
      mimeType: 'application/pdf',
      buffer: pdf
    })
    await expect(
      page.locator('[role="listitem"]', { hasText: 'two-column-research.pdf' })
    ).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-test="research-layout-warnings"]')).toHaveCount(0)

    const research = await readPdfLayoutState(page, projectId, 'two-column-research.pdf')
    expect(research).toBeTruthy()
    expect(research.fileType).toBe('pdf')
    expect(research.layout).toEqual({
      preset: 'auto',
      resolvedPreset: 'academic',
      usedLayout: true,
      lowConfidence: false,
      pageCount: 1,
      blockCount: expect.any(Number)
    })
    expect(research.layout.blockCount).toBeGreaterThan(0)

    const leftIndex = research.text.indexOf('Left column alpha line one')
    const rightIndex = research.text.indexOf('Right column beta line one')
    expect(leftIndex).toBeGreaterThanOrEqual(0)
    expect(rightIndex).toBeGreaterThan(leftIndex)

    expect(research.chunks.length).toBeGreaterThan(0)
    for (const chunk of research.chunks) {
      expect(chunk.pageStart).toBe(1)
      expect(chunk.pageEnd).toBe(1)
      expect(chunk.section).toBe('Introduction')
    }
    const combined = research.chunks
      .map((chunk) => chunk.text)
      .join(' ')
      .toLowerCase()
    expect(combined.indexOf('left column alpha line one')).toBeLessThan(
      combined.indexOf('right column beta line one')
    )

    // Knowledge panel accepts the same parser preset and layout metadata.
    await page.getByRole('button', { name: 'Knowledge', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Knowledge' })).toBeVisible()
    await expect(page.getByText(/PDF parser preset is heuristic/)).toBeVisible()
    await page
      .getByRole('radiogroup', { name: 'PDF parser preset' })
      .getByRole('radio', { name: 'Academic', exact: true })
      .click()
    await page.locator('[data-test="knowledge-file-input"]').setInputFiles({
      name: 'two-column-kb.pdf',
      mimeType: 'application/pdf',
      buffer: pdf
    })
    await expect(page.locator('[data-test="knowledge-action-message"]')).toContainText(
      'Registered two-column-kb.pdf',
      { timeout: 30_000 }
    )
    await expect(page.locator('[data-test="knowledge-layout-warnings"]')).toHaveCount(0)

    const kb = await readPdfLayoutState(page, projectId, 'two-column-kb.pdf')
    expect(kb).toBeTruthy()
    expect(kb.layout).toEqual({
      preset: 'academic',
      resolvedPreset: 'academic',
      usedLayout: true,
      lowConfidence: false,
      pageCount: 1,
      blockCount: expect.any(Number)
    })
    expect(kb.layout.blockCount).toBeGreaterThan(0)
    expect(kb.text).toContain('Left column alpha line one')
    expect(kb.chunks.length).toBeGreaterThan(0)
    for (const chunk of kb.chunks) {
      expect(chunk.pageStart).toBe(1)
      expect(chunk.pageEnd).toBe(1)
      expect(chunk.section).toBe('Introduction')
    }
  })
})
