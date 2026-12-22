import { test, expect } from '@playwright/test'

/**
 * OPEN-ITEMS first-run GPU finding: a failed scene generation must show an
 * actionable cause next to a retry control, and retrying must target the same
 * scene rather than starting a new pipeline.
 */
async function loginAndCreateProject(page, name = 'Scene Failure Feedback Probe') {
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

async function seedProjectForScene(page, projectId) {
  return page.evaluate(async (pid) => {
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
    const tx = db.transaction(['branches', 'sections', 'subsections', 'projects'], 'readwrite')
    const branches = tx.objectStore('branches')
    const sections = tx.objectStore('sections')
    const subsections = tx.objectStore('subsections')
    const projects = tx.objectStore('projects')
    const now = new Date().toISOString()

    const project = await reqDone(projects.get(pid))
    if (project) {
      await reqDone(
        projects.put({
          ...project,
          description:
            'A lighthouse keeper hears a knock during a storm and decides not to open the door.',
          synopsis:
            'A lighthouse keeper hears a knock during a storm and decides not to open the door.'
        })
      )
    }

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
    const sectionId = await reqDone(
      sections.add({
        projectId: pid,
        branchId: mainBranch.id,
        title: 'Chapter 1',
        order: 0,
        status: 'planning',
        content: '',
        wordCount: 0,
        createdAt: now,
        updatedAt: now
      })
    )
    const subsectionId = await reqDone(
      subsections.add({
        projectId: pid,
        branchId: mainBranch.id,
        sectionId,
        title: 'The Knock',
        description: 'Lighthouse keeper hears a knock during a storm.',
        order: 0,
        type: 'scene',
        content: '',
        wordCount: 0,
        contentStatus: 'pending',
        createdAt: now,
        updatedAt: now
      })
    )
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
    db.close()
    localStorage.setItem(`versatile:lastPlace:${pid}`, JSON.stringify({ sectionId, subsectionId }))
    return { sectionId, subsectionId }
  }, projectId)
}

test('GPU/PTX failure shows actionable cause and retries the same scene', async ({ page }) => {
  const projectId = await loginAndCreateProject(page)
  await seedProjectForScene(page, projectId)

  const generateBodies = []
  await page.route('**/ollama/api/tags', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ models: [{ name: 'qwen3:8b' }] })
    })
  )
  await page.route('**/ollama/api/embed', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ embeddings: [[0, 0, 0, 0, 0, 0, 0, 0]] })
    })
  )
  await page.route('**/ollama/api/generate', async (route) => {
    generateBodies.push(JSON.parse(route.request().postData() || '{}'))
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error:
          'llama-server process has terminated: exit status 0xc0000409 CUDA error: a PTX JIT compilation failed'
      })
    })
  })

  await page.reload()
  await expect(page).toHaveURL(/\/editor\//)
  const panel = page.locator('aside.tool-panel')
  if (!(await panel.isVisible().catch(() => false))) {
    await page
      .locator('nav[aria-label="Panels"]')
      .getByRole('button', { name: 'Generator' })
      .click()
  }
  await expect(panel).toBeVisible({ timeout: 10_000 })
  const sceneTab = panel.getByRole('tab', { name: 'Scene' })
  if (await sceneTab.isVisible().catch(() => false)) await sceneTab.click()

  const generateBtn = panel.getByRole('button', { name: /^Generate scene/ })
  await expect(generateBtn).toBeVisible({ timeout: 10_000 })
  await expect(generateBtn).toBeEnabled({ timeout: 10_000 })
  await generateBtn.click()

  const error = panel.locator('[data-test="continuation-error"]')
  await expect(error).toBeVisible({ timeout: 25_000 })
  await expect(error).toContainText(/PTX JIT compilation failed/i)
  await expect(error).toContainText(/Settings > AI Providers/i)
  expect(generateBodies.length).toBeGreaterThan(0)
  const firstPrompt = generateBodies[0].prompt
  expect(firstPrompt).toMatch(/The Knock|lighthouse/i)

  const retry = panel.locator('[data-test="continuation-retry"]')
  await expect(retry).toBeVisible()
  const beforeRetry = generateBodies.length
  const retryRequest = page.waitForRequest((req) => req.url().includes('/ollama/api/generate'), {
    timeout: 15_000
  })
  await retry.click()
  await retryRequest
  await expect.poll(() => generateBodies.length, { timeout: 15_000 }).toBeGreaterThan(beforeRetry)
  const retryPrompt = generateBodies[generateBodies.length - 1].prompt
  // A long scene is split into sections whose prompts differ only by section
  // role; both attempts must still carry the same scene brief/target.
  expect(firstPrompt).toContain('Lighthouse keeper hears a knock')
  expect(retryPrompt).toContain('Lighthouse keeper hears a knock')
  expect(retryPrompt).toContain('The Knock')
  await expect(error).toBeVisible({ timeout: 25_000 })
})
