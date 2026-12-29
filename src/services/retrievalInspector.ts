import Dexie from 'dexie'
import { db } from './db-core'
import { multiHopRetrievalWithTrace } from './ragMultiHopRetrieval'
import type { RetrievalInspector, RetrievalTrace } from '../types/writingQuality'

/**
 * RetrievalInspector (P4.3): wraps multi-hop retrieval and returns a
 * lightweight trace (IDs, scores, ranks, counts, timings, budget, exclusions,
 * config version). The default path is in-memory only; a trace is persisted
 * only when the caller explicitly sets `scope.persist = true` (inspect/debug/
 * eval surfaces). Trace candidates never carry chunk text.
 */

export interface RetrievalTraceRow {
  id?: number
  projectId: string | number
  query: string
  createdAt: string
  trace: RetrievalTrace
}

export interface InspectScope {
  projectId?: string | number | null
  documentIds?: (string | number)[]
  topK?: number
  rerank?: boolean
  persist?: boolean
  [key: string]: unknown
}

export async function saveRetrievalTrace(trace: RetrievalTrace): Promise<RetrievalTraceRow> {
  if (trace.projectId == null) {
    throw new Error('Cannot persist a retrieval trace without a projectId.')
  }
  const persistedTrace: RetrievalTrace = { ...trace, persisted: true }
  const row: RetrievalTraceRow = {
    projectId: trace.projectId,
    query: trace.query,
    createdAt: new Date().toISOString(),
    trace: persistedTrace
  }
  row.id = (await db.retrievalTraces.add(row)) as number
  return row
}

export async function listRetrievalTraces(
  projectId: string | number,
  limit = 50
): Promise<RetrievalTraceRow[]> {
  return (await db.retrievalTraces
    .where('[projectId+createdAt]')
    .between([projectId, Dexie.minKey], [projectId, Dexie.maxKey])
    .reverse()
    .limit(Math.max(0, limit))
    .toArray()) as RetrievalTraceRow[]
}

export async function deleteRetrievalTrace(id: number): Promise<void> {
  await db.retrievalTraces.delete(id)
}

export interface TraceCitation {
  chunkId: string | number
  documentId?: string | number | null
  documentTitle: string
  heading?: string | null
  snippet: string
}

interface TraceChunkRow {
  documentId?: string | number | null
  documentTitle?: string
  heading?: string | null
  text?: string
  content?: string
}

/**
 * Resolve selected trace chunks to short source snippets for the recall-test
 * surface. Trace records themselves never persist chunk text.
 */
export async function citationsForTrace(trace: RetrievalTrace): Promise<TraceCitation[]> {
  const out: TraceCitation[] = []
  for (const id of trace?.selectedChunkIds || []) {
    let chunk: TraceChunkRow | undefined
    try {
      chunk = (await db.researchChunks.get(id as never)) as TraceChunkRow | undefined
      if (!chunk && typeof id === 'string' && /^\d+$/.test(id)) {
        chunk = (await db.researchChunks.get(Number(id) as never)) as TraceChunkRow | undefined
      }
    } catch {
      chunk = undefined
    }
    const candidate = (trace.candidates || []).find((c) => String(c.chunkId) === String(id))
    if (!chunk && !candidate) continue
    out.push({
      chunkId: id,
      documentId: chunk?.documentId ?? candidate?.documentId ?? null,
      documentTitle:
        candidate?.documentTitle ||
        chunk?.documentTitle ||
        candidate?.heading ||
        chunk?.heading ||
        'Unknown source',
      heading: chunk?.heading ?? candidate?.heading ?? null,
      snippet: String(chunk?.text || chunk?.content || '').slice(0, 300)
    })
  }
  return out
}

export function createRetrievalInspector(): RetrievalInspector {
  return {
    async inspect(query: string, scope: Record<string, unknown> = {}): Promise<RetrievalTrace> {
      const typedScope = scope as InspectScope
      const projectId = typedScope.projectId ?? null
      if (projectId == null || !query || !String(query).trim()) {
        const now = new Date()
        return {
          query: String(query || ''),
          projectId: projectId as string | number | null,
          scope: { ...typedScope },
          startedAt: now.toISOString(),
          durationMs: 0,
          config: {
            retriever: 'multi-hop-hybrid',
            indexConfigVersion: 'kb-index-v1',
            embeddingModel: null,
            lexicalEnabled: true,
            semanticEnabled: false,
            rerankEnabled: typedScope.rerank === true
          },
          counts: { candidates: 0, selected: 0, lexicalCandidates: 0, semanticCandidates: 0 },
          budget: { maxTokens: null, usedTokens: 0 },
          candidates: [],
          selectedChunkIds: [],
          persisted: false
        }
      }
      const { trace } = await multiHopRetrievalWithTrace({
        queries: [String(query)],
        projectId: projectId as string | number,
        documentIds: typedScope.documentIds,
        topK: typedScope.topK,
        rerank: typedScope.rerank === true
      })
      const { persist, ...scopeWithoutPersist } = typedScope
      trace.projectId = projectId as string | number
      trace.scope = { ...scopeWithoutPersist, projectId }
      trace.persisted = false
      if (persist === true) {
        const saved = await saveRetrievalTrace(trace)
        trace.persisted = true
        trace.persistedTraceId = saved.id ?? null
      }
      return trace
    }
  }
}

export const retrievalInspector = createRetrievalInspector()
