import { test, expect } from '@playwright/test'

/**
 * P2.7 / OPEN-ITEMS first-run CPU finding: streamed prose is visible in the
 * editor before it is committed to IndexedDB. The editor must say so while the
 * row is still `generating`, and stop saying it once the scene is saved.
 */
async function loginAndCreateProject(page, name = 'Live Draft Unsaved Probe') {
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

async function seedScene(page, projectId, status) {
  return page.evaluate(
    async ({ pid, contentStatus }) => {
      function openDb() {
        return new Promise((resolve, reject) => {
          const req = indexedDB.open('VersatileDB')
          req.onerror = () => reject(req.error)
          req.onsuccess = () => resolve(req.result)
        })
      }
      function reqDone(req) {
        return new Promise((resolve, reject) => {
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => reject(req.error)
        })
      }
      const db = await openDb()
      const tx = db.transaction(['branches', 'sections', 'subsections'], 'readwrite')
      const branches = tx.objectStore('branches')
      const sections = tx.objectStore('sections')
      const subsections = tx.objectStore('subsections')
      const now = new Date().toISOString()
      const existingBranches = await reqDone(branches.index('projectId').getAll(pid))
      let mainBranch = existingBranches.find((b) => b.name === 'main') || existingBranches[0]
      if (!mainBranch) {
        const branchId = await reqDone(
          branches.add({
            projectId: pid,
            name: 'main',
            status: 'active',
            createdAt: now,
            updatedAt: now
          })
        )
        mainBranch = { id: branchId, name: 'main' }
      }
      const branchId = mainBranch.id
      const existingSections = await reqDone(sections.index('projectId').getAll(pid))
      const existingSubs = await reqDone(subsections.index('projectId').getAll(pid))
      let sectionId = existingSections[0]?.id
      if (sectionId == null) {
        sectionId = await reqDone(
          sections.add({
            projectId: pid,
            branchId,
            title: 'Chapter 1',
            order: 0,
            status: 'generated',
            content: '',
            wordCount: 4,
            createdAt: now,
            updatedAt: now
          })
        )
      }
      let subsectionId = existingSubs[0]?.id
      if (subsectionId == null) {
        subsectionId = await reqDone(
          subsections.add({
            projectId: pid,
            branchId,
            sectionId,
            title: 'Scene 1',
            order: 0,
            type: 'scene',
            content: '<p>Visible unsaved prose.</p>',
            wordCount: 4,
            contentStatus,
            createdAt: now,
            updatedAt: now
          })
        )
      } else {
        await reqDone(
          subsections.put({
            ...existingSubs[0],
            branchId,
            content: '<p>Visible unsaved prose.</p>',
            wordCount: 4,
            contentStatus,
            updatedAt: now
          })
        )
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
      db.close()
      return { sectionId, subsectionId }
    },
    { pid: projectId, contentStatus: status }
  )
}

test('editor flags live-draft prose as unsaved until it is committed', async ({ page }) => {
  const projectId = await loginAndCreateProject(page)
  await seedScene(page, projectId, 'generating')
  await page.reload()
  await expect(page).toHaveURL(/\/editor\//)
  await expect(page.getByText('Visible unsaved prose.')).toBeVisible({ timeout: 15_000 })
  const indicator = page.locator('[data-test="draft-unsaved-indicator"]')
  await expect(indicator).toBeVisible()
  await expect(indicator).toContainText(/not saved yet/i)

  // Simulate the commit flipping the row to generated, then reload.
  await seedScene(page, projectId, 'generated')
  await page.reload()
  await expect(page.getByText('Visible unsaved prose.').first()).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-test="draft-unsaved-indicator"]')).toHaveCount(0)
})
