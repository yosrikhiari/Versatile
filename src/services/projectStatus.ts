import { db } from './db-core'
import { getAnalysisQueueStats } from './analysisQueue'
import { listAnalysisRuns } from './analysisEvidence'
import { listPromoteDrafts } from './promoteActionService'
import { listKnowledgeJobs } from './knowledgeBase'
import { countByStatus, getAllResearchDocuments } from './researchDb'
import { listEvidenceFindings } from './analysisEvidence'
import { countWords, stripHtmlBlock } from '../utils/textUtils'
import type {
  GenerationCallRecord,
  ProjectStatusProvider,
  ProjectStatusSnapshot,
  StatusSnapshotItem
} from '../types/writingQuality'

/**
 * Read-only project status provider (P5.1/P5.3).
 *
 * Aggregates authoritative local sources into derive-only snapshot items with
 * deep links. It never writes. Each card is isolated: one failing/missing
 * source becomes an `unknown` item for that card without breaking the hub.
 */

interface StatusSectionRow {
  id?: string | number
  wordCount?: number
  content?: string
}

interface StatusSubsectionRow {
  id?: string | number
  wordCount?: number
  content?: string
}

interface StatusStage {
  status?: string
  error?: string | null
}

interface StatusGenRun {
  updatedAt?: number
  pauseReason?: string | null
  pauseDetail?: string | null
  state?: {
    version?: number
    phase?: string
    currentStage?: string
    pauseReason?: string | null
    pauseDetail?: string | null
    stages?: Record<string, StatusStage>
  }
}

interface StatusAnalysisRun {
  status?: string
  error?: string | null
}

interface StatusResearchDoc {
  id?: string | number
  archivedAt?: string | null
  kbStatus?: string
}

interface StatusKnowledgeJob {
  status?: string
  documentId?: string | number
}

interface StatusChunkRow {
  documentId?: string | number
  embeddingStatus?: string
}

interface StatusFinding {
  evidenceStatus?: string
}

interface StatusPromoteDraft {
  status?: string
}

export interface ProjectStatusLoaders {
  loadSections: (projectId: string | number) => Promise<StatusSectionRow[]>
  loadSubsections: (projectId: string | number) => Promise<StatusSubsectionRow[]>
  loadGenRun: (projectId: string | number) => Promise<StatusGenRun | null>
  loadAnalysisQueueStats: (projectId: string | number) => Promise<{
    total: number
    pending: number
    running: number
    completed: number
    failed: number
    totalProgress: number
  }>
  loadAnalysisRuns: (projectId: string | number) => Promise<StatusAnalysisRun[]>
  loadResearchDocuments: (projectId: string | number) => Promise<StatusResearchDoc[]>
  loadChunks: (projectId: string | number) => Promise<StatusChunkRow[]>
  loadChunkStatus: (projectId: string | number) => Promise<Record<string, number>>
  loadKnowledgeJobs: (projectId: string | number) => Promise<StatusKnowledgeJob[]>
  loadFindings: (projectId: string | number) => Promise<StatusFinding[]>
  loadPromoteDrafts: (projectId: string | number) => Promise<StatusPromoteDraft[]>
  loadLedgerRows: (projectId: string | number) => Promise<GenerationCallRecord[]>
}

const STALE_RUN_MS = 30 * 60 * 1000

const defaultLoaders: ProjectStatusLoaders = {
  loadSections: (projectId) =>
    db.sections
      .where('projectId')
      .equals(projectId as never)
      .toArray() as Promise<StatusSectionRow[]>,
  loadSubsections: (projectId) =>
    db.subsections
      .where('projectId')
      .equals(projectId as never)
      .toArray() as Promise<StatusSubsectionRow[]>,
  loadGenRun: (projectId) =>
    db.genRuns
      .where('projectId')
      .equals(projectId as never)
      .first() as Promise<StatusGenRun | null>,
  loadAnalysisQueueStats: (projectId) => getAnalysisQueueStats(projectId as unknown as string),
  loadAnalysisRuns: (projectId) => listAnalysisRuns(projectId) as Promise<StatusAnalysisRun[]>,
  loadResearchDocuments: (projectId) =>
    getAllResearchDocuments(projectId) as Promise<StatusResearchDoc[]>,
  loadChunks: (projectId) =>
    db.researchChunks
      .where('projectId')
      .equals(projectId as never)
      .toArray() as Promise<StatusChunkRow[]>,
  loadChunkStatus: (projectId) => countByStatus(projectId),
  loadKnowledgeJobs: (projectId) => listKnowledgeJobs(projectId) as Promise<StatusKnowledgeJob[]>,
  loadFindings: (projectId) => listEvidenceFindings(projectId) as Promise<StatusFinding[]>,
  loadPromoteDrafts: (projectId) => listPromoteDrafts(projectId) as Promise<StatusPromoteDraft[]>,
  loadLedgerRows: (projectId) =>
    db.generationCallLedger
      .where('projectId')
      .equals(projectId as never)
      .toArray() as Promise<GenerationCallRecord[]>
}

function editorLink(projectId: string | number, panel: string): string {
  return `/editor/${projectId}?panel=${panel}`
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

async function safeItem(
  base: { id: string; kind: string; label: string; to: string },
  build: () => Promise<Omit<StatusSnapshotItem, 'id' | 'kind' | 'label' | 'to'>>,
  fallbackRef: StatusSnapshotItem['sourceRef'] = null
): Promise<StatusSnapshotItem> {
  try {
    const result = await build()
    return { ...base, sourceRef: fallbackRef, ...result }
  } catch (err) {
    return {
      ...base,
      status: 'unknown',
      detail: `Could not read ${base.label.toLowerCase()}: ${err instanceof Error ? err.message : String(err)}`,
      sourceRef: fallbackRef
    }
  }
}

function buildManuscriptItem(
  projectId: string | number,
  loaders: ProjectStatusLoaders
): Promise<StatusSnapshotItem> {
  return safeItem(
    {
      id: 'manuscript',
      kind: 'manuscript',
      label: 'Manuscript',
      to: editorLink(projectId, 'sections')
    },
    async () => {
      const [sections, subsections] = await Promise.all([
        loaders.loadSections(projectId),
        loaders.loadSubsections(projectId)
      ])
      const sceneCount = Array.isArray(subsections) ? subsections.length : 0
      let words = 0
      for (const sub of subsections || []) {
        const explicit = Number(sub?.wordCount)
        if (Number.isFinite(explicit) && explicit > 0) words += explicit
        else words += countWords(stripHtmlBlock(sub?.content || ''))
      }
      const sectionCount = Array.isArray(sections) ? sections.length : 0
      if (sceneCount === 0 && sectionCount === 0) {
        return { status: 'warn', detail: 'No scenes yet — start writing or open Chapters.' }
      }
      return {
        status: 'ok',
        detail: `${plural(sceneCount, 'scene')} across ${plural(sectionCount, 'chapter')} · ${words.toLocaleString()} words`
      }
    },
    { sourceKind: 'book', sourceId: projectId, projectId, locationLabel: 'Manuscript' }
  )
}

function buildGenerationItem(
  projectId: string | number,
  loaders: ProjectStatusLoaders
): Promise<StatusSnapshotItem> {
  return safeItem(
    {
      id: 'generation-run',
      kind: 'generation',
      label: 'Generation run',
      to: editorLink(projectId, 'story-generator')
    },
    async () => {
      const run = await loaders.loadGenRun(projectId)
      if (!run) return { status: 'unknown', detail: 'No saved run or checkpoint data.' }
      const state = run.state
      if (!state || state.version !== 2) {
        return {
          status: 'unknown',
          detail: 'Saved generation checkpoint has no readable v2 state.'
        }
      }
      const stages = state.stages || {}
      const failed = Object.entries(stages as Record<string, StatusStage>)
        .filter(([, value]) => ['failed', 'timeout'].includes(String(value?.status || '')))
        .map(([name, value]) => ({
          name,
          error: value?.error || `${name} stage ${value?.status}`
        }))
      const pauseReason = run.pauseReason || state.pauseReason || null
      const pauseDetail = run.pauseDetail || state.pauseDetail || ''
      const isPaused = state.phase === 'paused' || pauseReason != null
      const updatedAt = Number(run.updatedAt)
      const hasValidTimestamp = Number.isFinite(updatedAt) && updatedAt > 0
      const stale =
        hasValidTimestamp && Date.now() - updatedAt > STALE_RUN_MS && state.phase !== 'complete'
      const parts: string[] = []
      if (failed.length) {
        const first = failed[0]
        parts.push(`Stage failed: ${first.error}`)
      }
      if (isPaused) {
        parts.push(`Paused: ${pauseReason || 'unknown'}${pauseDetail ? ` (${pauseDetail})` : ''}`)
      } else if (!failed.length && (state.phase === 'writing' || state.phase === 'running')) {
        parts.push(`Running: ${state.currentStage || 'writing'}`)
      }
      if (!hasValidTimestamp) {
        parts.push('Checkpoint has no valid update timestamp.')
      } else if (stale) {
        const mins = Math.round((Date.now() - updatedAt) / 60000)
        parts.push(`Stale checkpoint: no update for ${mins} minutes.`)
      }
      if (!parts.length) return { status: 'ok', detail: 'Checkpoint is idle.' }
      const status = failed.length
        ? 'error'
        : !hasValidTimestamp
          ? 'unknown'
          : isPaused || stale
            ? 'warn'
            : 'running'
      return { status, detail: parts.join(' · ') }
    },
    {
      sourceKind: 'book',
      sourceId: projectId,
      projectId,
      locationLabel: 'Generation checkpoint'
    }
  )
}

function buildAnalysisItem(
  projectId: string | number,
  loaders: ProjectStatusLoaders
): Promise<StatusSnapshotItem> {
  return safeItem(
    {
      id: 'analysis-queue',
      kind: 'analysis',
      label: 'Analysis queue',
      to: editorLink(projectId, 'evidence')
    },
    async () => {
      const [stats, runs] = await Promise.all([
        loaders.loadAnalysisQueueStats(projectId),
        loaders.loadAnalysisRuns(projectId)
      ])
      const latest = Array.isArray(runs) ? runs[0] : null
      const failedRun = latest && latest.status === 'failed' ? latest : null
      const parts = [`${stats.pending} pending · ${stats.running} running · ${stats.failed} failed`]
      if (failedRun) parts.push(`Last analysis run failed: ${failedRun.error || 'unknown error'}`)
      const status =
        stats.failed > 0 || failedRun
          ? 'error'
          : stats.running > 0 || stats.pending > 0
            ? 'running'
            : 'ok'
      return { status, detail: parts.join(' · ') }
    },
    {
      sourceKind: 'book',
      sourceId: projectId,
      projectId,
      locationLabel: 'Analysis queue'
    }
  )
}

function buildKbItem(
  projectId: string | number,
  loaders: ProjectStatusLoaders
): Promise<StatusSnapshotItem> {
  return safeItem(
    {
      id: 'kb-indexing',
      kind: 'kb',
      label: 'Knowledge indexing',
      to: editorLink(projectId, 'knowledge')
    },
    async () => {
      const [docs, chunks, jobs] = await Promise.all([
        loaders.loadResearchDocuments(projectId),
        loaders.loadChunks(projectId),
        loaders.loadKnowledgeJobs(projectId)
      ])
      const activeDocs = (docs || []).filter(
        (d: StatusResearchDoc) => !d.archivedAt && d.kbStatus !== 'archived'
      )
      const activeIds = new Set(activeDocs.map((d: StatusResearchDoc) => String(d.id)))
      const activeChunks = (chunks || []).filter((c: StatusChunkRow) =>
        activeIds.has(String(c.documentId))
      )
      const activeJobs = (jobs || []).filter((j: StatusKnowledgeJob) =>
        activeIds.has(String(j.documentId))
      )
      if (!activeDocs.length && !activeChunks.length) {
        return { status: 'ok', detail: 'No knowledge sources imported.' }
      }
      const ready = activeChunks.filter((c) => c.embeddingStatus === 'READY').length
      const failedChunks = activeChunks.filter((c) => c.embeddingStatus === 'FAILED').length
      const pendingChunks = activeChunks.filter(
        (c) => c.embeddingStatus !== 'READY' && c.embeddingStatus !== 'FAILED'
      ).length
      const failedJobs = activeJobs.filter((j) => j.status === 'failed').length
      const failedDocs = activeDocs.filter((d: StatusResearchDoc) => d.kbStatus === 'failed').length
      const failed = failedChunks + failedJobs + failedDocs
      const indexingDocs = activeDocs.filter(
        (d: StatusResearchDoc) => d.kbStatus === 'indexing' || d.kbStatus === 'queued'
      )
      const activeJobDocs = new Set(
        activeJobs
          .filter((j) => j.status === 'running' || j.status === 'queued')
          .map((j) => String(j.documentId))
      )
      const stalledDocs = indexingDocs.filter(
        (d: StatusResearchDoc) => !activeJobDocs.has(String(d.id))
      ).length
      const total = activeChunks.length
      const parts = [`${plural(activeDocs.length, 'source')} · ${ready}/${total} chunks indexed`]
      if (failed > 0) parts.push(`${failed} failed`)
      if (pendingChunks > 0) parts.push(`${pendingChunks} pending`)
      if (stalledDocs > 0) parts.push(`${stalledDocs} stalled without an active job`)
      const status =
        failed > 0
          ? 'warn'
          : stalledDocs > 0
            ? 'warn'
            : pendingChunks > 0 || indexingDocs.length > 0
              ? 'running'
              : 'ok'
      return { status, detail: parts.join(' · ') }
    },
    {
      sourceKind: 'book',
      sourceId: projectId,
      projectId,
      locationLabel: 'Knowledge index'
    }
  )
}

function buildReviewItem(
  projectId: string | number,
  loaders: ProjectStatusLoaders
): Promise<StatusSnapshotItem> {
  return safeItem(
    {
      id: 'review-items',
      kind: 'review',
      label: 'Review items',
      to: editorLink(projectId, 'evidence')
    },
    async () => {
      const [findings, drafts] = await Promise.all([
        loaders.loadFindings(projectId),
        loaders.loadPromoteDrafts(projectId)
      ])
      const unresolved = (findings || []).filter(
        (f: StatusFinding) => f.evidenceStatus === 'unresolved'
      ).length
      const inferred = (findings || []).filter(
        (f: StatusFinding) => f.evidenceStatus === 'inferred'
      ).length
      const conflicts = (drafts || []).filter(
        (d: StatusPromoteDraft) => d.status === 'conflict'
      ).length
      const pendingDrafts = (drafts || []).filter(
        (d: StatusPromoteDraft) => d.status === 'draft'
      ).length
      const total = unresolved + conflicts + pendingDrafts
      if (!total && !inferred) return { status: 'ok', detail: 'No unresolved review items.' }
      const parts = []
      if (unresolved) parts.push(`${plural(unresolved, 'unresolved finding')}`)
      if (inferred) parts.push(`${plural(inferred, 'inferred finding')}`)
      if (conflicts) parts.push(`${plural(conflicts, 'promote conflict')}`)
      if (pendingDrafts) parts.push(`${plural(pendingDrafts, 'promote draft')}`)
      return { status: 'warn', detail: parts.join(' · ') }
    },
    {
      sourceKind: 'book',
      sourceId: projectId,
      projectId,
      locationLabel: 'Evidence findings'
    }
  )
}

function buildBudgetItem(
  projectId: string | number,
  loaders: ProjectStatusLoaders
): Promise<StatusSnapshotItem> {
  return safeItem(
    {
      id: 'budget-pauses',
      kind: 'budget',
      label: 'Budget pauses',
      to: editorLink(projectId, 'cost-dashboard')
    },
    async () => {
      const rows = await loaders.loadLedgerRows(projectId)
      const budgetRows = (rows || []).filter(
        (r: GenerationCallRecord) => r.pauseReason === 'budget_limit'
      )
      if (!budgetRows.length) return { status: 'ok', detail: 'No budget pauses recorded.' }
      const latest = budgetRows.reduce((a: GenerationCallRecord, b: GenerationCallRecord) =>
        (Number(a.timestamp) || 0) >= (Number(b.timestamp) || 0) ? a : b
      )
      const when = latest.timestamp ? new Date(latest.timestamp).toLocaleString() : 'unknown time'
      return {
        status: 'warn',
        detail: `Paused by budget limit (${plural(budgetRows.length, 'event')}); latest ${when}.`
      }
    },
    {
      sourceKind: 'book',
      sourceId: projectId,
      projectId,
      locationLabel: 'Generation call ledger'
    }
  )
}

export function createProjectStatusProvider(
  overrides: { loaders?: Partial<ProjectStatusLoaders> } = {}
): ProjectStatusProvider {
  const loaders: ProjectStatusLoaders = { ...defaultLoaders, ...(overrides.loaders || {}) }
  return {
    async getStatus(projectId: string | number): Promise<ProjectStatusSnapshot> {
      const generatedAt = new Date().toISOString()
      if (projectId == null) {
        return {
          projectId: projectId ?? '',
          generatedAt,
          items: [
            {
              id: 'project',
              kind: 'project',
              label: 'Project',
              status: 'unknown',
              detail: 'No project is selected.'
            }
          ]
        }
      }
      const items = await Promise.all([
        buildManuscriptItem(projectId, loaders),
        buildGenerationItem(projectId, loaders),
        buildAnalysisItem(projectId, loaders),
        buildKbItem(projectId, loaders),
        buildReviewItem(projectId, loaders),
        buildBudgetItem(projectId, loaders)
      ])
      return { projectId, generatedAt, items }
    }
  }
}

export const projectStatusProvider = createProjectStatusProvider()
