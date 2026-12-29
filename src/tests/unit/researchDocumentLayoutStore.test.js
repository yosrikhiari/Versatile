import { describe, it, expect, beforeEach } from 'vitest'
import { db } from '@/services/db-core'
import {
  saveResearchDocumentLayout,
  getResearchDocumentLayout,
  resolveResearchDocumentLayout,
  deleteResearchDocument
} from '@/services/researchDb'
import { removeKnowledgeDocument } from '@/services/knowledgeBase'
import { parsePdfLayout, PDF_LAYOUT_PARSER_VERSION } from '@/services/pdfLayout'
import { hashContent } from '@/services/generation/sceneDigest'

function academicPages() {
  return [
    {
      page: 1,
      width: 600,
      height: 800,
      items: [
        {
          str: 'A Study of Harbours',
          width: 300,
          height: 22,
          transform: [22, 0, 0, 22, 150, 760]
        },
        {
          str: 'Introduction',
          width: 120,
          height: 16,
          transform: [16, 0, 0, 16, 50, 720]
        },
        {
          str: 'Left column prose about tides and ropes.',
          width: 220,
          height: 10,
          transform: [10, 0, 0, 10, 50, 690]
        },
        {
          str: 'Right column prose about gulls and boats.',
          width: 220,
          height: 10,
          transform: [10, 0, 0, 10, 330, 690]
        }
      ]
    }
  ]
}

async function seedLayout(projectId = 'p1') {
  const layout = parsePdfLayout(academicPages(), { preset: 'academic' })
  const documentId = await db.researchDocuments.add({
    projectId,
    fileName: 'harbour.pdf',
    fileType: 'pdf',
    text: layout.text,
    importedAt: Date.now()
  })
  const row = await saveResearchDocumentLayout({
    documentId,
    projectId,
    text: layout.text,
    layout
  })
  return { documentId, layout, row }
}

beforeEach(async () => {
  await Promise.all([
    db.researchDocuments.clear(),
    db.researchChunks.clear(),
    db.researchDocumentLayouts.clear(),
    db.knowledgeJobs.clear()
  ])
})

describe('researchDocumentLayouts storage (schema v67)', () => {
  it('stores compact layout metadata without duplicating document text', async () => {
    const { documentId, layout, row } = await seedLayout()

    expect(row.documentId).toBe(documentId)
    expect(row.projectId).toBe('p1')
    expect(row.textHash).toBe(hashContent(layout.text))
    expect(row.parserVersion).toBe(PDF_LAYOUT_PARSER_VERSION)
    expect(row.preset).toBe('academic')
    expect(row.resolvedPreset).toBe('academic')
    expect(row.usedLayout).toBe(true)
    expect(row.lowConfidence).toBe(false)
    expect(row.warnings).toEqual([])
    expect(row.pageCount).toBe(layout.pageCount)
    expect(row.blocks).toEqual(layout.blocks)
    expect(row.createdAt).toEqual(expect.any(Number))
    expect(row).not.toHaveProperty('text')

    const stored = await getResearchDocumentLayout(documentId)
    expect(stored).toEqual(row)
  })

  it('resolves a stored layout only for matching text and parser version', async () => {
    const { documentId, layout, row } = await seedLayout()

    const restored = resolveResearchDocumentLayout(row, layout.text)
    expect(restored).toEqual({
      ...layout,
      text: layout.text
    })

    expect(resolveResearchDocumentLayout(row, 'different text')).toBeNull()
    expect(
      resolveResearchDocumentLayout(
        { ...row, parserVersion: PDF_LAYOUT_PARSER_VERSION + 1 },
        layout.text
      )
    ).toBeNull()
    expect(resolveResearchDocumentLayout(null, layout.text)).toBeNull()

    // The resolved blocks index into the stored document text.
    const lastBlock = restored.blocks.at(-1)
    expect(layout.text.slice(lastBlock.start, lastBlock.end)).toContain('Right column')
    expect(await getResearchDocumentLayout(documentId)).toBeTruthy()
  })

  it('clears the layout when a research document is deleted', async () => {
    const { documentId } = await seedLayout()
    await deleteResearchDocument(documentId)
    expect(await db.researchDocuments.get(documentId)).toBeUndefined()
    expect(await getResearchDocumentLayout(documentId)).toBeUndefined()
  })

  it('clears the layout when a knowledge document is removed', async () => {
    const { documentId } = await seedLayout('p2')
    await removeKnowledgeDocument(documentId)
    expect(await db.researchDocuments.get(documentId)).toBeUndefined()
    expect(await getResearchDocumentLayout(documentId)).toBeUndefined()
  })
})
