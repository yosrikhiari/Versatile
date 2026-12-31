export type PdfParserPreset = 'auto' | 'general' | 'academic' | 'plain'
export type ResolvedPdfPreset = 'general' | 'academic' | 'plain'

export interface PdfTextItem {
  str: string
  dir?: string
  width?: number
  height?: number
  transform?: number[]
  fontName?: string
  hasEOL?: boolean
}

export interface PdfPageInput {
  page: number
  width?: number
  height?: number
  items: PdfTextItem[]
}

export type PdfBlockRole = 'body' | 'heading' | 'caption' | 'title' | 'reference' | 'other'

export interface PdfLayoutBlock {
  page: number
  start: number
  end: number
  role: PdfBlockRole
  headingLevel?: number
  section?: string
}

export interface PdfLayoutResult {
  text: string
  blocks: PdfLayoutBlock[]
  pageCount: number
  usedLayout: boolean
  lowConfidence: boolean
  warnings: string[]
  preset: PdfParserPreset
  resolvedPreset: ResolvedPdfPreset
}

export interface ParsePdfLayoutOptions {
  preset?: PdfParserPreset
}

export const PDF_LAYOUT_PARSER_VERSION = 1

/**
 * Compact, storage-safe layout snapshot. Deliberately drops `text` (the source
 * text already lives on the document row / KB source store); block offsets
 * index into that text.
 */
export interface PdfStoredLayout {
  parserVersion: number
  preset: PdfParserPreset
  resolvedPreset: ResolvedPdfPreset
  usedLayout: boolean
  lowConfidence: boolean
  warnings: string[]
  pageCount: number
  blocks: PdfLayoutBlock[]
}

export function snapshotPdfLayout(layout: PdfLayoutResult): PdfStoredLayout {
  return {
    parserVersion: PDF_LAYOUT_PARSER_VERSION,
    preset: layout.preset,
    resolvedPreset: layout.resolvedPreset,
    usedLayout: layout.usedLayout,
    lowConfidence: layout.lowConfidence,
    warnings: [...layout.warnings],
    pageCount: layout.pageCount,
    blocks: layout.blocks.map((block) => ({ ...block }))
  }
}

export function restorePdfLayout(snapshot: PdfStoredLayout, text: string): PdfLayoutResult {
  return {
    text,
    blocks: snapshot.blocks.map((block) => ({ ...block })),
    pageCount: snapshot.pageCount,
    usedLayout: snapshot.usedLayout,
    lowConfidence: snapshot.lowConfidence,
    warnings: [...snapshot.warnings],
    preset: snapshot.preset,
    resolvedPreset: snapshot.resolvedPreset
  }
}

const DEFAULT_ITEM_HEIGHT = 10
const LINE_Y_TOLERANCE_FACTOR = 0.5
const MIN_GUTTER_RATIO = 0.02
const COLUMN_SIDE_MIN_ITEMS = 2

interface PositionedItem {
  str: string
  x: number
  y: number
  width: number
  height: number
}

function toPositionedItems(page: PdfPageInput): PositionedItem[] {
  const items: PositionedItem[] = []
  for (const item of page.items) {
    const str = (item.str ?? '').trim()
    if (!str) continue
    const transform = Array.isArray(item.transform) ? item.transform : []
    const x = Number.isFinite(transform[4]) ? transform[4] : 0
    const y = Number.isFinite(transform[5]) ? transform[5] : 0
    const height =
      item.height && item.height > 0
        ? item.height
        : Number.isFinite(transform[3]) && transform[3] > 0
          ? transform[3]
          : DEFAULT_ITEM_HEIGHT
    const width = item.width && item.width > 0 ? item.width : str.length * height * 0.5
    items.push({ str, x, y, width, height })
  }
  return items
}

const ACADEMIC_SECTION_RE =
  /^(?:\d+(?:\.\d+)*\.?\s+)?(?:abstract|introduction|background|related work|methods?|methodology|results?|discussion|conclusions?|references|bibliography|acknowledg(?:e)?ments?|keywords?)\b/i
const NUMBERED_HEADING_RE = /^\d+(?:\.\d+)*\.?\s+\S/

function detectColumnSplitForPage(page: PdfPageInput): number | null {
  const items = toPositionedItems(page)
  if (items.length === 0) return null
  const maxRight = Math.max(...items.map((item) => item.x + item.width))
  const pageWidth = page.width && page.width > 0 ? page.width : maxRight
  return detectColumnSplit(items, pageWidth)
}

function extractionOrderText(pages: PdfPageInput[]): string {
  return pages
    .map((page) =>
      page.items
        .map((item) => (item.str ?? '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join(' ')
    )
    .join('\n\n')
}

function hasReliableGeometry(pages: PdfPageInput[]): boolean {
  let total = 0
  let positioned = 0
  const uniquePositions = new Set<string>()
  for (const page of pages) {
    for (const item of page.items) {
      if (!(item.str ?? '').trim()) continue
      total++
      const transform = item.transform
      if (
        Array.isArray(transform) &&
        transform.length >= 6 &&
        Number.isFinite(transform[4]) &&
        Number.isFinite(transform[5]) &&
        Number.isFinite(transform[3]) &&
        transform[3] > 0
      ) {
        positioned++
        uniquePositions.add(`${transform[4]}:${transform[5]}`)
      }
    }
  }
  if (total === 0) return true
  if (positioned / total < 0.8) return false
  // Every positioned item at the exact same coordinates means geometry was
  // collapsed or synthesized; layout ordering would be arbitrary.
  if (total >= 2 && uniquePositions.size === 1) return false
  return true
}

function crossesPageMidpoint(item: PositionedItem, pageWidth: number): boolean {
  return item.x < pageWidth / 2 && item.x + item.width > pageWidth / 2
}

function detectColumnSplit(items: PositionedItem[], pageWidth: number): number | null {
  if (items.length < COLUMN_SIDE_MIN_ITEMS * 2) return null
  // Full-width elements (titles, banners) cross the page midpoint and would
  // hide the gutter; ignore them while looking for the column split.
  const candidates = items.filter(
    (item) => !crossesPageMidpoint(item, pageWidth) && item.width <= pageWidth * 0.55
  )
  if (candidates.length < COLUMN_SIDE_MIN_ITEMS * 2) return null
  const sorted = [...candidates].sort((a, b) => a.x - b.x)
  let maxRight = sorted[0].x + sorted[0].width
  let bestGap = 0
  let bestSplit: number | null = null

  for (let i = 1; i < sorted.length; i++) {
    const item = sorted[i]
    const gap = item.x - maxRight
    const split = maxRight + gap / 2
    const inMiddle = split > pageWidth * 0.25 && split < pageWidth * 0.75
    if (inMiddle && gap > bestGap) {
      bestGap = gap
      bestSplit = split
    }
    maxRight = Math.max(maxRight, item.x + item.width)
  }

  if (bestSplit == null || bestGap < pageWidth * MIN_GUTTER_RATIO) return null
  const leftCount = candidates.filter((item) => item.x + item.width / 2 < bestSplit!).length
  const rightCount = candidates.length - leftCount
  if (leftCount < COLUMN_SIDE_MIN_ITEMS || rightCount < COLUMN_SIDE_MIN_ITEMS) return null
  return bestSplit
}

interface OrderedItem extends PositionedItem {
  column: number
}

function isFullWidth(item: PositionedItem, split: number, pageWidth: number): boolean {
  return (item.x < split - 1 && item.x + item.width > split + 1) || item.width > pageWidth * 0.55
}

function sortWithinColumn(items: OrderedItem[]): OrderedItem[] {
  return [...items].sort((a, b) => {
    if (a.column !== b.column) return a.column - b.column
    if (Math.abs(a.y - b.y) > 0.01) return b.y - a.y
    return a.x - b.x
  })
}

function orderItems(page: PdfPageInput): OrderedItem[] {
  const items = toPositionedItems(page)
  if (items.length === 0) return []
  const maxRight = Math.max(...items.map((item) => item.x + item.width))
  const pageWidth = page.width && page.width > 0 ? page.width : maxRight
  const split = detectColumnSplit(items, pageWidth)

  if (split == null) {
    return sortWithinColumn(items.map((item) => ({ ...item, column: 0 })))
  }

  const byY = [...items].sort((a, b) => {
    if (Math.abs(a.y - b.y) > 0.01) return b.y - a.y
    return a.x - b.x
  })

  const ordered: OrderedItem[] = []
  let band: OrderedItem[] = []
  const flushBand = () => {
    if (band.length === 0) return
    ordered.push(...sortWithinColumn(band))
    band = []
  }

  for (const item of byY) {
    if (isFullWidth(item, split, pageWidth)) {
      flushBand()
      ordered.push({ ...item, column: -1 })
    } else {
      band.push({ ...item, column: item.x + item.width / 2 >= split ? 1 : 0 })
    }
  }
  flushBand()
  return ordered
}

interface RawBlock {
  text: string
  page: number
  height: number
}

const HEADING_MAX_CHARS = 120
const HEADING_MIN_SCALE = 1.15
const MAX_HEADING_LEVEL = 3
const CAPTION_MAX_CHARS = 300
const CAPTION_RE = /^(?:figure|fig\.?|table|chart|plate|exhibit)\s+\d+/i

function groupPageBlocks(page: PdfPageInput): RawBlock[] {
  const ordered = orderItems(page)
  if (ordered.length === 0) return []

  const lines: Array<{ column: number; y: number; height: number; items: PositionedItem[] }> = []
  for (const item of ordered) {
    const tolerance = Math.max(item.height, DEFAULT_ITEM_HEIGHT) * LINE_Y_TOLERANCE_FACTOR
    const line = lines.at(-1)
    if (line && line.column === item.column && Math.abs(line.y - item.y) <= tolerance) {
      line.items.push(item)
      line.height = Math.max(line.height, item.height)
    } else {
      lines.push({ column: item.column, y: item.y, height: item.height, items: [item] })
    }
  }

  return lines
    .map((line) => {
      const sorted = [...line.items].sort((a, b) => a.x - b.x)
      const text = sorted
        .map((item) => item.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      return { text, page: page.page, height: line.height }
    })
    .filter((block) => block.text.length > 0)
}

function median(values: number[]): number {
  if (values.length === 0) return DEFAULT_ITEM_HEIGHT
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function roundSize(size: number): number {
  return Math.round(size * 10) / 10
}

function isCaptionBlock(block: RawBlock): boolean {
  return block.text.length <= CAPTION_MAX_CHARS && CAPTION_RE.test(block.text)
}

function detectAutoPreset(
  pages: PdfPageInput[],
  rawBlocks: RawBlock[],
  isHeading: (block: RawBlock) => boolean
): ResolvedPdfPreset {
  let signals = 0
  if (rawBlocks.some(isCaptionBlock)) signals++
  if (rawBlocks.some((block) => isHeading(block) && ACADEMIC_SECTION_RE.test(block.text))) {
    signals++
  }
  if (rawBlocks.some((block) => isHeading(block) && NUMBERED_HEADING_RE.test(block.text))) {
    signals++
  }
  if (pages.some((page) => detectColumnSplitForPage(page) != null)) signals++
  return signals >= 2 ? 'academic' : 'general'
}

export function parsePdfLayout(
  pages: PdfPageInput[],
  options: ParsePdfLayoutOptions = {}
): PdfLayoutResult {
  const preset: PdfParserPreset = options.preset ?? 'auto'

  if (preset === 'plain') {
    return {
      text: extractionOrderText(pages),
      blocks: [],
      pageCount: pages.length,
      usedLayout: false,
      lowConfidence: false,
      warnings: [],
      preset,
      resolvedPreset: 'plain'
    }
  }

  if (!hasReliableGeometry(pages)) {
    return {
      text: extractionOrderText(pages),
      blocks: [],
      pageCount: pages.length,
      usedLayout: false,
      lowConfidence: true,
      warnings: [
        'PDF layout positions were unavailable or inconsistent; falling back to plain text order.'
      ],
      preset,
      resolvedPreset: preset === 'auto' ? 'general' : preset
    }
  }

  const rawBlocks: RawBlock[] = []
  for (const page of pages) {
    rawBlocks.push(...groupPageBlocks(page))
  }

  const bodyHeight = median(rawBlocks.map((block) => block.height))
  const isHeading = (block: RawBlock): boolean =>
    !isCaptionBlock(block) &&
    block.height >= bodyHeight * HEADING_MIN_SCALE &&
    block.text.length <= HEADING_MAX_CHARS
  const resolvedPreset: ResolvedPdfPreset =
    preset === 'auto' ? detectAutoPreset(pages, rawBlocks, isHeading) : preset
  const headingSizes = [
    ...new Set(rawBlocks.filter(isHeading).map((block) => roundSize(block.height)))
  ].sort((a, b) => b - a)

  let text = ''
  const blocks: PdfLayoutBlock[] = []
  let currentSection: string | undefined
  for (const raw of rawBlocks) {
    if (text.length > 0) text += '\n'
    const start = text.length
    text += raw.text
    const caption = isCaptionBlock(raw)
    const heading = isHeading(raw)
    if (heading) currentSection = raw.text
    const block: PdfLayoutBlock = {
      page: raw.page,
      start,
      end: text.length,
      role: caption ? 'caption' : heading ? 'heading' : 'body'
    }
    if (heading) {
      block.headingLevel = Math.min(
        headingSizes.indexOf(roundSize(raw.height)) + 1,
        MAX_HEADING_LEVEL
      )
    }
    if (currentSection != null) block.section = currentSection
    blocks.push(block)
  }

  return {
    text,
    blocks,
    pageCount: pages.length,
    usedLayout: blocks.length > 0,
    lowConfidence: false,
    warnings: [],
    preset,
    resolvedPreset
  }
}
