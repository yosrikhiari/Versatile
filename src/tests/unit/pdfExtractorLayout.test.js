import { describe, it, expect, vi, beforeEach } from 'vitest'

const { getDocument } = vi.hoisted(() => ({
  getDocument: vi.fn()
}))

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument
}))

import { extractFileText, extractPdfText } from '@/services/pdfExtractorService'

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

function mockPdf(pages) {
  return {
    numPages: pages.length,
    getPage: vi.fn(async (pageNumber) => {
      const page = pages[pageNumber - 1]
      return {
        getViewport: () => ({ width: page.width ?? 600, height: page.height ?? 800 }),
        getTextContent: async () => ({ items: page.items })
      }
    })
  }
}

function pdfFile(name = 'paper.pdf') {
  return {
    name,
    arrayBuffer: async () => new ArrayBuffer(0),
    text: async () => ''
  }
}

describe('pdfExtractorService layout wiring', () => {
  beforeEach(() => {
    getDocument.mockReset()
  })

  it('collects page geometry, runs the layout parser and reports provenance blocks', async () => {
    getDocument.mockReturnValue({
      promise: Promise.resolve(
        mockPdf([
          {
            items: [
              item('Right first sentence.', 330, 700),
              item('Left second sentence.', 50, 686),
              item('Left first sentence.', 50, 700),
              item('Right second sentence.', 330, 686)
            ]
          }
        ])
      )
    })

    const result = await extractPdfText(pdfFile(), () => {}, { preset: 'general' })

    expect(result.isScanned).toBe(false)
    expect(result.layout).toBeDefined()
    expect(result.layout.usedLayout).toBe(true)
    expect(result.layout.resolvedPreset).toBe('general')
    expect(result.layout.blocks.length).toBeGreaterThan(0)
    expect(result.layout.blocks.every((b) => b.page === 1)).toBe(true)
    expect(result.text.indexOf('Left first')).toBeLessThan(result.text.indexOf('Left second'))
    expect(result.text.indexOf('Left second')).toBeLessThan(result.text.indexOf('Right first'))
  })

  it('returns the plain preset in extraction order with usedLayout false', async () => {
    getDocument.mockReturnValue({
      promise: Promise.resolve(
        mockPdf([
          {
            items: [
              item('Right first sentence.', 330, 700),
              item('Left second sentence.', 50, 686),
              item('Left first sentence.', 50, 700),
              item('Right second sentence.', 330, 686)
            ]
          }
        ])
      )
    })

    const result = await extractFileText(pdfFile(), () => {}, { preset: 'plain' })

    expect(result.layout).toBeDefined()
    expect(result.layout.usedLayout).toBe(false)
    expect(result.layout.resolvedPreset).toBe('plain')
    expect(result.layout.blocks).toEqual([])
    expect(result.text).toBe(
      'Right first sentence. Left second sentence. Left first sentence. Right second sentence.'
    )
  })

  it('falls back with a warning when text item geometry is missing', async () => {
    getDocument.mockReturnValue({
      promise: Promise.resolve(
        mockPdf([
          {
            items: [{ str: 'Second text item.' }, { str: 'First text item.' }]
          }
        ])
      )
    })

    const result = await extractFileText(pdfFile(), () => {}, { preset: 'general' })

    expect(result.layout.lowConfidence).toBe(true)
    expect(result.layout.usedLayout).toBe(false)
    expect(result.layout.warnings).toHaveLength(1)
    expect(result.layout.warnings[0]).toMatch(/position|geometry|layout/i)
    expect(result.text).toBe('Second text item. First text item.')
  })

  it('keeps non-PDF extraction unchanged and returns no layout', async () => {
    const file = { name: 'notes.txt', text: async () => 'Plain notes.' }

    const result = await extractFileText(file)

    expect(result).toEqual({ text: 'Plain notes.', isScanned: false, fileName: 'notes.txt' })
    expect(getDocument).not.toHaveBeenCalled()
  })
})
