import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import {
  parsePdfLayout,
  type PdfLayoutResult,
  type PdfPageInput,
  type PdfParserPreset,
  type PdfTextItem
} from './pdfLayout'

// Bundle the worker through Vite so PDF parsing works offline and the worker
// version always matches the installed pdfjs-dist package.
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

const SCANNED_PAGE_THRESHOLD = 50
const SCANNED_MIN_PAGES = 3
const MAX_PDF_PAGES = 500

function yieldToMain(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0))
}

export function detectFileType(file: File): string | null {
  const name = file.name.toLowerCase()
  if (name.endsWith('.pdf')) return 'pdf'
  if (name.endsWith('.txt')) return 'txt'
  if (name.endsWith('.md')) return 'md'
  if (name.endsWith('.html') || name.endsWith('.htm')) return 'html'
  return null
}

export interface PdfExtractOptions {
  preset?: PdfParserPreset
}

interface PdfExtractResult {
  text: string
  isScanned: boolean
  pageCount: number
  layout?: PdfLayoutResult
}

export async function extractPdfText(
  file: File,
  onProgress: (pct: number) => void = () => {},
  options: PdfExtractOptions = {}
): Promise<PdfExtractResult> {
  const arrayBuffer = await file.arrayBuffer()
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise
  const pages: string[] = []
  const pageInputs: PdfPageInput[] = []
  let totalChars = 0
  const numPages = Math.min(pdf.numPages, MAX_PDF_PAGES)

  for (let i = 1; i <= numPages; i++) {
    onProgress(Math.round((i / numPages) * 100))
    await yieldToMain()

    let pageText = ''
    let width: number | undefined
    let height: number | undefined
    const items: PdfTextItem[] = []
    try {
      const page = await pdf.getPage(i)
      const viewport =
        typeof page.getViewport === 'function' ? page.getViewport({ scale: 1 }) : null
      width = viewport?.width
      height = viewport?.height
      const content = await page.getTextContent()
      // items is (TextItem | TextMarkedContent)[]; only TextItem carries `str`.
      for (const item of content.items) {
        if (!('str' in item)) {
          continue
        }
        items.push({
          str: item.str ?? '',
          dir: item.dir,
          width: item.width,
          height: item.height,
          transform: item.transform,
          fontName: item.fontName,
          hasEOL: item.hasEOL
        })
      }
      pageText = items.map((item) => item.str).join(' ')
    } catch (err: any) {
      console.warn(`Failed to extract PDF page ${i}:`, err.message)
    }

    pages.push(pageText)
    pageInputs.push({ page: i, width, height, items })
    totalChars += pageText.length
  }

  if (pdf.numPages > MAX_PDF_PAGES) {
    console.warn(`PDF has ${pdf.numPages} pages, capped at ${MAX_PDF_PAGES}`)
  }

  const effectivePages = Math.min(pdf.numPages, MAX_PDF_PAGES)
  if (effectivePages >= SCANNED_MIN_PAGES && totalChars / effectivePages < SCANNED_PAGE_THRESHOLD) {
    return { text: '', isScanned: true, pageCount: effectivePages }
  }

  const layout = parsePdfLayout(pageInputs, { preset: options.preset })
  const text = layout.usedLayout ? layout.text : pages.join('\n\n')
  return { text, isScanned: false, pageCount: effectivePages, layout }
}

export async function extractPlainText(file: File): Promise<string> {
  return file.text()
}

interface FileExtractResult {
  text: string
  isScanned: boolean
  fileName: string
  layout?: PdfLayoutResult
}

export async function extractFileText(
  file: File,
  onProgress: (pct: number) => void = () => {},
  options: PdfExtractOptions = {}
): Promise<FileExtractResult> {
  const type = detectFileType(file)
  if (!type) throw new Error(`Unsupported file type: ${file.name}`)

  if (type === 'pdf') {
    const result = await extractPdfText(file, onProgress, options)
    if (result.isScanned) {
      return { text: '', isScanned: true, fileName: file.name }
    }
    return { text: result.text, isScanned: false, fileName: file.name, layout: result.layout }
  }

  const text = await extractPlainText(file)
  return { text, isScanned: false, fileName: file.name }
}
