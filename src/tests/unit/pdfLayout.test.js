import { describe, it, expect } from 'vitest'
import { parsePdfLayout } from '@/services/pdfLayout'

function item(str, x, y, options = {}) {
  const height = options.height ?? 10
  const width = options.width ?? 200
  return {
    str,
    dir: 'ltr',
    width,
    height,
    transform: [height, 0, 0, height, x, y],
    fontName: options.fontName ?? 'Helvetica',
    hasEOL: false
  }
}

describe('parsePdfLayout', () => {
  it('orders two-column pages down the left column before the right column', () => {
    const pages = [
      {
        page: 1,
        width: 600,
        height: 800,
        items: [
          item('Right first sentence.', 330, 700),
          item('Left second sentence.', 50, 686),
          item('Right second sentence.', 330, 686),
          item('Left first sentence.', 50, 700)
        ]
      }
    ]

    const layout = parsePdfLayout(pages, { preset: 'general' })

    expect(layout.lowConfidence).toBe(false)
    expect(layout.usedLayout).toBe(true)
    const leftFirst = layout.text.indexOf('Left first')
    const leftSecond = layout.text.indexOf('Left second')
    const rightFirst = layout.text.indexOf('Right first')
    const rightSecond = layout.text.indexOf('Right second')
    expect(leftFirst).toBeGreaterThanOrEqual(0)
    expect(leftFirst).toBeLessThan(leftSecond)
    expect(leftSecond).toBeLessThan(rightFirst)
    expect(rightFirst).toBeLessThan(rightSecond)
    expect(layout.blocks.every((b) => b.page === 1)).toBe(true)
  })

  it('reads full-width headings before columns then each column top-to-bottom', () => {
    const pages = [
      {
        page: 1,
        width: 600,
        height: 800,
        items: [
          item('A Full Width Title', 50, 750, { width: 500, height: 18 }),
          item('Left one.', 50, 700),
          item('Left two.', 50, 686),
          item('Right one.', 330, 700),
          item('Right two.', 330, 686)
        ]
      }
    ]

    const layout = parsePdfLayout(pages, { preset: 'general' })

    expect(layout.text).toBe('A Full Width Title\nLeft one.\nLeft two.\nRight one.\nRight two.')
  })

  it('marks larger-font lines as headings and carries section hints to following blocks', () => {
    const pages = [
      {
        page: 1,
        width: 600,
        height: 800,
        items: [
          item('1 Introduction', 50, 700, { height: 16 }),
          item('Body sentence one.', 50, 680),
          item('Body sentence two.', 50, 666),
          item('2 Methods', 50, 640, { height: 16 }),
          item('Methods body.', 50, 620)
        ]
      }
    ]

    const layout = parsePdfLayout(pages, { preset: 'academic' })

    expect(layout.blocks.map((b) => b.role)).toEqual(['heading', 'body', 'body', 'heading', 'body'])
    expect(layout.blocks[0].headingLevel).toBe(1)
    expect(layout.blocks[0].section).toBe('1 Introduction')
    expect(layout.blocks[1].section).toBe('1 Introduction')
    expect(layout.blocks[2].section).toBe('1 Introduction')
    expect(layout.blocks[3].section).toBe('2 Methods')
    expect(layout.blocks[4].section).toBe('2 Methods')
  })

  it('tags figure and table captions without treating them as headings', () => {
    const pages = [
      {
        page: 1,
        width: 600,
        height: 800,
        items: [
          item('Results', 50, 700, { height: 16 }),
          item('Figure 1. Two-column layout overview.', 50, 680, { height: 10 }),
          item('Body text after caption.', 50, 660),
          item('Table 2: Preset comparison', 50, 640, { height: 10 })
        ]
      }
    ]

    const layout = parsePdfLayout(pages, { preset: 'academic' })

    expect(layout.blocks.map((b) => b.role)).toEqual(['heading', 'caption', 'body', 'caption'])
    expect(layout.blocks[1].section).toBe('Results')
    expect(layout.blocks[3].section).toBe('Results')
  })

  it('keeps extraction order and skips layout for the plain preset', () => {
    const pages = [
      {
        page: 1,
        width: 600,
        height: 800,
        items: [
          item('Right first sentence.', 330, 700),
          item('Left second sentence.', 50, 686),
          item('Left first sentence.', 50, 700),
          item('Right second sentence.', 330, 686)
        ]
      }
    ]

    const layout = parsePdfLayout(pages, { preset: 'plain' })

    expect(layout.usedLayout).toBe(false)
    expect(layout.blocks).toEqual([])
    expect(layout.resolvedPreset).toBe('plain')
    expect(layout.text).toBe(
      'Right first sentence. Left second sentence. Left first sentence. Right second sentence.'
    )
  })

  it('resolves auto to academic when academic signals are present', () => {
    const pages = [
      {
        page: 1,
        width: 600,
        height: 800,
        items: [
          item('Abstract', 50, 740, { height: 16 }),
          item('We present a local parser.', 50, 720),
          item('1 Introduction', 50, 690, { height: 16 }),
          item('Research papers use structured sections.', 50, 670),
          item('Figure 1. Overview of the pipeline.', 50, 650),
          item('References', 50, 620, { height: 16 }),
          item('[1] A cited paper.', 50, 600)
        ]
      }
    ]

    const layout = parsePdfLayout(pages, { preset: 'auto' })

    expect(layout.preset).toBe('auto')
    expect(layout.resolvedPreset).toBe('academic')
    expect(layout.lowConfidence).toBe(false)
    expect(layout.usedLayout).toBe(true)
  })

  it('resolves auto to general for an ordinary single-column document', () => {
    const pages = [
      {
        page: 1,
        width: 600,
        height: 800,
        items: [
          item('Project Notes', 50, 740, { height: 16 }),
          item('The team met on Tuesday.', 50, 710),
          item('They agreed on the schedule.', 50, 696)
        ]
      }
    ]

    const layout = parsePdfLayout(pages, { preset: 'auto' })

    expect(layout.resolvedPreset).toBe('general')
    expect(layout.usedLayout).toBe(true)
    expect(layout.lowConfidence).toBe(false)
    expect(layout.warnings).toEqual([])
  })

  it('warns and falls back to extraction order when layout geometry is missing', () => {
    const pages = [
      {
        page: 1,
        width: 600,
        height: 800,
        items: [{ str: 'Second text item.' }, { str: 'First text item.' }]
      }
    ]

    const layout = parsePdfLayout(pages, { preset: 'general' })

    expect(layout.lowConfidence).toBe(true)
    expect(layout.usedLayout).toBe(false)
    expect(layout.blocks).toEqual([])
    expect(layout.warnings).toHaveLength(1)
    expect(layout.warnings[0]).toMatch(/position|geometry|layout/i)
    expect(layout.text).toBe('Second text item. First text item.')
  })
})
