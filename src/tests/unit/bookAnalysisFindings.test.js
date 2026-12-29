import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { db } from '@/services/db-core'
import { buildBookAnalysisFindings } from '@/services/import/bookAnalysisFindings'
import { recordEvidenceFindingsBatch } from '@/services/analysisEvidence'

function sceneHtml() {
  return '<p>Ethan searched the barn. The map was cold in his hand.</p>'
}

describe('book analysis findings (P3.2)', () => {
  beforeEach(async () => {
    await db.open()
    await Promise.all([db.analysisFindings.clear(), db.subsections.clear(), db.sections.clear()])
  })

  it('anchors character/place quotes as resolved, keeps facts inferred and aliases unresolved', async () => {
    const projectId = 'p1'
    const now = new Date().toISOString()
    const sectionId = await db.sections.add({
      projectId,
      title: 'Chapter 1',
      order: 0,
      createdAt: now,
      updatedAt: now
    })
    const subsectionId = await db.subsections.add({
      projectId,
      sectionId,
      title: 'The Barn',
      order: 0,
      content: sceneHtml(),
      createdAt: now,
      updatedAt: now
    })
    const secondSubsectionId = await db.subsections.add({
      projectId,
      sectionId,
      title: 'Missing Name Scene',
      order: 1,
      content: '<p>A stranger waited outside.</p>',
      createdAt: now,
      updatedAt: now
    })
    const scenes = [
      {
        subsectionId,
        title: 'The Barn',
        chapterTitle: 'Chapter 1',
        html: sceneHtml()
      },
      {
        subsectionId: secondSubsectionId,
        title: 'Missing Name Scene',
        chapterTitle: 'Chapter 2',
        html: '<p>A stranger waited outside.</p>'
      }
    ]
    const extractions = [
      {
        summary: 'Ethan searches.',
        pov: 'Ethan',
        location: 'Barn',
        characters: [{ name: 'Ethan', role: 'protagonist', description: 'searching' }],
        places: [{ name: 'Barn', type: 'building', description: 'cold' }],
        keyFacts: ['The map is cold.'],
        relationships: []
      },
      {
        summary: 'A stranger waits.',
        pov: '',
        location: '',
        characters: [{ name: 'Ghost', role: 'unknown', description: '' }],
        places: [],
        keyFacts: [],
        relationships: []
      }
    ]
    const inputs = buildBookAnalysisFindings({
      projectId,
      runId: 'book-run-1',
      scenes,
      extractions,
      canonical: new Map([
        ['Ethan', 'Ethan Frome'],
        ['Ghost', 'Ghost']
      ]),
      ambiguous: [{ name: 'Mrs. Frome', candidates: ['Ethan Frome', 'Zeena Frome'] }]
    })

    const recorded = await recordEvidenceFindingsBatch(inputs)
    const byKind = (kind) => recorded.filter((f) => f.kind === kind)
    const character = byKind('book_analysis_character').find((f) =>
      f.summary.includes('Ethan Frome')
    )
    expect(character?.evidenceStatus).toBe('resolved')
    expect(character?.provenance[0].quote).toContain('Ethan searched the barn.')
    expect(character?.provenance[0].offsets?.start).toBe(0)
    expect(character?.provenance[0].offsets?.end).toBeGreaterThan(0)

    const missingName = byKind('book_analysis_character').find((f) => f.summary.includes('Ghost'))
    expect(missingName?.evidenceStatus).toBe('inferred')
    expect(missingName?.provenance[0].inferenceReason).toMatch(/not found verbatim/i)

    expect(byKind('book_analysis_place')[0].evidenceStatus).toBe('resolved')
    expect(byKind('book_analysis_key_fact')[0].evidenceStatus).toBe('inferred')
    expect(byKind('book_analysis_key_fact')[0].provenance[0].inferenceReason).toMatch(/verify/i)
    expect(byKind('book_analysis_unresolved_alias')[0].evidenceStatus).toBe('unresolved')
    expect(byKind('book_analysis_unresolved_alias')[0].summary).toContain('Mrs. Frome')

    const stored = await db.analysisFindings.where('projectId').equals('p1').toArray()
    expect(stored).toHaveLength(recorded.length)
    expect(stored.every((row) => row.runId === 'book-run-1')).toBe(true)
  })
})
