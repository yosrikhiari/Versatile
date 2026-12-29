import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db } from '@/services/db-core'
import { hashContent } from '@/services/generation/sceneDigest'
import { stripHtmlBlock } from '@/utils/textUtils'
import {
  combineEvidenceStatus,
  createAnalysisRun,
  createEvidenceLedger,
  deriveEvidenceStatus,
  finishAnalysisRun,
  listAnalysisRuns,
  listEvidenceFindings,
  recordEvidenceFinding,
  resolveProvenance
} from '@/services/analysisEvidence'

async function seedScene(projectId, html) {
  const now = new Date().toISOString()
  const sectionId = await db.sections.add({
    projectId,
    title: 'Chapter 1',
    order: 0,
    status: 'generated',
    content: '',
    wordCount: 0,
    createdAt: now,
    updatedAt: now
  })
  const subsectionId = await db.subsections.add({
    projectId,
    sectionId,
    title: 'Scene 1',
    order: 0,
    content: html,
    wordCount: 0,
    contentStatus: 'generated',
    createdAt: now,
    updatedAt: now
  })
  return { sectionId, subsectionId }
}

describe('analysis evidence (P3.1)', () => {
  beforeEach(async () => {
    await db.open()
    await Promise.all([
      db.analysisRuns.clear(),
      db.analysisFindings.clear(),
      db.sections.clear(),
      db.subsections.clear()
    ])
  })

  it('resolves provenance refs explicitly and never drops unknown/missing sources', async () => {
    const { subsectionId } = await seedScene(
      'p1',
      '<p>Ethan searched the barn. The map was cold.</p>'
    )
    const text = stripHtmlBlock('<p>Ethan searched the barn. The map was cold.</p>')
    const hash = hashContent(text)

    const resolved = await resolveProvenance({
      sourceKind: 'scene',
      sourceId: subsectionId,
      projectId: 'p1',
      locationLabel: 'Chapter 1 / Scene 1',
      quote: 'The map was cold.',
      sourceHash: hash
    })
    expect(resolved.evidenceStatus).toBe('resolved')
    expect(resolved.inferred).toBe(false)
    expect(resolved.offsets).toEqual({
      start: text.indexOf('The map was cold.'),
      end: text.indexOf('The map was cold.') + 'The map was cold.'.length
    })
    expect(resolved.sourceHash).toBe(hash)

    const missingQuote = await resolveProvenance({
      sourceKind: 'scene',
      sourceId: subsectionId,
      projectId: 'p1',
      quote: 'not in the scene'
    })
    expect(missingQuote.evidenceStatus).toBe('unresolved')
    expect(missingQuote.inferenceReason).toMatch(/not found/i)

    const staleHash = await resolveProvenance({
      sourceKind: 'scene',
      sourceId: subsectionId,
      projectId: 'p1',
      sourceHash: 'stale-hash'
    })
    expect(staleHash.evidenceStatus).toBe('unresolved')
    expect(staleHash.inferenceReason).toMatch(/hash mismatch/i)

    const inferred = await resolveProvenance({
      sourceKind: 'scene',
      sourceId: subsectionId,
      projectId: 'p1',
      inferred: true,
      inferenceReason: 'model-extracted claim'
    })
    expect(inferred.evidenceStatus).toBe('inferred')
    expect(inferred.inferenceReason).toBe('model-extracted claim')

    const missing = await resolveProvenance({
      sourceKind: 'scene',
      sourceId: 999999,
      projectId: 'p1'
    })
    expect(missing.evidenceStatus).toBe('unresolved')
    expect(missing.inferenceReason).toMatch(/not found/i)

    const unknown = await resolveProvenance({ sourceKind: 'unknown', projectId: 'p1' })
    expect(unknown.evidenceStatus).toBe('unresolved')
    expect(unknown.sourceKind).toBe('unknown')
  })

  it('records findings with explicit statuses, provenance labels and filtering', async () => {
    const { subsectionId } = await seedScene('p1', '<p>Ethan searched the barn.</p>')
    const resolved = await recordEvidenceFinding({
      projectId: 'p1',
      runId: 'run-1',
      kind: 'character_appears',
      summary: 'Ethan appears in Chapter 1 / Scene 1',
      provenance: [
        {
          sourceKind: 'scene',
          sourceId: subsectionId,
          projectId: 'p1',
          quote: 'Ethan searched the barn.'
        }
      ]
    })
    expect(resolved.evidenceStatus).toBe('resolved')
    expect(resolved.provenance[0].evidenceStatus).toBe('resolved')

    const inferred = await recordEvidenceFinding({
      projectId: 'p1',
      runId: 'run-1',
      kind: 'key_fact',
      summary: 'Ethan is looking for a map.',
      provenance: [
        {
          sourceKind: 'scene',
          sourceId: subsectionId,
          projectId: 'p1',
          inferred: true,
          inferenceReason: 'model-extracted fact without a verbatim quote'
        }
      ]
    })
    expect(inferred.evidenceStatus).toBe('inferred')

    const unresolved = await recordEvidenceFinding({
      projectId: 'p1',
      runId: 'run-1',
      kind: 'unresolved_alias',
      summary: 'Ambiguous name "E"',
      provenance: [{ sourceKind: 'unknown', projectId: 'p1', inferred: true }]
    })
    expect(unresolved.evidenceStatus).toBe('unresolved')

    // A claim cannot be upgraded above its provenance.
    const downgraded = await recordEvidenceFinding({
      projectId: 'p1',
      runId: 'run-1',
      kind: 'key_fact',
      summary: 'Claimed resolved without a resolved source.',
      evidenceStatus: 'resolved',
      provenance: [{ sourceKind: 'unknown', projectId: 'p1' }]
    })
    expect(downgraded.evidenceStatus).toBe('unresolved')
    expect(combineEvidenceStatus('resolved', 'inferred')).toBe('inferred')
    expect(deriveEvidenceStatus([])).toBe('unresolved')

    const all = await listEvidenceFindings('p1')
    expect(all).toHaveLength(4)
    const resolvedOnly = await listEvidenceFindings('p1', { evidenceStatus: 'resolved' })
    expect(resolvedOnly).toHaveLength(1)
    expect(resolvedOnly[0].summary).toContain('Ethan appears')
    expect((await listEvidenceFindings('p1', { evidenceStatus: 'unresolved' })).length).toBe(2)
    expect((await listEvidenceFindings('p1', { runId: 'run-1' })).length).toBe(4)
    expect(await listEvidenceFindings('other')).toEqual([])

    const ledger = createEvidenceLedger()
    await ledger.recordFinding({
      projectId: 'p1',
      runId: 'run-2',
      kind: 'manual',
      summary: 'Ledger API finding',
      evidenceStatus: 'inferred',
      provenance: [{ sourceKind: 'unknown', inferred: true }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    })
    expect(await ledger.listFindings('p1')).toHaveLength(5)
    expect((await ledger.resolveProvenance({ sourceKind: 'unknown' })).evidenceStatus).toBe(
      'unresolved'
    )
  })

  it('tracks analysis runs with status and summary', async () => {
    const run = await createAnalysisRun({ projectId: 'p1', kind: 'book_analysis', runId: 'run-a' })
    expect(run.id).toBeTruthy()
    expect(run.status).toBe('running')
    const done = await finishAnalysisRun('run-a', {
      status: 'completed',
      summary: { findings: 3 }
    })
    expect(done?.status).toBe('completed')
    expect(done?.finishedAt).toBeTruthy()
    const runs = await listAnalysisRuns('p1')
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ runId: 'run-a', status: 'completed', summary: { findings: 3 } })
    expect(await finishAnalysisRun('missing-run', { status: 'failed' })).toBeUndefined()
  })

  it('writes analysis-run telemetry to the generation ledger', async () => {
    await db.generationCallLedger.clear()
    const run = await createAnalysisRun({ projectId: 'p1', kind: 'book_analysis', runId: 'run-t' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await finishAnalysisRun(run.runId, { status: 'completed', summary: { findings: 2 } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const rows = await db.generationCallLedger.where('runId').equals('run-t').toArray()
    expect(rows.map((r) => r.status)).toEqual(['started', 'succeeded'])
    expect(rows.every((r) => r.feature === 'book_analysis' && r.step === 'analysis-run')).toBe(true)
    expect(rows.every((r) => r.tokensState === 'not_applicable')).toBe(true)
  })
})
