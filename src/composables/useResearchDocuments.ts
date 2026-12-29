import { ref } from 'vue'
import { db as _db } from '../services/db-core'
const db = _db as any
import {
  getAllResearchDocuments,
  addResearchDocument,
  deleteResearchDocument,
  deleteChunksForDocument,
  addResearchChunks,
  getChunksForDocument,
  getAllChunksForProject,
  getResearchDocumentLayout,
  saveResearchDocumentLayout,
  resolveResearchDocumentLayout
} from '../services/researchDb'
import { extractFileText } from '../services/pdfExtractorService'
import { readKnowledgeSource } from '../services/knowledgeStorage'
import { fetchUrlText } from '../services/webScraperService'
import { chunkDocument } from '../services/documentChunker'
import type { PdfLayoutResult, PdfParserPreset } from '../services/pdfLayout'
import { useEmbeddingIndexer } from './useEmbeddingIndexer'
import { useResearchEntityExtractor } from './useResearchEntityExtractor'

const WARN_SIZE = 500000
const FAST_MODE_THRESHOLD = 500000
const MAX_SIZE = 100000000

function provenanceFields(chunk: { pageStart?: number; pageEnd?: number; section?: string }) {
  const fields: Record<string, unknown> = {}
  if (chunk.pageStart != null) fields.pageStart = chunk.pageStart
  if (chunk.pageEnd != null) fields.pageEnd = chunk.pageEnd
  if (chunk.section != null) fields.section = chunk.section
  return fields
}

function splitText(text: any, maxSegmentSize = 300000) {
  if (text.length <= maxSegmentSize) return [text]

  const hasDoubleNewline = text.indexOf('\n\n') !== -1
  const hasSingleNewline = text.indexOf('\n') !== -1

  let parts
  if (hasDoubleNewline) {
    parts = text.split(/(?<=\n\n)/)
  } else if (hasSingleNewline) {
    parts = text.split(/(?<=\n)/)
  } else {
    parts = text.split(/(?<=\s)/)
  }

  const segments = []
  let current = ''
  for (const part of parts) {
    if (current.length + part.length > maxSegmentSize && current.length > 0) {
      segments.push(current)
      current = part
    } else {
      current += part
    }
  }
  if (current.length > 0) segments.push(current)
  return segments
}

export function useResearchDocuments(projectId: any) {
  const documents = ref<any[]>([])
  const isImporting = ref(false)
  const importProgress = ref('')
  const importPercent = ref(0)
  const importError = ref<string | null>(null)
  const showSizeWarning = ref(false)
  const pendingImportInfo = ref<{ files: any[]; totalChars: number }>({ files: [], totalChars: 0 })
  const truncationInfo = ref<string | null>(null)
  const pdfPreset = ref<PdfParserPreset>('auto')
  const layoutWarnings = ref<string[]>([])
  const { enqueueChunks, clearDocumentProgress } = useEmbeddingIndexer()
  const {
    isExtracting,
    extractionError: entityExtractionError,
    lastResult: entityExtractionResult,
    extractFromDocument,
    acceptExtraction: acceptEntityExtraction,
    clearResult: clearEntityExtraction
  } = useResearchEntityExtractor(projectId)

  function confirmImport() {
    showSizeWarning.value = false
    pendingImportInfo.value = { files: [], totalChars: 0 }
  }

  function cancelImport() {
    showSizeWarning.value = false
    pendingImportInfo.value = { files: [], totalChars: 0 }
    importError.value = null
  }

  async function loadDocuments() {
    if (!projectId.value) return
    documents.value = await getAllResearchDocuments(projectId.value)
  }

  function checkFileSizes(files: any) {
    let totalChars = 0
    const oversized = []
    for (const file of files) {
      if (file.size > MAX_SIZE) {
        oversized.push(file)
      }
      totalChars += file.size
    }

    if (oversized.length > 0) {
      const names = oversized.map((f) => f.name).join(', ')
      importError.value = `"${names}" ${oversized.length > 1 ? 'are' : 'is'} too large. Maximum file size is ${(MAX_SIZE / 1000000).toFixed(0)}MB.`
      return false
    }

    if (totalChars > WARN_SIZE) {
      pendingImportInfo.value = { files: Array.from(files), totalChars }
      showSizeWarning.value = true
      return false
    }

    return true
  }

  function truncateText(text: any) {
    return text.length > MAX_SIZE ? text.slice(0, MAX_SIZE) : text
  }

  function recordLayoutWarnings(warnings?: string[] | null) {
    if (!warnings?.length) return
    const merged = new Set(layoutWarnings.value)
    for (const warning of warnings) {
      if (warning) merged.add(warning)
    }
    layoutWarnings.value = [...merged]
  }

  async function importFiles(files: any, options: { preset?: PdfParserPreset } = {}) {
    importError.value = null
    isImporting.value = true
    layoutWarnings.value = []
    const preset = options.preset ?? pdfPreset.value
    let totalChunks = 0
    let processed = 0

    try {
      for (const file of files) {
        importPercent.value = 0
        importProgress.value = `Reading ${file.name}...`
        await yieldToMain()

        const result = await extractFileText(
          file,
          (pct) => {
            importPercent.value = Math.round(pct * 0.15)
            importProgress.value = `Reading ${file.name} (${pct}%)...`
          },
          { preset }
        )

        if (result.isScanned) {
          importError.value = `"${file.name}" appears to be a scanned PDF with no selectable text. OCR is not yet supported.`
          continue
        }

        if (!result.text.trim()) {
          importError.value = `"${file.name}" is empty or contains no extractable text.`
          continue
        }

        let text = result.text
        let wasTruncated = false
        if (text.length > MAX_SIZE) {
          text = truncateText(text)
          wasTruncated = true
        }
        let layout: PdfLayoutResult | null = result.layout || null
        if (wasTruncated && layout) {
          layout = null
          recordLayoutWarnings([
            `${file.name}: layout provenance was skipped because the document was truncated.`
          ])
        }

        const docId = await addResearchDocument({
          projectId: projectId.value,
          fileName: file.name,
          fileType: file.name.split('.').pop().toLowerCase(),
          text: text,
          charCount: text.length,
          importedAt: Date.now()
        })

        const segments = splitText(text)
        if (layout && segments.length > 1) {
          layout = null
          recordLayoutWarnings([
            'Document was split into segments; layout provenance was not applied.'
          ])
        }
        const fastMode = text.length > FAST_MODE_THRESHOLD
        const allDocTags = new Set()
        let chunkIndex = 0
        let layoutUsed = false
        totalChunks = 0

        for (let s = 0; s < segments.length; s++) {
          const basePct = Math.round((s / segments.length) * 90)
          importPercent.value = basePct
          const modeLabel = fastMode ? ' [Fast Mode]' : ''
          importProgress.value = `Chunking ${file.name}${modeLabel} (segment ${s + 1}/${segments.length})...`
          const segment = segments[s]
          const chunks = await chunkDocument(segment, {
            fastMode,
            layout: layout ?? undefined,
            onProgress: (pct, msg) => {
              const filePct = Math.round((processed / files.length) * 10)
              importPercent.value =
                filePct + basePct + Math.round((pct / 100) * (90 / segments.length))
              importProgress.value = `${file.name}${modeLabel}: ${msg}`
            }
          })
          recordLayoutWarnings(chunks.layout?.warnings)
          if (chunks.layout?.usedLayout) layoutUsed = true
          const docTags = chunks.documentTags || []
          for (const t of docTags) allDocTags.add(t)

          const chunkRows = chunks.map((c, i) => ({
            documentId: docId,
            projectId: projectId.value,
            text: c.text,
            chunkIndex: chunkIndex + i,
            heading: c.heading,
            sentenceCount: c.sentenceCount,
            charCount: c.charCount,
            tokenEstimate: c.tokenEstimate,
            tags: c.tags || [],
            ...provenanceFields(c)
          }))

          const ids = await addResearchChunks(chunkRows)
          const idTextPairs = ids.map((id, i) => ({ id, text: chunks[i].text }))
          enqueueChunks(docId, idTextPairs)

          chunkIndex += chunks.length
          totalChunks += chunks.length
          await yieldToMain()
        }

        if (layout && layoutUsed) {
          try {
            await saveResearchDocumentLayout({
              documentId: docId,
              projectId: projectId.value,
              text,
              layout
            })
          } catch (err: unknown) {
            recordLayoutWarnings([
              `Could not save layout metadata for re-indexing: ${
                err instanceof Error ? err.message : 'unknown error'
              }`
            ])
          }
        }

        // chunkCount is persisted because the library row falls back to it when
        // no live/DB indexing progress is known for a document (an import from a
        // previous session, say). Nothing wrote it, so that fallback never fired
        // and those rows showed a char count and nothing else.
        await db.researchDocuments.update(docId, {
          tags: [...allDocTags].slice(0, 20),
          chunkCount: totalChunks
        })
        importPercent.value = 90 + Math.round((processed / files.length) * 8)
        importProgress.value = `Indexing ${file.name} (${totalChunks} chunks)...`

        processed++

        if (wasTruncated) {
          const mb = (result.text.length / 1000000).toFixed(1)
          truncationInfo.value = `${file.name} was ${mb}MB — truncated to ${(MAX_SIZE / 1000000).toFixed(0)}MB.`
        }
      }

      importPercent.value = 100
      importProgress.value = ''
      await loadDocuments()
    } catch (err: any) {
      importError.value = err.message || 'Import failed'
    } finally {
      isImporting.value = false
    }
  }

  function yieldToMain() {
    return new Promise((r) => setTimeout(r, 0))
  }

  async function removeDocument(id: any) {
    clearDocumentProgress(id)
    await deleteResearchDocument(id)
    await loadDocuments()
  }

  async function importFromUrl(url: any) {
    importError.value = null
    truncationInfo.value = null
    layoutWarnings.value = []
    isImporting.value = true
    try {
      importPercent.value = 5
      importProgress.value = 'Fetching URL...'
      await yieldToMain()

      const { text, title } = await fetchUrlText(url, projectId.value)

      if (!text.trim()) {
        importError.value = 'No readable text could be extracted from this URL.'
        return
      }

      let textContent = text
      let wasTruncated = false
      if (text.length > MAX_SIZE) {
        textContent = truncateText(text)
        wasTruncated = true
      }

      const sourceName = title || url.replace(/https?:\/\//, '').split('/')[0]
      const sourceUrl = url

      importPercent.value = 15
      importProgress.value = `Processing "${sourceName}"...`
      await yieldToMain()

      const docId = await addResearchDocument({
        projectId: projectId.value,
        fileName: sourceName,
        fileType: 'url',
        text: textContent,
        charCount: textContent.length,
        importedAt: Date.now(),
        sourceUrl
      })

      const segments = splitText(textContent)
      const fastMode = textContent.length > FAST_MODE_THRESHOLD
      const allDocTags = new Set()
      let chunkIndex = 0
      let totalChunks = 0

      for (let s = 0; s < segments.length; s++) {
        const basePct = Math.round((s / segments.length) * 75) + 15
        importPercent.value = basePct
        const modeLabel = fastMode ? ' [Fast Mode]' : ''
        importProgress.value = `Chunking ${sourceName}${modeLabel} (segment ${s + 1}/${segments.length})...`
        const segment = segments[s]
        const chunks = await chunkDocument(segment, {
          fastMode,
          onProgress: (pct, msg) => {
            importPercent.value = basePct + Math.round((pct / 100) * (75 / segments.length))
            importProgress.value = `${sourceName}${modeLabel}: ${msg}`
          }
        })
        const docTags = chunks.documentTags || []
        for (const t of docTags) allDocTags.add(t)

        const chunkRows = chunks.map((c, i) => ({
          documentId: docId,
          projectId: projectId.value,
          text: c.text,
          chunkIndex: chunkIndex + i,
          heading: c.heading,
          sentenceCount: c.sentenceCount,
          charCount: c.charCount,
          tokenEstimate: c.tokenEstimate,
          tags: c.tags || [],
          ...provenanceFields(c)
        }))

        const ids = await addResearchChunks(chunkRows)
        const idTextPairs = ids.map((id, i) => ({ id, text: chunks[i].text }))
        enqueueChunks(docId, idTextPairs)

        chunkIndex += chunks.length
        totalChunks += chunks.length
        await yieldToMain()
      }

      await db.researchDocuments.update(docId, {
        tags: [...allDocTags].slice(0, 20),
        chunkCount: totalChunks
      })
      importPercent.value = 98
      importProgress.value = `Indexing ${sourceName} (${totalChunks} chunks)...`

      if (wasTruncated) {
        const mb = (text.length / 1000000).toFixed(1)
        truncationInfo.value = `${sourceName} was ${mb}MB — truncated to ${(MAX_SIZE / 1000000).toFixed(0)}MB.`
      }

      importPercent.value = 100
      importProgress.value = ''
      await loadDocuments()
    } catch (err: any) {
      importError.value = err.message || 'URL import failed'
    } finally {
      isImporting.value = false
    }
  }

  async function getDocumentChunks(documentId: any) {
    return getChunksForDocument(documentId)
  }

  async function getAllChunks() {
    if (!projectId.value) return []
    return getAllChunksForProject(projectId.value)
  }

  async function reindexDocument(documentId: any) {
    layoutWarnings.value = []
    const doc = await db.researchDocuments.get(documentId)
    const sourceText = doc ? doc.text || (await readKnowledgeSource(doc)) : ''
    if (!sourceText) throw new Error('Document text unavailable for re-index')

    const oldChunks = await getChunksForDocument(documentId)
    const oldChunkByText = new Map()
    for (const c of oldChunks) {
      oldChunkByText.set(c.text, c)
    }

    // No delete here: the swap below runs delete+insert+doc-update in one
    // transaction, so any failure above or inside it leaves old chunks intact.
    const segments = splitText(sourceText)
    const storedLayoutRow = await getResearchDocumentLayout(documentId)
    const resolvedLayout = resolveResearchDocumentLayout(storedLayoutRow, sourceText)
    let layout: PdfLayoutResult | null = resolvedLayout
    if (storedLayoutRow && !resolvedLayout) {
      recordLayoutWarnings([
        'Stored PDF layout metadata did not match this document; used plain text chunking.'
      ])
    }
    if (layout && segments.length > 1) {
      layout = null
      recordLayoutWarnings(['Document was split into segments; layout provenance was not applied.'])
    }
    const fastMode = sourceText.length > FAST_MODE_THRESHOLD
    const allChunks: any[] = []
    const allDocTags = new Set()

    for (let s = 0; s < segments.length; s++) {
      const basePct = Math.round((s / segments.length) * 90)
      importPercent.value = basePct
      const modeLabel = fastMode ? ' [Fast Mode]' : ''
      importProgress.value = `Re-chunking ${doc.fileName}${modeLabel} (segment ${s + 1}/${segments.length})...`
      const result = await chunkDocument(segments[s], {
        fastMode,
        layout: layout ?? undefined,
        onProgress: (pct, msg) => {
          importPercent.value = basePct + Math.round((pct / 100) * (90 / segments.length))
          importProgress.value = `${doc.fileName}${modeLabel}: ${msg}`
        }
      })
      recordLayoutWarnings(result.layout?.warnings)
      const docTags = result.documentTags || []
      for (const t of docTags) allDocTags.add(t)
      allChunks.push(...result)
    }

    const chunkRows: any[] = []
    const needsEmbedding = []

    for (let i = 0; i < allChunks.length; i++) {
      const c = allChunks[i]
      const existing = oldChunkByText.get(c.text)

      if (existing?.embedding && existing.embeddingStatus === 'READY') {
        chunkRows.push({
          documentId,
          projectId: projectId.value,
          text: c.text,
          chunkIndex: i,
          heading: c.heading,
          sentenceCount: c.sentenceCount,
          charCount: c.charCount,
          tokenEstimate: c.tokenEstimate,
          tags: c.tags || [],
          ...provenanceFields(c),
          embedding: existing.embedding,
          embeddingStatus: 'READY',
          embeddingProvider: existing.embeddingProvider,
          embeddingModel: existing.embeddingModel,
          embeddingVersion: existing.embeddingVersion,
          embeddedAt: existing.embeddedAt
        })
      } else {
        chunkRows.push({
          documentId,
          projectId: projectId.value,
          text: c.text,
          chunkIndex: i,
          heading: c.heading,
          sentenceCount: c.sentenceCount,
          charCount: c.charCount,
          tokenEstimate: c.tokenEstimate,
          tags: c.tags || [],
          ...provenanceFields(c),
          embeddingStatus: 'PENDING'
        })
        needsEmbedding.push(i)
      }
    }

    // Atomic swap: delete-old + insert-new + doc update in ONE transaction.
    // The old code deleted first and inserted after, so a chunking failure
    // between them stranded the document with zero chunks (same
    // rewrite-without-rollback shape as the old scene incident). All compute
    // happens above; only Dexie operations enter the transaction, so there
    // are no timer gaps for it to auto-commit on. addResearchChunks is
    // deliberately NOT reused here: its inter-batch setTimeout yields would
    // risk premature commit on >500-chunk docs, and its rollback is
    // subsumed by the outer transaction anyway.
    const ids = await db.transaction(
      'rw',
      db.researchChunks,
      db.researchDocuments,
      db.researchDocumentLayouts,
      async () => {
        await deleteChunksForDocument(documentId)
        let newIds: any[] = []
        if (chunkRows.length > 0) {
          newIds = await db.researchChunks.bulkAdd(
            chunkRows.map((c: any) => ({ ...c, embeddingStatus: c.embeddingStatus || 'PENDING' })),
            null,
            { allKeys: true }
          )
        }
        if (storedLayoutRow && !resolvedLayout) {
          await db.researchDocumentLayouts.delete(documentId)
        }
        await db.researchDocuments.update(documentId, {
          tags: [...allDocTags].slice(0, 20),
          chunkCount: allChunks.length
        })
        return newIds
      }
    )

    if (needsEmbedding.length > 0) {
      const idTextPairs = needsEmbedding.map((i) => ({
        id: ids[i],
        text: allChunks[i].text
      }))
      enqueueChunks(documentId, idTextPairs)
    }

    importPercent.value = 100
    importProgress.value = ''
    await loadDocuments()
  }

  async function extractEntities(documentId: any) {
    return extractFromDocument(documentId)
  }

  return {
    documents,
    isImporting,
    importProgress,
    importPercent,
    importError,
    showSizeWarning,
    pendingImportInfo,
    truncationInfo,
    pdfPreset,
    layoutWarnings,
    loadDocuments,
    importFiles,
    importFromUrl,
    checkFileSizes,
    confirmImport,
    cancelImport,
    removeDocument,
    getDocumentChunks,
    getAllChunks,
    reindexDocument,
    isExtracting,
    entityExtractionError,
    entityExtractionResult,
    extractEntities,
    acceptEntityExtraction,
    clearEntityExtraction
  }
}
