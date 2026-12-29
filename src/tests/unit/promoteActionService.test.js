import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db } from '@/services/db-core'
import { createProject } from '@/services/db-projects'
import { addCharacter } from '@/services/db-entities'
import {
  applyPromote,
  cancelPromoteDraft,
  getPromoteDraft,
  listPromoteDrafts,
  previewPromote
} from '@/services/promoteActionService'

const resolvedRef = {
  sourceKind: 'scene',
  sourceId: 1,
  projectId: 'p1'
}
describe('promote actions (P3.4)', () => {
  beforeEach(async () => {
    await db.open()
    await Promise.all([
      db.projects.clear(),
      db.manuscripts.clear(),
      db.voiceExamples.clear(),
      db.researchDocuments.clear(),
      db.characters.clear(),
      db.locations.clear(),
      db.plotThreads.clear(),
      db.promoteDrafts.clear(),
      db.subsections.clear()
    ])
  })

  it('previews a draft without mutating targets, applies idempotently, and records appliedId', async () => {
    const projectId = await createProject('Promote test', 'Literary', '')
    const now = new Date().toISOString()
    await db.subsections.add({
      id: 1,
      projectId,
      sectionId: 1,
      title: 'Scene 1',
      content: '<p>The lock clicked shut.</p>',
      order: 0,
      createdAt: now,
      updatedAt: now
    })
    const payload = {
      label: 'Terse dialogue',
      text: '"Go," she said.',
      rationale: 'Matches the voice'
    }
    const draft = await previewPromote({
      projectId,
      sourceKind: 'voice_eval',
      sourceId: 'sample-1',
      targetKind: 'style_candidate',
      payload,
      provenance: [resolvedRef]
    })
    expect(draft.id).toBeTruthy()
    expect(draft.status).toBe('draft')
    expect(draft.evidenceStatus).toBe('resolved')
    expect(draft.provenance[0].evidenceStatus).toBe('resolved')
    expect(await db.voiceExamples.count()).toBe(0)

    const applied = await applyPromote(draft)
    expect(applied.status).toBe('applied')
    expect(applied.appliedId).toBeTruthy()
    expect(await db.voiceExamples.count()).toBe(1)
    const stored = await getPromoteDraft(draft.id)
    expect(stored?.status).toBe('applied')
    expect(stored?.appliedId).toBe(applied.appliedId)

    const again = await applyPromote(draft)
    expect(again).toMatchObject({ status: 'applied', appliedId: applied.appliedId })
    expect(await db.voiceExamples.count()).toBe(1)

    // A second draft with the same applyKey is idempotent too.
    const duplicate = await previewPromote({
      projectId,
      sourceKind: 'voice_eval',
      sourceId: 'sample-1',
      targetKind: 'style_candidate',
      payload,
      provenance: [resolvedRef]
    })
    expect(duplicate.applyKey).toBe(draft.applyKey)
    const duplicateApplied = await applyPromote(duplicate)
    expect(duplicateApplied.status).toBe('applied')
    expect(duplicateApplied.appliedId).toBe(applied.appliedId)
    expect(await db.voiceExamples.count()).toBe(1)
  })

  it('blocks auto-apply for inferred/unresolved evidence unless explicitly reviewed', async () => {
    const projectId = await createProject('Inferred evidence test', 'Literary', '')
    const draft = await previewPromote({
      projectId,
      sourceKind: 'analysis',
      sourceId: 'finding-1',
      targetKind: 'kb_document',
      payload: { title: 'Motif notes', text: 'The map is both burden and promise.' },
      provenance: [
        {
          sourceKind: 'book',
          sourceId: projectId,
          projectId,
          inferred: true,
          inferenceReason: 'model inference'
        }
      ]
    })
    expect(draft.evidenceStatus).toBe('inferred')
    const blocked = await applyPromote(draft)
    expect(blocked.status).toBe('conflict')
    expect(blocked.message).toMatch(/explicit review/i)
    expect(await db.researchDocuments.count()).toBe(0)

    const reviewed = await applyPromote(draft, { reviewed: true })
    expect(reviewed.status).toBe('applied')
    expect(reviewed.appliedId).toBeTruthy()
    expect(await db.researchDocuments.count()).toBe(1)
  })

  it('blocks target conflicts without silent overwrite and supports cancel', async () => {
    const projectId = await createProject('Conflict test', 'Literary', '')
    await addCharacter(projectId, { name: 'Ethan', role: 'protagonist' })
    const conflict = await previewPromote({
      projectId,
      sourceKind: 'analysis',
      sourceId: 'finding-2',
      targetKind: 'bible_candidate',
      payload: { entityType: 'character', name: 'ethan', role: 'duplicate' },
      provenance: [resolvedRef]
    })
    expect(conflict.status).toBe('conflict')
    expect(conflict.conflicts?.[0]?.reason).toMatch(/already exists/i)
    expect(conflict.conflicts?.[0]?.existingId).toBeTruthy()
    const result = await applyPromote(conflict)
    expect(result.status).toBe('conflict')
    expect(await db.characters.count()).toBe(1)

    const fresh = await previewPromote({
      projectId,
      sourceKind: 'analysis',
      sourceId: 'finding-3',
      targetKind: 'bible_candidate',
      payload: { entityType: 'location', name: 'The Docks', description: 'salt and rust' },
      provenance: [{ sourceKind: 'book', sourceId: projectId, projectId }]
    })
    expect(fresh.status).toBe('draft')
    const cancelled = await cancelPromoteDraft(fresh.id)
    expect(cancelled?.status).toBe('cancelled')
    const afterCancel = await applyPromote(fresh)
    expect(afterCancel.status).toBe('cancelled')
    expect(await db.locations.count()).toBe(0)

    const ok = await previewPromote({
      projectId,
      sourceKind: 'analysis',
      sourceId: 'finding-4',
      targetKind: 'bible_candidate',
      payload: { entityType: 'location', name: 'The Docks', description: 'salt and rust' },
      provenance: [{ sourceKind: 'book', sourceId: projectId, projectId }]
    })
    const applied = await applyPromote(ok)
    expect(applied.status).toBe('applied')
    expect(await db.locations.count()).toBe(1)
    expect((await listPromoteDrafts(projectId)).length).toBeGreaterThanOrEqual(3)
  })
})
