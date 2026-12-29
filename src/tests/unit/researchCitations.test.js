import { describe, it, expect } from 'vitest'
import { buildRagCitations, parseResearchCitations } from '@/services/ragCitationInjector'

describe('research citation provenance (P4.7)', () => {
  it('extracts explicit inferred provenance refs from a generation citation block', () => {
    const block = buildRagCitations([
      {
        id: 'c1',
        documentId: 'doc-a',
        documentTitle: 'Harbour Notes',
        heading: 'Tariffs',
        text: 'Harbour tariffs were paid in salt.'
      },
      {
        id: 'c2',
        documentId: 'doc-b',
        documentTitle: 'Manifest Ledger',
        text: 'The manifest listed nine crates.'
      }
    ])
    const refs = parseResearchCitations(block)
    expect(refs).toHaveLength(2)
    expect(refs[0]).toMatchObject({
      sourceKind: 'research_document',
      sourceId: null,
      locationLabel: 'Harbour Notes',
      inferred: true,
      evidenceStatus: 'inferred'
    })
    expect(refs[0].quote).toContain('Harbour tariffs were paid in salt.')
    expect(refs[0].inferenceReason).toMatch(/document id|title/i)
    expect(refs[1].locationLabel).toBe('Manifest Ledger')
  })

  it('returns nothing for empty or uncited context', () => {
    expect(parseResearchCitations('')).toEqual([])
    expect(parseResearchCitations(null)).toEqual([])
    expect(parseResearchCitations('plain continuity context')).toEqual([])
  })
})
