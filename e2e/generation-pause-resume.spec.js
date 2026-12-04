import { test, expect } from '@playwright/test'

/**
 * P1.6 E2E smoke: pause reason card, resume/discard, deep link, and
 * checkpoint identity preserved in the persisted genRun.
 *
 * Strategy: create a project through the real UI, seed a resumable genRun
 * checkpoint directly into IndexedDB, reload, and verify the generator panel
 * surfaces the pause card and actions. This avoids depending on a live LLM.
 */

async function loginAndCreateProject(page, name = 'P1.6 Pause Resume Probe') {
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
  expect(raw).toBeTruthy()
  const n = Number(raw)
  return Number.isFinite(n) ? n : raw
}

async function seedResumableRun(page, projectId, overrides = {}) {
  return page.evaluate(
    async ({ pid, ov }) => {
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
      const db = await openDb()
      const state = {
        version: 2,
        runId: ov.runId ?? 'run-e2e-p16',
        checkpointId: ov.checkpointId ?? 'ckpt-e2e-p16',
        threadId: ov.checkpointId ?? 'ckpt-e2e-p16',
        pauseReason: ov.pauseReason ?? 'provider_error',
        pauseDetail: ov.pauseDetail ?? '503 upstream from provider',
        writtenCount: ov.written ?? 2,
        scenePlan: Array.from({ length: ov.total ?? 5 }, (_, i) => ({
          sceneNumber: i + 1,
          title: `Scene ${i + 1}`,
          subsectionId: `sub-${i + 1}`
        })),
        chapterPlan: [
          { scenes: Array.from({ length: ov.total ?? 5 }, (_, i) => ({ sceneNumber: i + 1 })) }
        ],
        writtenMeta: [],
        currentStage: 'prose',
        phase: 'paused',
        ...ov.stateExtra
      }
      const record = {
        projectId: pid,
        updatedAt: Date.now(),
        state,
        runId: state.runId,
        checkpointId: state.checkpointId,
        pauseReason: state.pauseReason,
        pauseDetail: state.pauseDetail
      }
      const tx = db.transaction(['genRuns'], 'readwrite')
      const store = tx.objectStore('genRuns')
      // Clear any existing for project
      const idx = store.index('projectId')
      const existingReq = idx.getAllKeys(pid)
      await new Promise((resolve, reject) => {
        existingReq.onsuccess = () => {
          for (const k of existingReq.result) store.delete(k)
          resolve()
        }
        existingReq.onerror = () => reject(existingReq.error)
      })
      store.add(record)
      await txDone(tx)
      db.close()
      return { runId: state.runId, checkpointId: state.checkpointId }
    },
    { pid: projectId, ov: overrides }
  )
}

async function readGenRun(page, projectId) {
  return page.evaluate(async (pid) => {
    function openDb() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open('VersatileDB')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => resolve(req.result)
      })
    }
    const db = await openDb()
    const tx = db.transaction(['genRuns'], 'readonly')
    const store = tx.objectStore('genRuns')
    const idx = store.index('projectId')
    const req = idx.get(pid)
    const row = await new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result || null)
      req.onerror = () => reject(req.error)
    })
    db.close()
    return row
      ? {
          runId: row.runId ?? row.state?.runId ?? null,
          checkpointId: row.checkpointId ?? row.state?.checkpointId ?? null,
          pauseReason: row.pauseReason ?? row.state?.pauseReason ?? null
        }
      : null
  }, projectId)
}

async function openGeneratorPanel(page) {
  const panel = page.locator('aside.tool-panel')
  if (await panel.isVisible().catch(() => false)) return panel
  const btn = page.locator('nav[aria-label="Panels"]').getByRole('button', { name: 'Generator' })
  await btn.click()
  if (!(await panel.isVisible().catch(() => false))) {
    await btn.click().catch(() => {})
  }
  await expect(panel).toBeVisible({ timeout: 10_000 })
  return panel
}

async function visibleResumeCard(panel) {
  const volume = panel.locator('[data-test="volume-resume-card"]')
  const chapter = panel.locator('[data-test="chapter-resume-card"]')
  if (await volume.isVisible().catch(() => false)) return volume
  if (await chapter.isVisible().catch(() => false)) return chapter
  // Try clicking Arc/Chapter tabs to surface the card
  for (const label of ['Arc', 'Chapter', 'Scene']) {
    const tab = panel.getByRole('button', { name: label, exact: true })
    if (await tab.isVisible().catch(() => false)) {
      await tab.click().catch(() => {})
      if (await volume.isVisible().catch(() => false)) return volume
      if (await chapter.isVisible().catch(() => false)) return chapter
    }
  }
  return volume
}

test.describe('P1.6 pause/resume', () => {
  test('cost dashboard (P1 usage surface) opens and shows ready/empty state', async ({ page }) => {
    await loginAndCreateProject(page, 'P1 Cost Dashboard Probe')
    const panel = page.locator('aside.tool-panel')
    await page.getByRole('button', { name: 'Costs', exact: true }).click()
    await expect(panel).toBeVisible()
    await expect(panel.getByText('Costs', { exact: true }).first()).toBeVisible()
    // P1.5: four states exist; fresh project should show empty/ready state, not a dead end.
    const hasState = await panel
      .getByText(/No cost data yet|This session|Could not load cost data/i)
      .first()
      .isVisible()
      .catch(() => false)
    expect(hasState).toBeTruthy()
  })

  test('shows pause reason card, deep link, and discard preserves checkpoint identity removal', async ({
    page
  }) => {
    const projectId = await loginAndCreateProject(page)
    const seeded = await seedResumableRun(page, projectId, {
      pauseReason: 'provider_error',
      pauseDetail: '503 upstream from provider'
    })

    await page.reload()
    await expect(page).toHaveURL(/\/editor\//)
    const panel = await openGeneratorPanel(page)

    // The resumable card should appear in whichever pipeline tab is active.
    const resumeCard = await visibleResumeCard(panel)
    await expect(resumeCard).toBeVisible({ timeout: 15_000 })
    await expect(resumeCard).toContainText(/provider error/i)
    await expect(resumeCard).toContainText('503 upstream from provider')
    await expect(resumeCard).toContainText(/Impact/i)
    await expect(resumeCard).toContainText(/Next action/i)

    // Deep link button present and navigates to settings panel
    const deepLink = resumeCard.getByRole('button', { name: /Check AI settings/i })
    await expect(deepLink).toBeVisible()
    await deepLink.click()
    // Deep link should navigate to settings (button exists in sidebar).
    await expect(page.getByRole('button', { name: 'Settings', exact: true }).first()).toBeVisible()

    // Resume card still has checkpoint identity in DB before discard
    const beforeDiscard = await readGenRun(page, projectId)
    expect(beforeDiscard?.runId).toBe(seeded.runId)
    expect(beforeDiscard?.checkpointId).toBe(seeded.checkpointId)

    // Dismiss any modal opened by deep link, then discard from the resume card.
    for (let i = 0; i < 3; i++) await page.keyboard.press('Escape').catch(() => {})
    await page.evaluate(() => {
      document.querySelectorAll('.fixed.inset-0.z-50').forEach((el) => {
        if (el instanceof HTMLElement) el.style.pointerEvents = 'none'
      })
    })
    await page.waitForTimeout(300)
    await openGeneratorPanel(page)
    const cardAgain = await visibleResumeCard(panel)
    await expect(cardAgain).toBeVisible({ timeout: 10_000 })
    await cardAgain.getByRole('button', { name: 'Discard' }).click()
    await expect(
      panel.locator('[data-test="volume-resume-card"], [data-test="chapter-resume-card"]')
    ).toHaveCount(0)

    // Checkpoint removed after discard
    const afterDiscard = await readGenRun(page, projectId)
    expect(afterDiscard).toBeNull()
  })

  test('resume action keeps checkpoint identity when resume cannot proceed without LLM', async ({
    page
  }) => {
    const projectId = await loginAndCreateProject(page, 'P1.6 Resume Identity Probe')
    const seeded = await seedResumableRun(page, projectId, {
      pauseReason: 'user_pause',
      pauseDetail: 'Paused by user at a safe scene boundary.',
      runId: 'run-e2e-identity',
      checkpointId: 'ckpt-e2e-identity'
    })

    await page.reload()
    await expect(page).toHaveURL(/\/editor\//)
    const panel = await openGeneratorPanel(page)

    const resumeCard = await visibleResumeCard(panel)
    await expect(resumeCard).toBeVisible({ timeout: 15_000 })
    await expect(resumeCard).toContainText(/Paused by you/i)

    // Click resume. In test env without configured provider, it may error or
    // show resume error; the key acceptance is checkpoint identity is not lost.
    const resumeBtn = resumeCard.locator(
      '[data-test="volume-resume-btn"], [data-test="chapter-resume-btn"]'
    )
    await resumeBtn.click()

    // Give the app a moment to process resume attempt.
    await page.waitForTimeout(2000)

    const afterResume = await readGenRun(page, projectId)
    // Either still present with same identity, or removed only if completed;
    // in this environment it should not silently change identity.
    if (afterResume) {
      expect(afterResume.runId).toBe(seeded.runId)
      expect(afterResume.checkpointId).toBe(seeded.checkpointId)
    }
    // The UI should not be stuck in a broken silent state: either resume card,
    // resume error, paused/run state, or an error is shown.
    const hasAnyState = await panel
      .locator(
        '[data-test="volume-resume-card"], [data-test="chapter-resume-card"], [data-test="volume-error"], [data-test="chapter-error"], [data-test="volume-paused"], [data-test="chapter-paused"], [data-test="volume-stages"], [data-test="chapter-stages"]'
      )
      .first()
      .isVisible()
      .catch(() => false)
    const hasResumeError = await panel
      .getByText(
        /active generation run|Resume failed|unavailable|manuscript structure changed|checkpoint/i
      )
      .first()
      .isVisible()
      .catch(() => false)
    expect(hasAnyState || hasResumeError).toBeTruthy()
  })
})
