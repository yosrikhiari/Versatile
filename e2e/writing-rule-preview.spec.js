import { test, expect } from '@playwright/test'

/**
 * P2.4 E2E smoke: Writing Rules preview sandbox.
 *
 * Seeds a local rule pack/rule in IndexedDB, opens the Writing Rules panel,
 * runs preview on sample text, and verifies deterministic findings + LLM-judge
 * "not run" labeling. No manuscript writes.
 */

async function loginAndCreateProject(page, name = 'P2.4 Writing Rules Probe') {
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

async function seedWritingRules(page, projectId) {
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
    const db = await openDb()
    const tx = db.transaction(['writingRulePacks', 'writingRules', 'voiceExamples'], 'readwrite')
    const packs = tx.objectStore('writingRulePacks')
    const rules = tx.objectStore('writingRules')
    const examples = tx.objectStore('voiceExamples')
    for (const s of [packs, rules, examples]) {
      try {
        s.clear()
      } catch {
        /* ignore */
      }
    }
    const now = new Date().toISOString()
    const packId = await new Promise((resolve, reject) => {
      const req = packs.add({
        name: 'Project style',
        description: 'E2E probe',
        scope: 'project',
        projectId: pid,
        styleAssetId: null,
        enabled: true,
        precedence: 10,
        version: 1,
        provenance: null,
        createdAt: now,
        updatedAt: now
      })
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    rules.add({
      packId,
      kind: 'expression_constraint',
      mode: 'deterministic',
      severity: 'warn',
      enabled: true,
      key: 'no_vague_summary',
      label: 'No vague summary',
      rationale: 'Prefer concrete detail.',
      instruction: 'Avoid vague summary phrasing.',
      examples: [],
      checkConfig: { pattern: '\\b(somehow|in the end everything)\\b', flags: 'i' },
      provenance: null,
      createdAt: now,
      updatedAt: now
    })
    rules.add({
      packId,
      kind: 'style',
      mode: 'llm_judge',
      severity: 'warn',
      enabled: true,
      key: 'tone_consistency',
      label: 'Tone consistency',
      rationale: 'Keep tone aligned.',
      instruction: 'Keep voice consistent.',
      examples: [],
      checkConfig: {},
      provenance: null,
      createdAt: now,
      updatedAt: now
    })
    examples.add({
      packId,
      projectId: pid,
      styleAssetId: null,
      scope: 'project',
      label: 'Concrete detail',
      text: 'The kettle clicked off. Mina waited.',
      rationale: '',
      enabled: true,
      budgetTokens: 20,
      provenance: null,
      createdAt: now,
      updatedAt: now
    })
    await txDone(tx)
    db.close()
    return { packId }
  }, projectId)
}

test.describe('Writing Rules preview sandbox (P2.4)', () => {
  test('previews deterministic findings and labels LLM judge as not run', async ({ page }) => {
    const projectId = await loginAndCreateProject(page)
    await seedWritingRules(page, projectId)

    await page.reload()
    await expect(page).toHaveURL(/\/editor\//)

    await page.getByRole('button', { name: 'Writing Rules', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Writing rules' })).toBeVisible()
    await expect(
      page.getByText('Preview only. This does not save manuscript content or apply edits.')
    ).toBeVisible()

    const sample = page.getByLabel('Sample text')
    await sample.fill('Somehow everything worked out in the end everything was fine.')
    await page.getByRole('button', { name: 'Run preview', exact: true }).first().click()

    await expect(page.getByText('1 active packs')).toBeVisible()
    await expect(page.getByText('2 rules')).toBeVisible()
    await expect(page.getByText('1 deterministic')).toBeVisible()
    await expect(page.getByText('1 LLM judge')).toBeVisible()
    await expect(page.getByText('No vague summary')).toBeVisible()
    await expect(page.getByText('deterministic', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('Tone consistency (LLM judge not run in preview)')).toBeVisible()
    await expect(page.getByText('not run', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('Rule: no_vague_summary')).toBeVisible()
    await expect(page.getByText('Sample (before)')).toBeVisible()
    await expect(page.getByText('Compiled prompt constraints')).toBeVisible()
  })
})
