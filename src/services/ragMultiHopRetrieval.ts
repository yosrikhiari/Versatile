import { getEmbedding } from './embeddingService'
import { semanticSearch, searchLexical, getAllResearchDocuments } from './researchDb'
import { rerankChunks } from './rerankingService'
import { estimateTokens } from './ai/contextBudget'
import { resolveEmbeddingConfig } from './embeddingConfig'
import type {
  ProvenanceRef,
  RetrievalTrace,
  RetrievalTraceCandidate
} from '../types/writingQuality'

const MAX_CHUNKS_PER_SOURCE = 5
// Was MAX_TOTAL_CHARS = 4000, i.e. ~1000 tokens under the old 4:1 guess.
// Retrieved chunks are the worst case for that guess: research documents carry
// tables, code, and proper nouns that tokenize far denser than prose, so a
// character cap silently admitted more context than it claimed to.
const MAX_TOTAL_TOKENS = 1000
const SEMANTIC_MIN_SCORE = 0.45
const LEXICAL_MIN_SCORE = 0.15
const RRF_K = 60
const RETRIEVER_NAME = 'multi-hop-hybrid'

interface RetrievalQuery {
  query: string
}

// A type alias, not an interface: only aliases get an implicit index signature,
// which is what lets these pass to rerankChunks' `RerankChunk` constraint.
export type BaseChunk = {
  id: string
  text?: string
  content?: string
  documentId: string
  heading?: string
  documentTitle?: string
  pageStart?: number
  pageEnd?: number
  section?: string
  _score?: number
  [key: string]: unknown
}

interface FusedEntry {
  chunk: BaseChunk
  score: number
}

export interface MultiHopOptions {
  queries: (string | RetrievalQuery)[]
  projectId: string | number
  topK?: number
  rerank?: boolean
  /**
   * Restrict retrieval to these research documents. Empty/omitted means "every
   * document in the project" — the same contract the story director uses, so the
   * generator's source picker means the same thing at plan time and write time.
   */
  documentIds?: (string | number)[]
}

interface TrackedCandidate {
  trace: RetrievalTraceCandidate
  chunk: BaseChunk
}

function formatPageLabel(pageStart?: number, pageEnd?: number): string | null {
  if (pageStart == null || !Number.isFinite(pageStart)) return null
  if (pageEnd != null && Number.isFinite(pageEnd) && pageEnd !== pageStart) {
    return `pp. ${pageStart}–${pageEnd}`
  }
  return `p. ${pageStart}`
}

function locationLabelFor(
  chunk: Pick<
    BaseChunk,
    'heading' | 'section' | 'pageStart' | 'pageEnd' | 'documentTitle' | 'documentId'
  >,
  fallbackTitle?: string
): string | undefined {
  const section = chunk.section || chunk.heading || fallbackTitle || chunk.documentTitle
  const pageLabel = formatPageLabel(chunk.pageStart, chunk.pageEnd)
  const parts = [section, pageLabel].filter((part): part is string => Boolean(part))
  if (parts.length > 0) return parts.join(' · ')
  return chunk.documentId || undefined
}

function provenanceFor(chunk: BaseChunk, projectId: string | number): ProvenanceRef {
  return {
    sourceKind: 'research_chunk',
    sourceId: chunk.id,
    projectId,
    documentId: chunk.documentId,
    chunkId: chunk.id,
    locationLabel: locationLabelFor(chunk),
    inferred: false,
    evidenceStatus: 'resolved'
  }
}

export async function multiHopRetrievalWithTrace(
  options: MultiHopOptions
): Promise<{ chunks: BaseChunk[]; trace: RetrievalTrace }> {
  const startedMs = Date.now()
  const startedAt = new Date(startedMs).toISOString()
  const {
    queries,
    projectId,
    topK = MAX_CHUNKS_PER_SOURCE,
    rerank = false,
    documentIds
  } = options || ({} as MultiHopOptions)
  const embeddingConfig = resolveEmbeddingConfig()
  const baseConfig: RetrievalTrace['config'] = {
    retriever: RETRIEVER_NAME,
    indexConfigVersion: 'kb-index-v1',
    embeddingModel: embeddingConfig.model || null,
    lexicalEnabled: true,
    semanticEnabled: false,
    rerankEnabled: rerank === true
  }
  const queryTexts = Array.isArray(queries)
    ? queries.map((q) => (typeof q === 'string' ? q : q?.query)).filter(Boolean)
    : []

  const makeEmptyTrace = (): RetrievalTrace => ({
    query: queryTexts.join(' '),
    projectId: projectId || null,
    scope: {
      projectId: projectId || null,
      documentIds: Array.isArray(documentIds) ? documentIds : [],
      topK,
      rerank: rerank === true
    },
    startedAt,
    durationMs: Math.max(0, Date.now() - startedMs),
    config: baseConfig,
    counts: { candidates: 0, selected: 0, lexicalCandidates: 0, semanticCandidates: 0 },
    budget: { maxTokens: MAX_TOTAL_TOKENS, usedTokens: 0 },
    candidates: [],
    selectedChunkIds: [],
    persisted: false
  })

  if (!projectId) return { chunks: [], trace: makeEmptyTrace() }
  if (!queryTexts.length) return { chunks: [], trace: makeEmptyTrace() }

  const scopeIds =
    Array.isArray(documentIds) && documentIds.length ? new Set(documentIds.map(String)) : null
  // Scoping throws away results *after* the search ranked them, so ask for more
  // when it is on — otherwise a project with one selected source out of ten
  // retrieves nothing at all.
  const searchK = scopeIds ? topK * 5 : topK

  const fusion = new Map<string, FusedEntry>()
  const tracked = new Map<string, TrackedCandidate>()
  let lexicalCandidates = 0
  let semanticCandidates = 0
  let semanticEnabled = false

  const track = (chunk: BaseChunk): TrackedCandidate => {
    const key = String(chunk.id)
    let entry = tracked.get(key)
    if (!entry) {
      entry = {
        chunk,
        trace: {
          chunkId: chunk.id,
          documentId: chunk.documentId,
          documentTitle: chunk.documentTitle,
          heading: chunk.heading,
          lexicalScore: null,
          semanticScore: null,
          rrfScore: null,
          rerankScore: null,
          finalScore: null,
          rank: null,
          selected: false,
          exclusionReason: null,
          provenance: provenanceFor(chunk, projectId)
        }
      }
      tracked.set(key, entry)
    } else if (chunk.heading && !entry.trace.heading) {
      entry.trace.heading = chunk.heading
    }
    return entry
  }

  const exclude = (chunk: BaseChunk, reason: string) => {
    const entry = track(chunk)
    if (!entry.trace.selected && !entry.trace.exclusionReason) {
      entry.trace.exclusionReason = reason
    }
  }

  const fuseRanked = (list: BaseChunk[]): void => {
    list.forEach((chunk, rank) => {
      const key = String(chunk.id)
      const contribution = 1 / (RRF_K + rank + 1)
      const existing = fusion.get(key)
      if (existing) existing.score += contribution
      else fusion.set(key, { chunk, score: contribution })
      const entry = track(chunk)
      entry.trace.rrfScore = (entry.trace.rrfScore || 0) + contribution
    })
  }

  for (const text of queryTexts) {
    const lexical = await searchLexical(projectId, text, searchK)
    lexicalCandidates += Array.isArray(lexical) ? lexical.length : 0
    const lexicalInScope: BaseChunk[] = []
    for (const chunk of (lexical || []) as BaseChunk[]) {
      const entry = track(chunk)
      entry.trace.lexicalScore =
        entry.trace.lexicalScore == null
          ? (chunk._score ?? null)
          : Math.max(entry.trace.lexicalScore, chunk._score ?? 0)
      if (scopeIds && !scopeIds.has(String(chunk.documentId))) {
        exclude(chunk, 'outside_document_scope')
        continue
      }
      if (chunk._score! < LEXICAL_MIN_SCORE) {
        exclude(chunk, 'below_lexical_threshold')
        continue
      }
      lexicalInScope.push(chunk)
    }
    fuseRanked(lexicalInScope)

    let embedding: Float32Array | null = null
    try {
      embedding = await getEmbedding(text)
    } catch {
      embedding = null
    }
    if (embedding) {
      semanticEnabled = true
      const semantic = await semanticSearch(projectId, embedding, searchK)
      semanticCandidates += Array.isArray(semantic) ? semantic.length : 0
      const semanticInScope: BaseChunk[] = []
      for (const chunk of (semantic || []) as BaseChunk[]) {
        const entry = track(chunk)
        entry.trace.semanticScore =
          entry.trace.semanticScore == null
            ? (chunk._score ?? null)
            : Math.max(entry.trace.semanticScore, chunk._score ?? 0)
        if (scopeIds && !scopeIds.has(String(chunk.documentId))) {
          exclude(chunk, 'outside_document_scope')
          continue
        }
        if (chunk._score! < SEMANTIC_MIN_SCORE) {
          exclude(chunk, 'below_semantic_threshold')
          continue
        }
        semanticInScope.push(chunk)
      }
      fuseRanked(semanticInScope)
    }
  }

  const sortedEntries = [...fusion.values()].sort((a, b) => b.score - a.score)
  const topSlice = sortedEntries.slice(0, topK)
  for (const entry of sortedEntries.slice(topK)) {
    const trackedEntry = tracked.get(String(entry.chunk.id))
    if (trackedEntry) {
      trackedEntry.trace.rrfScore = entry.score
      if (!trackedEntry.trace.exclusionReason) {
        trackedEntry.trace.exclusionReason = 'below_top_k'
      }
    }
  }

  let fused: BaseChunk[] = topSlice.map(({ chunk, score }, index) => {
    const entry = track(chunk)
    entry.trace.rrfScore = score
    entry.trace.rank = index + 1
    return { ...chunk, _score: score }
  })

  if (fused.length > 0) {
    for (const chunk of fused) {
      track(chunk).trace.rank = track(chunk).trace.rank ?? fused.indexOf(chunk) + 1
    }
  }

  if (rerank && fused.length > 0) {
    const reranked = (await rerankChunks({
      chunks: fused,
      query: queryTexts.join(' '),
      topN: topK
    })) as BaseChunk[]
    const keptIds = new Set(reranked.map((r) => String(r.id)))
    for (const chunk of fused) {
      if (!keptIds.has(String(chunk.id))) {
        const entry = track(chunk)
        entry.trace.selected = false
        entry.trace.exclusionReason = 'removed_by_rerank'
      }
    }
    for (const chunk of reranked) {
      const entry = track(chunk)
      if (typeof chunk._rerankScore === 'number') entry.trace.rerankScore = chunk._rerankScore
    }
    fused = reranked
  }

  let totalTokens = 0
  const deduped: BaseChunk[] = []
  let budgetExhausted = false
  for (const r of fused) {
    if (budgetExhausted) {
      const entry = track(r)
      if (!entry.trace.selected && !entry.trace.exclusionReason) {
        entry.trace.exclusionReason = 'exceeds_token_budget'
      }
      continue
    }
    const text = r.text || r.content || ''
    const tokens = estimateTokens(text)
    if (totalTokens + tokens > MAX_TOTAL_TOKENS) {
      const entry = track(r)
      if (!entry.trace.selected && !entry.trace.exclusionReason) {
        entry.trace.exclusionReason = 'exceeds_token_budget'
      }
      budgetExhausted = true
      continue
    }
    deduped.push(r)
    totalTokens += tokens
  }

  const selectedIds: Array<string | number> = []
  deduped.forEach((chunk, index) => {
    const entry = track(chunk)
    entry.trace.selected = true
    entry.trace.exclusionReason = null
    entry.trace.rank = index + 1
    entry.trace.finalScore =
      entry.trace.rerankScore != null
        ? entry.trace.rerankScore
        : entry.trace.rrfScore != null
          ? entry.trace.rrfScore
          : (chunk._score ?? null)
    selectedIds.push(chunk.id)
  })

  if (deduped.length > 0) {
    try {
      const docs = await getAllResearchDocuments(projectId)
      const titleById = new Map<string, string | undefined>(
        docs.map(
          (d: { id: string; title?: string; fileName?: string; name?: string }) =>
            [String(d.id), d.title || d.fileName || d.name] as const
        )
      )
      for (const r of deduped) {
        r.documentTitle = titleById.get(String(r.documentId)) || r.heading || r.documentTitle
      }
      for (const entry of tracked.values()) {
        const title = titleById.get(String(entry.chunk.documentId))
        if (title) {
          entry.trace.documentTitle = title
          if (entry.trace.provenance) {
            entry.trace.provenance.locationLabel = locationLabelFor(entry.chunk, title)
          }
        }
      }
    } catch {
      // Title enrichment is best-effort
    }
  }

  const selectedSet = new Set(deduped.map((c) => String(c.id)))
  const orderedSelected = deduped
    .map((chunk) => tracked.get(String(chunk.id)))
    .filter(Boolean) as TrackedCandidate[]
  const orderedExcluded = [...tracked.values()]
    .filter((entry) => !selectedSet.has(String(entry.trace.chunkId)))
    .sort((a, b) => (b.trace.rrfScore || 0) - (a.trace.rrfScore || 0))
  const candidates = [...orderedSelected, ...orderedExcluded].map((entry) => entry.trace)

  const trace: RetrievalTrace = {
    query: queryTexts.join(' '),
    projectId,
    scope: {
      projectId,
      documentIds: Array.isArray(documentIds) ? documentIds : [],
      topK,
      rerank: rerank === true
    },
    startedAt,
    durationMs: Math.max(0, Date.now() - startedMs),
    config: { ...baseConfig, semanticEnabled },
    counts: {
      candidates: candidates.length,
      selected: selectedIds.length,
      lexicalCandidates,
      semanticCandidates
    },
    budget: { maxTokens: MAX_TOTAL_TOKENS, usedTokens: totalTokens },
    candidates,
    selectedChunkIds: selectedIds,
    persisted: false
  }

  return { chunks: deduped, trace }
}

export async function multiHopRetrieval(options: MultiHopOptions): Promise<BaseChunk[]> {
  const result = await multiHopRetrievalWithTrace(options)
  return result.chunks
}
