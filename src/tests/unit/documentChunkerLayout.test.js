import { describe, it, expect, vi, beforeEach } from 'vitest'

const { getEmbeddings } = vi.hoisted(() => ({
  getEmbeddings: vi.fn(async (inputs) => ({
    vectors: inputs.map(() => [1, 0, 0])
  }))
}))

vi.mock('@/services/embeddingService', () => ({
  getEmbeddings
}))

import { parsePdfLayout, PDF_LAYOUT_PARSER_VERSION } from '@/services/pdfLayout'
import { chunkDocument } from '@/services/documentChunker'

function item(str, x, y, options = {}) {
  const height = options.height ?? 10
  const width = options.width ?? 200
  return {
    str,
    dir: 'ltr',
    width,
    height,
    transform: [height, 0, 0, height, x, y],
    fontName: 'Helvetica',
    hasEOL: false
  }
}

function academicLayout() {
  return parsePdfLayout(
    [
      {
        page: 1,
        width: 600,
        height: 800,
        items: [
          item('1 Introduction', 50, 700, { height: 16 }),
          item('First body sentence about the method.', 50, 680),
          item('Second body sentence about the results.', 50, 666)
        ]
      },
      {
        page: 2,
        width: 600,
        height: 800,
        items: [
          item('2 Methods', 50, 700, { height: 16 }),
          item('Methods body sentence on page two.', 50, 680)
        ]
      }
    ],
    { preset: 'academic' }
  )
}

beforeEach(() => {
  getEmbeddings.mockClear()
})

describe('chunkDocument layout path', () => {
  it('attaches page and section provenance from layout blocks', async () => {
    const layout = academicLayout()
    const chunks = await chunkDocument(layout.text, { layout, fastMode: true })

    expect(chunks.length).toBeGreaterThanOrEqual(2)
    const intro = chunks.find((c) => c.text.includes('First body sentence'))
    const methods = chunks.find((c) => c.text.includes('Methods body sentence'))

    expect(intro).toBeTruthy()
    expect(intro.pageStart).toBe(1)
    expect(intro.pageEnd).toBe(1)
    expect(intro.section).toBe('1 Introduction')
    expect(intro.heading).toBe('1 Introduction')

    expect(methods).toBeTruthy()
    expect(methods.pageStart).toBe(2)
    expect(methods.pageEnd).toBe(2)
    expect(methods.section).toBe('2 Methods')
    expect(methods.heading).toBe('2 Methods')

    expect(chunks.layout).toEqual({
      preset: 'academic',
      resolvedPreset: 'academic',
      parserVersion: PDF_LAYOUT_PARSER_VERSION,
      usedLayout: true,
      lowConfidence: false,
      warnings: []
    })
  })

  it('records a page range when one chunk spans a page break', async () => {
    const layout = parsePdfLayout(
      [
        {
          page: 1,
          width: 600,
          height: 800,
          items: [
            item('Research Notes', 50, 700, { height: 16 }),
            item('Body starts on page one.', 50, 680)
          ]
        },
        {
          page: 2,
          width: 600,
          height: 800,
          items: [item('Body finishes on page two.', 50, 700)]
        }
      ],
      { preset: 'general' }
    )

    const chunks = await chunkDocument(layout.text, {
      layout,
      fastMode: true,
      maxChunkSize: 1500
    })
    const chunk = chunks.find((c) => c.text.includes('page one'))

    expect(chunk).toBeTruthy()
    expect(chunk.pageStart).toBe(1)
    expect(chunk.pageEnd).toBe(2)
    expect(chunk.section).toBe('Research Notes')
  })

  it('keeps the semantic chunker, size metadata and tags on the layout path', async () => {
    const layout = academicLayout()
    const chunks = await chunkDocument(layout.text, { layout, fastMode: false })

    expect(getEmbeddings).toHaveBeenCalled()
    expect(chunks.length).toBeGreaterThan(0)
    for (const chunk of chunks) {
      expect(chunk.sentenceCount).toBeGreaterThan(0)
      expect(chunk.charCount).toBe(chunk.text.length)
      expect(chunk.tokenEstimate).toBe(Math.ceil(chunk.text.length / 4))
      expect(Array.isArray(chunk.tags)).toBe(true)
    }
    expect(Array.isArray(chunks.documentTags)).toBe(true)
  })

  it('falls back to the existing chunker with warnings for the plain preset', async () => {
    const layout = parsePdfLayout(
      [
        {
          page: 1,
          width: 600,
          height: 800,
          items: [
            item('Heading text here', 50, 700, { height: 16 }),
            item('Plain body sentence.', 50, 680)
          ]
        }
      ],
      { preset: 'plain' }
    )

    const chunks = await chunkDocument(layout.text, { layout, fastMode: true })

    expect(chunks.layout.usedLayout).toBe(false)
    expect(chunks.layout.preset).toBe('plain')
    expect(chunks.layout.resolvedPreset).toBe('plain')
    expect(chunks.layout.warnings.length).toBeGreaterThan(0)
    expect(chunks.layout.warnings.join(' ')).toMatch(/plain|layout|provenance/i)
    for (const chunk of chunks) {
      expect(chunk.pageStart).toBeUndefined()
      expect(chunk.section).toBeUndefined()
    }
  })

  it('falls back with a warning when layout geometry is low confidence', async () => {
    const layout = parsePdfLayout(
      [
        {
          page: 1,
          width: 600,
          height: 800,
          items: [item('Same place one.', 50, 700), item('Same place two.', 50, 700)]
        }
      ],
      { preset: 'auto' }
    )
    expect(layout.lowConfidence).toBe(true)

    const chunks = await chunkDocument(layout.text, { layout, fastMode: true })

    expect(chunks.layout.usedLayout).toBe(false)
    expect(chunks.layout.lowConfidence).toBe(true)
    expect(chunks.layout.warnings.join(' ')).toMatch(/position|geometry|layout/i)
    for (const chunk of chunks) {
      expect(chunk.pageStart).toBeUndefined()
    }
  })

  it('falls back with a warning when the source text does not match the layout', async () => {
    const layout = academicLayout()
    const chunks = await chunkDocument('Unrelated source text.', { layout, fastMode: true })

    expect(chunks.layout.usedLayout).toBe(false)
    expect(chunks.layout.warnings.join(' ')).toMatch(/match|source text|layout/i)
    expect(chunks.map((c) => c.text).join(' ')).toContain('Unrelated source text.')
    for (const chunk of chunks) {
      expect(chunk.pageStart).toBeUndefined()
    }
  })

  it('leaves plain chunking unchanged when no layout is supplied', async () => {
    const chunks = await chunkDocument('One sentence. Two sentence.', { fastMode: true })

    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks.layout).toBeUndefined()
    expect(chunks[0].pageStart).toBeUndefined()
  })
})
