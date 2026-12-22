import { ref, reactive, computed, readonly } from 'vue'
import { useAutoPromptAdjuster } from './useAutoPromptAdjuster'
import {
  seedPromptAdjusterFromHistory,
  rehydratePromptAdjuster,
  clearAndSeedEvalStore
} from './generation/evalBootstrap'
import { duplicateRatio } from '../services/evalGates'
import { useProjectStore } from '../stores/projectStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useEvalStore } from '../stores/evalStore'
import { useStoryBibleStore } from '../stores/storyBibleStore'
import { useVolumeStore } from '../stores/volumeStore'
import { useManuscriptStore } from '../stores/manuscriptStore'
import { useBranchStore } from '../stores/branchStore'
import { useStoryDirector } from './useStoryDirector'
import { useEntityBootstrapper } from './useEntityBootstrapper'
import { useStoryWriter } from './useStoryWriter'
import { useStoryCritic } from './useStoryCritic'
import { useChapterGenerationSync } from './useChapterGenerationSync'
import { useStoryDocuments } from './useStoryDocuments'
import { useActivityLog } from './useActivityLog'
import { useEvalPersistence } from './useEvalPersistence'
import { langfuseService } from '../services/langfuseService'
import { generateRelationships } from './generation/generators/relationships'
import { groupNetworkByVolume } from './useVolumeGrouping'
import { scopeBibleToVolume } from '../services/volumeScope'
import { rollupProjectDigests } from '../services/generation/digestContext'

import { getFailedSubsections, batchCreatePlanStructure } from '../services/db-structure'
import {
  saveGenRun,
  clearGenRun,
  getGenRun,
  updateGenRunStage,
  runStageWithHeartbeat,
  makeInitialGenState,
  STAGE_IDLE_TIMEOUT_MS
} from '../services/db-generation'
import {
  isOllamaProvider,
  formatFullSpineEntry,
  compressSpine,
  fallbackSpineEntry,
  generateSpine
} from './generation/context/spine'
import {
  buildExistingEntitiesBlob,
  buildSceneEntitiesBlob,
  buildEmbeddingContext,
  selectRelevantPriorScenes,
  buildRetrievalContext,
  buildResearchContext
} from './generation/context/sceneContext'
import { buildRagOptions } from '../services/researchScope'
import { parallelWithLimit, computeSummary, buildEnhancedSynopsis } from './generation/utils'
import { CommitService } from './generation/commit'
import { ConsistencyService } from './generation/consistency'
import {
  createAbortScope,
  isAbortError,
  isFatalRunError,
  rethrowIfFatal,
  isConfigurationError
} from './generation/lifecycle'
import { createPauseGate } from '../utils/pauseGate'
import { acquireRunLock } from '../services/generation/runLock'
import { LiveDraftBridge, proseToHtml, countProseWords } from './generation/writing'
import { createSceneGate } from './generation/writing/sceneGate'
import { createParallelStrategy } from './generation/writing/parallelStrategy'
import { createBatchStrategy } from './generation/writing/batchStrategy'
import { WRITE_FAILURE_STREAK_ABORT } from './generation/writing/limits'
import { SceneInteractionService } from './generation/interaction'
import { SceneSpeculativeCache } from '../services/speculativeGenManager'
import { SessionBudgetExceededError } from '../services/aiProviderBudget'
import {
  surveyManuscript,
  briefForScene,
  neighbourContext,
  emptyReport,
  describeReport
} from './generation/continuation'
import { useDelegatorGeneration } from './generation/delegator'
import { useDriftTriggeredEval } from './useDriftTriggeredEval'
import { ActiveLearningBridge } from './generation/activeLearning'

import { getResumableRun } from './generation/checkpoint'
import { buildPreliminaryEdges } from './generation/graph'
import {
  finalizeStoryArtifacts,
  describeFinalizeReport
} from '../services/generation/finalizeArtifacts'
import { RunHealth, describeRunHealth } from '../services/generation/runHealth'
import { sectionsForScene } from './generation/sceneChunker'
import { mapPlanScenes } from '../services/generation/planScenes'
import { writeSceneAnalysis } from '../services/generation/sceneAnalysis'
import { buildSceneAnalysisInput } from '../services/generation/sceneAnalysisInput'
import {
  snapshotBeforeRun,
  saveRunStateSnapshot,
  archiveRun
} from '../services/generation/runArtifacts'
import { useStateSummarizer } from './useStateSummarizer'
// Run mechanics (batch math, prose guards, scoring, conflict detection) live
// in generation/runMechanics — pure and dependency-free. Re-exported at the
// bottom alongside the other test-facing helpers, so `mod.batchEndIndex`
// keeps working exactly as before.
import {
  runBatchLoop,
  batchEndIndex,
  assertProse,
  detectSceneConflicts,
  resolveSceneConflicts
} from './generation/runMechanics'
import { stripHtmlTags } from '../utils/textUtils'
import {
  appendRunLifecycleEvent,
  type RunLifecycleEvent,
  type RunLifecycleStep,
  type RunLedgerIdentity
} from '../services/generation/runLedger'
import type { GenerationCallRecord, PauseReason } from '../types/writingQuality'

const MAX_REJECTED_PATTERNS = 5

export function useVolumeStoryGenerator() {
  const settings = useSettingsStore()
  const progress = reactive({ current: 0, total: 0, sceneLabel: '', statusText: '' })
  const error = ref<string | null>(null)
  const volumeId = ref<string | null>(null)
  const scenePlan = ref<any[]>([])
  const chapterPlan = ref<any[]>([])
  const spineArray = ref<any[]>([])
  const spineContext = ref('')
  const writtenScenes = ref<any[]>([])
  const runCreatedSectionIds = ref<Set<string>>(new Set())
  const consistencyReport = ref<any | null>(null)
  const rejectedPatterns = ref<any[]>([])
  const syncPreview = ref<any[]>([])
  let structuredResults: any[] = []
  const hasPendingBatches = ref(false)
  /** Bumped after a run is written to `generatedStories`, so a panel can re-read its history. */
  const historyVersion = ref(0)
  const continuityFixesSkipped = ref(false)
  /** "Fix continuity issues" (opt-in, one-click runs only): rewrite what the audit flags. */
  const continuityFixesEnabled = ref(false)
  function skipContinuityFixes() {
    continuityFixesSkipped.value = true
    consistencyService.skipFixes()
  }
  const bibleChangesDiscovered = ref(0)
  // Scenes whose metadata went through entity sync — lets the health check tell
  // "sync never ran" from "sync ran and the story added nothing".
  const scenesSynced = ref(0)
  const pendingBatchStart = ref(0)
  const lastSyncedResultIndex = ref(0)
  const writeParams = ref<any | null>(null)

  // The run's research scope, held here rather than only on writeParams because
  // the plan-preview flow returns control to the user between startGeneration
  // and confirmPlan — writeParams does not exist yet at that point.
  const activeResearchScope = ref<any>(null)

  // The research sources this run should retrieve from, in the shape
  // buildRetrievalContext wants. Returns undefined when research is off or there
  // is no project, which is exactly the "continuity context only" path.
  function researchRagOptions() {
    const params = writeParams.value
    if (!params) return undefined
    return buildRagOptions(params.projectId, params.research)
  }

  // Research citations only, for paths that already have their own continuity
  // context (the continuation writer works from the prose on either side of the
  // gap, not from a retrieval pass).
  function researchCitationsFor(scene: any, projectId: any) {
    return buildResearchContext(scene, buildRagOptions(projectId, writeParams.value?.research))
  }

  const sceneReviewMode = ref(false)
  const autoMode = ref(false)
  const evalUnavailableCount = ref(0)
  const evalPersistence = useEvalPersistence()
  // Continuation runs (fill / extend / expand) add to an existing manuscript
  // rather than owning a pipeline run, so they carry their own busy flag instead
  // of driving the delegator's phase machine.
  const isContinuing = ref(false)
  const continuationReport = ref<any | null>(null)
  let activeContinuationLabel = 'Continuation'
  let activeContinuationIdentity: RunLedgerIdentity | null = null

  async function persistCritiqueEval(entry: any, pid: any, sceneTitle: any, subsectionId?: string) {
    if (!pid || !entry || entry.score == null) return
    try {
      await evalPersistence.saveRecord({
        projectId: pid,
        sceneId: subsectionId || String(entry.sceneIndex),
        evalType: 'critique',
        score: entry.score,
        dimensionScores: entry.dimensionScores || null,
        issues: entry.topIssues || null,
        workspaceType: workspaceType.value,
        sceneTitle: sceneTitle || null
      })
    } catch (err: any) {
      console.warn('[evalPersistence] save failed:', err)
    }
  }

  // Run-level cancellation.
  //
  // A volume is 130-230 LLM calls. Until now the only way to stop one was to
  // reload the page: `reset()` cleared the refs while in-flight fetches kept
  // running and completed writers kept writing into the store behind it.
  //
  // `options.signal` was already plumbed all the way to the providers — no
  // generation caller ever passed one. (Note it could not safely be passed
  // before: `onAbort` was block-scoped inside the providers' try blocks, so any
  // error raised while a signal was attached threw a ReferenceError that masked
  // the real one. That is fixed; this is now safe to turn on.)
  const abort = createAbortScope()
  function throwIfAborted() {
    abort.throwIfAborted()
  }
  const isCancelling = ref(false)

  // ─── Pause / continue ─────────────────────────────────────────────────────
  //
  // Distinct from stop, and deliberately so. Stopping aborts the in-flight
  // request and unwinds the run: the prose survives in the manuscript, but the
  // run's in-memory state does not, so picking it back up means a cold
  // `resumeGeneration` that rebuilds everything from the checkpoint and the DB.
  //
  // Pausing holds the writing loop at a scene boundary with all of that state
  // intact. Nothing is aborted, nothing is torn down, and continuing costs one
  // resolved promise. A checkpoint is still written at the moment of the pause,
  // so a pause that outlives the tab degrades to the cold-resume path rather
  // than losing the run.
  const pauseGate = createPauseGate()
  const isPaused = pauseGate.isPaused
  const pauseRequested = pauseGate.isRequested
  const pauseReason = ref<import('../types/writingQuality').PauseReason | null>(null)
  const pauseDetail = ref<string | null>(null)
  let activeRunLockRelease: (() => void) | null = null

  function releaseActiveRunLock() {
    if (activeRunLockRelease) {
      try {
        activeRunLockRelease()
      } catch {
        // best-effort
      }
      activeRunLockRelease = null
    }
  }

  async function claimRunLock(projectId: string | number | null | undefined) {
    if (!projectId) return { acquired: true as const }
    const handle = await acquireRunLock(projectId)
    if (!handle.acquired) {
      return {
        acquired: false as const,
        reason: 'duplicate-active-run',
        ownerId: handle.ownerId
      }
    }
    releaseActiveRunLock()
    activeRunLockRelease = handle.release
    return { acquired: true as const, ownerId: handle.ownerId }
  }

  /**
   * Drop any pause and wake whatever is parked on it.
   *
   * Every path that ends or restarts a run calls this. A waiter left behind is
   * a promise nothing will ever resolve, holding a whole generation loop.
   */
  function clearPauseState() {
    pauseGate.clear()
    pauseReason.value = null
    pauseDetail.value = null
  }

  /**
   * The guard every scene-writing loop passes through.
   *
   * The pause is taken before the abort check so that a stop issued while
   * paused still wins: `stop()` clears the gate, `wait()` returns, and
   * `throwIfAborted()` immediately below it throws.
   */
  async function gate() {
    await pauseGate.wait(async () => {
      // `writing` is the only phase with a PAUSED route, which is the point:
      // a run that has already left the writing loop has nothing to hold.
      if (!pauseReason.value) {
        pauseReason.value = 'user_pause'
        pauseDetail.value = 'Paused by user at a safe scene boundary.'
      }
      await advance('PAUSED')
      progress.statusText = 'Paused'
      // The pause may outlive the tab. Persisting here is what makes the cold
      // `resumeGeneration` path available as a fallback.
      const pid = writeParams.value?.projectId
      if (pid) commitService.persistCheckpoint(pid)
      void recordRunLifecycle('run-pause', 'paused', {
        projectId: pid,
        pauseReason: pauseReason.value,
        meta: { detail: pauseDetail.value }
      })
      if (currentTaskId) {
        actLog.appendThought(currentTaskId, 0, '\n? Generation paused by user.\n')
      }
    })
    throwIfAborted()
  }
  const runFailedScenes = ref(0)
  const currentSceneResult = ref<any | null>(null)
  const currentWriteIndex = ref(0)
  const inlineEvalEnabled = ref(false)
  const promptAdjuster = useAutoPromptAdjuster()
  const driftSceneEval = {
    evaluate: async (
      scene: any,
      _workspaceType: any,
      _scenePlanItem: any,
      _index: any,
      _projectId: any,
      _storyBible: any,
      _chapterLog: any,
      extraFocus: any
    ) => {
      if (!scene?.prose) return null
      return critic.evaluateScene({
        draft: scene.prose,
        sceneBrief: scene,
        storyBible: _storyBible,
        chapterLog: _chapterLog,
        existingEntitiesJson: null,
        focusInstructions: extraFocus
      })
    }
  }
  const driftTriggeredEval = useDriftTriggeredEval(driftSceneEval)
  // Declared here (not further down) because ActiveLearningBridge needs
  // workspaceType at construction — a later `const` would hit the TDZ.
  const projectStore = useProjectStore()
  const workspaceType = computed(() => projectStore.activeWorkspaceType)
  const evalStore = useEvalStore()
  const activeLearningBridge = new ActiveLearningBridge({
    promptAdjuster,
    workspaceType
  })
  const actLog = useActivityLog()
  const generationTraceId = ref<string | null>(null)
  const generationRunId = ref<string | null>(null)
  const generationCheckpointId = ref<string | null>(null)
  const generationSpanIds: Record<string, any> = {}
  let currentTaskId: any = null

  /**
   * Project/run/checkpoint identity for every generation call and lifecycle row
   * emitted by this run. `writeParams` carries the active (resumed or
   * continuation) identity; the refs are the fallback.
   */
  function currentRunLedger(projectId?: string | number | null): RunLedgerIdentity {
    const wp = writeParams.value || {}
    const runId =
      generationRunId.value ?? generationTraceId.value ?? wp.runId ?? generationTraceId ?? null
    const checkpointId =
      generationCheckpointId.value ??
      generationRunId.value ??
      generationTraceId.value ??
      wp.checkpointId ??
      wp.threadId ??
      runId
    return {
      projectId: projectId ?? wp.projectId ?? null,
      runId,
      checkpointId: checkpointId ?? null
    }
  }

  /** Best-effort run-controller lifecycle record for the ledger (P1.3). */
  let lifecycleFailureRunId: string | null = null
  function recordRunLifecycle(
    step: RunLifecycleStep,
    status: GenerationCallRecord['status'],
    options: {
      projectId?: string | number | null
      pauseReason?: PauseReason | null
      error?: string | null
      meta?: Record<string, unknown>
      identity?: RunLedgerIdentity
    } = {}
  ) {
    const identity = options.identity ?? currentRunLedger(options.projectId)
    if (step === 'run-start' || step === 'run-resume' || step === 'continuation-start') {
      lifecycleFailureRunId = null
    }
    const event: RunLifecycleEvent = {
      identity,
      step,
      status,
      pauseReason: options.pauseReason ?? null,
      error: options.error ?? null,
      meta: options.meta
    }
    return appendRunLifecycleEvent(event)
  }

  /** A failing run can pass through two catches; the ledger gets one failure row. */
  function recordRunFailureOnce(
    err: unknown,
    projectId: string | number | null | undefined,
    pauseReason: PauseReason | null
  ) {
    const key = currentRunLedger(projectId).runId ?? String(projectId ?? 'run')
    if (lifecycleFailureRunId === key) return
    lifecycleFailureRunId = key
    void recordRunLifecycle('run-fail', isAbortError(err) ? 'cancelled' : 'failed', {
      projectId,
      pauseReason,
      error: err instanceof Error ? err.message : String(err)
    })
  }

  const director = useStoryDirector()
  const bootstrapper = useEntityBootstrapper()
  const writer = useStoryWriter()
  const critic = useStoryCritic()

  const sync = useChapterGenerationSync()
  const storyBibleStore = useStoryBibleStore()
  const volumeStore = useVolumeStore()
  const manuscriptStore = useManuscriptStore()
  const storyDocuments = useStoryDocuments()
  const branchStore = useBranchStore()

  // The Delegator holds THESE instances (not a second set of its own), so the
  // session budget it wires is on the objects every generation call goes through.
  const delegatorApi = useDelegatorGeneration({
    director,
    writer,
    critic,
    sync,
    bootstrapper,
    storyDocuments
  })
  const phase = delegatorApi.memory.phase

  /** Every entity the plan names, so scoping can never hide someone a scene must cast. */
  function plannedEntityNames(): string[] {
    const names = new Set<string>()
    for (const s of (scenePlan.value as any[]) || []) {
      for (const n of s?.characters || []) if (n) names.add(String(n))
      if (s?.location) names.add(String(s.location))
    }
    return [...names]
  }

  /**
   * The entity blob handed to the writer, narrowed to the volume being written.
   *
   * This is rebuilt on every scene from `storyBibleStore`, which holds the whole
   * project — so writing volume 5 used to ship volume 1's entire cast with it.
   * The narrowing reads the same `volumeEntities` rows the Story Network groups
   * by, so what the volume box shows is what the model is told about.
   *
   * Falls back to the full cast whenever scoping cannot be trusted: one volume,
   * no assignments, or a filter that would leave the writer with nobody.
   */
  async function scopedEntitiesBlob(projectId: any) {
    try {
      const scoped = await scopeBibleToVolume({
        projectId,
        volumeId: volumeId.value,
        characters: storyBibleStore.characters as any[],
        locations: storyBibleStore.locations as any[],
        plotThreads: storyBibleStore.plotThreads as any[],
        alwaysInclude: plannedEntityNames()
      })
      if (scoped.scoped) {
        console.info(
          `[useVolumeStoryGenerator] entity context scoped to volume ${volumeId.value}: ` +
            `${scoped.omitted} entit${scoped.omitted === 1 ? 'y' : 'ies'} from other volumes withheld`
        )
      }
      return buildExistingEntitiesBlob(scoped.characters, scoped.locations, scoped.plotThreads)
    } catch (err) {
      console.warn('[useVolumeStoryGenerator] volume scoping failed; using full cast:', err)
      return buildExistingEntitiesBlob(
        storyBibleStore.characters,
        storyBibleStore.locations,
        storyBibleStore.plotThreads
      )
    }
  }

  /**
   * Re-point the run's session budget at the work that was actually requested.
   *
   * `useDelegatorGeneration` builds one `SessionBudget` per generator, with the
   * single-exchange defaults, and shares it with the director, writer and critic
   * by reference. Nothing resized it, so the ceiling that made sense for one
   * chat turn was also the ceiling for a ten-volume novel.
   *
   * @param {{chapters: number, scenes: number}} size Work this run will do.
   */
  function sizeSessionBudget(size: { chapters: number; scenes: number }) {
    const budget = delegatorApi.memory.instances.sessionBudget
    if (!budget) return null
    budget.configureForRun({ ...size, localProvider: isOllamaProvider() })
    // The Delegator was handed this composable's director/writer/critic at
    // construction and wired the budget onto them, so there is one instance
    // set and one budget. (It used to build its own set, wire the budget there,
    // and this function re-assigned it onto the real ones — a seam that, when
    // either half was forgotten, produced a limit that capped nothing.)
    return budget
  }

  /** Chapters and scenes implied by a run request, for budgeting. */
  function runSizeFor(structureSpec: any, singleChapter?: boolean) {
    if (structureSpec) {
      return {
        chapters: structureSpec.chapters,
        scenes: structureSpec.chapters * structureSpec.scenesPerChapter
      }
    }
    if (singleChapter) return { chapters: 1, scenes: 1 }
    // Freeform: the director decides the shape, so size for the largest plan it
    // is allowed to return rather than guessing low and truncating the book.
    return { chapters: 12, scenes: 36 }
  }

  /**
   * Record a digest + entity states for a just-committed scene, best-effort.
   *
   * This is what feeds the earlier-chapters context on later runs: without
   * it, only the backfill queue (which may never run) populates digests and
   * the writer's long memory is just the last-20 log. Never throws — a
   * digest failure must not fail a written scene. Not awaited by callers
   * for the same reason; failures land in console, not in the run.
   */
  function recordSceneDigest(args: {
    projectId: any
    subsectionId: any
    chapterNumber?: number | null
    prose?: string
    structured?: any
    scene?: any
  }): void {
    if (!args.projectId || !args.subsectionId) return
    writeSceneAnalysis(buildSceneAnalysisInput(args)).catch((err: any) => {
      console.warn('[useVolumeStoryGenerator] scene digest not recorded:', err?.message || err)
    })
  }

  /**
   * Turn a run failure into something the author can act on.
   *
   * "An unknown error occurred" was the whole report for a run that had spent
   * ten hours and written nothing. What matters is how far it got and whether
   * the work already on disk can be picked back up — a budget stop leaves a
   * resumable draft, which is a completely different situation from a crash.
   */
  function describeRunFailure(err: any) {
    const written = writtenScenes.value.filter(Boolean).length
    const total = scenePlan.value.length
    const progressNote = total ? ` Wrote ${written} of ${total} scene(s).` : ''

    if (isAbortError(err)) return `Generation stopped.${progressNote}`
    if (isConfigurationError(err)) {
      // Actionable, and stated once — not three hundred times in the console.
      return (
        `${err.message}\n\n` +
        `Generation stopped immediately, so nothing was wasted.${progressNote} ` +
        `Either add that key, or point Story Generation at your local model in Settings > AI Providers.`
      )
    }
    if (err?.name === 'SessionBudgetExceededError' || err instanceof SessionBudgetExceededError) {
      return (
        `Generation stopped — this run hit its size ceiling (${err.reason || 'budget exceeded'}).` +
        `${progressNote} Everything written so far is saved; use Continue drafting to finish the rest.`
      )
    }
    const raw = err?.message || 'Generation failed during initial phases'
    const lower = String(raw).toLowerCase()
    if (lower.includes('ollama gpu error') || lower.includes('cuda') || lower.includes('ptx jit')) {
      return (
        `${raw}\n\nThe local model could not run on your GPU.${progressNote} ` +
        `Retry the scene, or set the Writer role to CPU in Settings > AI Providers (or start Ollama with OLLAMA_INTEL_GPU=1).`
      )
    }
    if (
      lower.includes('fetch failed') ||
      lower.includes('econn') ||
      lower.includes('network') ||
      lower.includes('timeout') ||
      /\b(?:http|status|error)\D{0,4}5\d{2}\b/.test(lower) ||
      /\b5\d{2}\b/.test(lower)
    ) {
      return (
        `${raw}\n\n${progressNote ? `${progressNote.trim()} ` : ''}` +
        `Completed scenes stay saved. Check that the AI provider is running, then retry the scene.`
      )
    }
    return raw + progressNote
  }
  function classifyPauseReason(err: unknown): PauseReason {
    if (!err) return 'unknown'
    const detail = err as { message?: unknown; name?: unknown; status?: number } | null
    const msg = String(detail?.message || err || '').toLowerCase()
    const name = String(detail?.name || '').toLowerCase()
    if (
      name === 'sessionbudgetexceedederror' ||
      msg.includes('budget exceeded') ||
      msg.includes('budget limit')
    )
      return 'budget_limit'
    if (msg.includes('rate limit') || msg.includes('429') || detail?.status === 429)
      return 'rate_limit'
    if (
      msg.includes('context limit') ||
      msg.includes('context window') ||
      msg.includes('too many tokens') ||
      msg.includes('token limit')
    )
      return 'context_limit'
    if (msg.includes('guardrail') || msg.includes('blocked by guardrail')) return 'guardrail_block'
    if (
      msg.includes('provider') ||
      msg.includes('ollama') ||
      msg.includes('cuda') ||
      msg.includes('ptx jit') ||
      msg.includes('api key') ||
      msg.includes('network') ||
      msg.includes('fetch failed') ||
      msg.includes('econn') ||
      msg.includes('timeout') ||
      /\b(?:http|status|error)\D{0,4}5\d{2}\b/.test(msg)
    )
      return 'provider_error'
    return 'unknown'
  }

  // Streams each scene into its own manuscript subsection as it is written and
  // keeps the editor pointed at the scene currently being drafted. Without this
  // the editor showed nothing until the user hunted down the generated scene by
  // hand — and the only live view was a shared preview buffer that parallel
  // scenes overwrote at random.
  const followInEditor = ref(true)
  const liveDraft = new LiveDraftBridge(manuscriptStore, { enabled: followInEditor.value })

  const commitService = new CommitService({
    writeParams,
    volumeId,
    scenePlan,
    chapterPlan,
    spineArray,
    spineContext,
    autoMode,
    writtenScenes,
    lastSyncedResultIndex,
    progress,
    manuscriptStore,
    getGenRun,
    saveGenRun,
    makeInitialGenState,
    runCreatedSectionIds,
    generationTraceId,
    generationRunId,
    generationCheckpointId,
    getPauseState: () => ({ reason: pauseReason.value, detail: pauseDetail.value }),
    runHealth: () => runHealth
  })

  const consistencyService = new ConsistencyService({
    writeParams,
    scenePlan,
    chapterPlan,
    spineArray,
    autoMode,
    fixesEnabled: continuityFixesEnabled,
    writtenScenes,
    consistencyReport,
    phase,
    progress,
    storyBibleStore,
    critic,
    writer,
    manuscriptStore,
    updateGenRunStage,
    actLog
  })

  const sceneInteractionService = new SceneInteractionService({
    writeParams,
    scenePlan,
    phase,
    // Phase changes go through the machine. The service used to assign
    // `phase.value` directly — same ref, so the transitions were real but
    // invisible to `delegator.history`, the activity log and the budget gate.
    dispatch: (event: string, payload?: any) => delegatorApi.dispatch(event, payload),
    progress,
    writer,
    sync,
    actLog,
    writtenScenes,
    structuredResults,
    hasPendingBatches,
    pendingBatchStart,
    manuscriptStore,
    storyBibleStore,
    commitService,
    rejectedPatterns,
    autoMode,
    sceneReviewMode,
    currentSceneResult,
    currentWriteIndex,
    lastSyncedResultIndex,
    syncPreview,
    bibleChangesDiscovered,
    currentTaskId,
    volumeId,
    consistencyService
  })
  ;(sceneInteractionService as any).onWriteNextBatch = (i: any) => writeNextBatch(i)
  ;(sceneInteractionService as any).onCompleteGeneration = (pid: any) => completeGeneration(pid)

  // Speculative generation cache: best-effort prefetch of next scene while the
  // user reviews the current one in scene-review mode.
  const speculativeCache = new SceneSpeculativeCache()

  // Observability for the above. A silent best-effort cache is indistinguishable
  // from a broken one — this one threw on every call for as long as it existed.
  const prefetchStats = reactive({ hits: 0, misses: 0, lastError: '' as string })

  // Whether this run is actually delivering. Every stage below degrades to a
  // valid-looking empty value rather than failing, which is deliberate and
  // mostly correct — but it left nothing able to observe that a run wrote
  // thirteen scenes of 45%-duplicate prose against a story bible that never
  // changed. See services/generation/runHealth.ts.
  const runHealth = new RunHealth()
  const runHealthViolations = ref<any[]>([])
  const stateSummarizer = useStateSummarizer()
  /** Bible changes discovered across the run — an invariant input, not a stat. */

  // Wire locally-constructed services into Delegator memory so tool wrappers
  // (commitTool, consistencyTool, sceneTool) can reach them via memory.instances.*
  const { memory } = delegatorApi
  ;(memory.instances as any).commitService = commitService
  ;(memory.instances as any).consistencyService = consistencyService
  ;(memory.instances as any).sceneInteractionService = sceneInteractionService

  function logRejectedPattern(context: any, prose: any) {
    rejectedPatterns.value.push({ context, prose, timestamp: Date.now() })
    if (rejectedPatterns.value.length > MAX_REJECTED_PATTERNS) {
      rejectedPatterns.value = rejectedPatterns.value.slice(-MAX_REJECTED_PATTERNS)
    }
  }

  // Lightweight checkpoint of an in-progress one-click run. Stores the plan +
  // progress markers (not prose — that's already in subsections) so an
  // interrupted draft can be detected and, later, resumed.

  // Resume an interrupted one-click run. Truth comes from the DB (which
  // subsections already hold prose), NOT the checkpoint counter — so we only
  // ever fill scenes that are still empty and never overwrite written prose.
  async function resumeGeneration({ projectId, onChunk }: any) {
    if (phase.value !== 'idle') return { resumed: false, reason: 'busy' }

    const existingRun = await getGenRun(projectId)
    if (!existingRun || !existingRun.state) return { resumed: false, reason: 'no-checkpoint' }

    const state = existingRun.state
    const previousPauseReason: PauseReason | null = (state.pauseReason ??
      existingRun.pauseReason ??
      null) as PauseReason | null
    const plan = Array.isArray(state.scenePlan) ? state.scenePlan : []
    const chapters = Array.isArray(state.chapterPlan) ? state.chapterPlan : []
    if (plan.length === 0 || chapters.length === 0) {
      return { resumed: false, reason: 'invalid-checkpoint' }
    }

    const lockClaim = await claimRunLock(projectId)
    if (!lockClaim.acquired) {
      return { resumed: false, reason: 'duplicate-active-run' }
    }

    // Clear and seed evalStore from persisted history for project-scoped eval tracking
    await clearAndSeedEvalStore(projectId, evalStore)

    // Resume never touched the abort scope at all, so resuming after a stop
    // inherited the stop: `writeNextBatch` hit its first guard and threw, and
    // the panel reported a failed resume on a perfectly resumable run.
    abort.renew()
    isCancelling.value = false
    clearPauseState()
    speculativeCache.flush()
    liveDraft.reset()
    // A resumed run re-audits from the top the first time it reaches a
    // chapter boundary; the scenes it restores were audited by a run that is
    // gone.
    consistencyService.auditedUpTo = 0

    const resumedRunId =
      state.runId ??
      existingRun.runId ??
      generationTraceId.value ??
      `vol-gen-${projectId}-${Date.now()}`
    const resumedCheckpointId =
      state.checkpointId ?? state.threadId ?? existingRun.checkpointId ?? resumedRunId
    generationTraceId.value = resumedRunId
    generationRunId.value = resumedRunId
    generationCheckpointId.value = resumedCheckpointId
    pauseReason.value = null
    pauseDetail.value = null

    // The manuscript must still be loaded so we can read existing prose
    const subs: any[] = manuscriptStore.subsections as any[]
    const subById = new Map(subs.map((s: any) => [s.id, s]))
    // Subsections in the plan must exist in the manuscript store — if the
    // volume structure changed after the plan was saved, bail out immediately.
    const missingIds = plan.filter((s: any) => s.subsectionId && !subById.has(s.subsectionId))
    if (missingIds.length > 0) {
      releaseActiveRunLock()
      return { resumed: false, reason: 'subsection-count-mismatch' }
    }
    const summaryBySub = new Map(
      (state.writtenMeta || []).map((m: any) => [m.subsectionId, m.summary])
    )

    // Rebuild the section grouping exactly as confirmPlan created it, reusing the
    // existing section rows (found via each scene's subsectionId → parent section)
    const sections: any[] = []
    let offset = 0
    for (const chapter of chapters) {
      const count = (chapter.scenes && chapter.scenes.length) || 0
      const group = plan.slice(offset, offset + count)
      offset += count
      if (group.length === 0) continue
      const firstSub = subById.get(group[0].subsectionId)
      const sectionId = firstSub?.sectionId
      if (!sectionId) {
        releaseActiveRunLock()
        return { resumed: false, reason: 'manuscript-mismatch' }
      }
      sections.push({
        id: sectionId,
        scenes: group,
        subsectionIds: group.map((g: any) => g.subsectionId),
        chapterMeta: chapter
      })
    }

    // Reconstruct already-written scenes from DB prose, stopping at the first
    // empty scene — that empty scene is where we resume.
    const rebuilt = []
    let resumeIndex = plan.length
    for (let i = 0; i < plan.length; i++) {
      const scene = plan[i]
      const sub = subById.get(scene.subsectionId)
      const prose = sub?.content
      if (prose && prose.trim()) {
        rebuilt.push({
          title: scene.title || `Scene ${scene.sceneNumber}`,
          prose,
          summary:
            summaryBySub.get(scene.subsectionId) ||
            prose.slice(0, 150).replace(/\s+\S*$/, '') + '...',
          characters: scene.charactersPresent || scene.characters || [],
          location: scene.location || '',
          sceneNumber: scene.sceneNumber,
          subsectionId: scene.subsectionId
        })
      } else {
        resumeIndex = i
        break
      }
    }
    if (resumeIndex >= plan.length) {
      // Everything is already written — nothing to resume
      await clearGenRun(projectId)
      releaseActiveRunLock()
      return { resumed: false, reason: 'already-complete' }
    }

    // Size the budget for the work that is actually LEFT. A resumed run starts
    // with fresh counters, so budgeting it for the whole book would let it
    // overrun; budgeting it for the remainder is what the run will spend.
    sizeSessionBudget({ chapters: chapters.length, scenes: plan.length - resumeIndex })

    // Restore run state
    scenePlan.value = plan
    chapterPlan.value = chapters
    spineArray.value = Array.isArray(state.spineArray) ? state.spineArray : []
    spineContext.value = state.spineContext || ''
    volumeId.value = state.volumeId || null
    writtenScenes.value = rebuilt
    autoMode.value = true
    rejectedPatterns.value = []
    structuredResults = []
    lastSyncedResultIndex.value = 0
    hasPendingBatches.value = false
    pendingBatchStart.value = 0
    runFailedScenes.value = 0
    error.value = null
    progress.total = plan.length
    progress.current = resumeIndex

    currentTaskId = actLog.addTask({ name: 'Story Generator (resumed)', type: 'generation' })

    const storyDocuments = useStoryDocuments()
    const storyBibleDocs = await storyDocuments.getStoryDocumentContext(projectId)

    writeParams.value = {
      projectId,
      runId: resumedRunId,
      checkpointId: resumedCheckpointId,
      threadId: resumedCheckpointId,
      storyArc: state.storyArc || null,
      storyContract: state.storyContract || '',
      synopsis: state.synopsis || '',
      onChunk,
      sections,
      storyBibleDocs,
      // Restored from the checkpoint so a resumed run keeps drawing on the same
      // sources. Checkpoints written before this field existed have none, and
      // fall back to the global preference rather than losing research entirely.
      research: state.research ?? null
    }
    activeResearchScope.value = writeParams.value.research

    // Seed prompt adjuster from persisted eval history for cross-run learning
    await seedPromptAdjusterFromHistory(projectId, workspaceType.value, promptAdjuster)

    // The plan, structure and spine all survive in the checkpoint, so this run
    // is genuinely already at `writing`. Dispatching SPINE_GENERATED from `idle`
    // (as this did) has no route — it threw before the first scene, and the
    // panel's catch swallowed it, so Resume appeared to do nothing at all.
    delegatorApi.restorePhase('writing', 'resumed from checkpoint')
    void recordRunLifecycle('run-resume', 'resumed', {
      projectId,
      meta: {
        mode: 'checkpoint',
        fromIndex: resumeIndex,
        total: plan.length,
        previousPauseReason
      }
    })
    try {
      if (settings.orchestrator === 'langgraph') {
        await runStageWithHeartbeat(
          projectId,
          'prose',
          (heartbeat) => {
            const params = {
              ...writeParams.value,
              onChunk: (payload: any) => {
                heartbeat(payload?.scene?.title || `scene ${payload?.sceneIndex ?? ''}`)
                onChunk?.(payload)
              }
            }
            return runGraphGeneration(params, {
              mode: settings.orchestratorMode,
              threadId: resumedCheckpointId,
              resume: true
            })
          },
          undefined,
          abort.signal()
        )
      } else {
        await writeNextBatch(resumeIndex)
      }
      return { resumed: true, from: resumeIndex, total: plan.length }
    } catch (err: any) {
      if (isAbortError(err)) {
        releaseActiveRunLock()
      } else {
        pauseReason.value = pauseReason.value ?? classifyPauseReason(err)
        pauseDetail.value = pauseDetail.value ?? (err?.message || 'Resume failed')
        await commitService.persistCheckpoint(projectId)
        releaseActiveRunLock()
      }
      void recordRunLifecycle('run-fail', isAbortError(err) ? 'cancelled' : 'failed', {
        projectId,
        pauseReason: pauseReason.value,
        error: err?.message || 'Resume failed'
      })
      await delegatorApi
        .dispatch('ERROR', { error: err, message: err.message || 'Resume failed' })
        .catch(() => {})
      error.value = err.message || 'Resume failed'
      return { resumed: false, reason: 'error', error: error.value }
    }
  }

  async function startGeneration({
    projectId,
    synopsis,
    genre,
    tone,
    wordTarget,
    singleChapter,
    sparkContext,
    focus,
    auto,
    structure,
    research,
    onPhaseChange,
    onPartialData,
    onChunk
  }: any) {
    if (phase.value !== 'idle') return

    const lockClaim = await claimRunLock(projectId)
    if (!lockClaim.acquired) {
      error.value =
        'This project already has an active generation run in another tab or session. Resume or stop that run before starting a new one.'
      pauseReason.value = 'unknown'
      pauseDetail.value = error.value
      await delegatorApi
        .dispatch('ERROR', { error: new Error(error.value), message: error.value })
        .catch(() => {})
      return
    }

    // Pinned before the first model call so the plan and every scene that
    // follows retrieve from the same sources, even across a plan-preview pause.
    activeResearchScope.value = research ?? null

    // Clear and seed evalStore from persisted history for project-scoped eval tracking
    await clearAndSeedEvalStore(projectId, evalStore)

    // A NEW controller, not whatever the last run left behind. `ensure()` keeps
    // an already-aborted controller, so starting a run after a stop used to
    // throw at the first guard before writing a word.
    abort.renew()
    isCancelling.value = false
    clearPauseState()
    liveDraft.reset()
    consistencyService.auditedUpTo = 0

    // Normalize an explicit volumes/chapters/words request into a structure spec
    let structureSpec = null
    if (structure && structure.wordsPerChapter) {
      const volumes = Math.max(1, structure.volumes || 1)
      const chaptersPerVolume = Math.max(1, structure.chaptersPerVolume || 1)
      structureSpec = {
        volumes,
        chaptersPerVolume,
        chapters: volumes * chaptersPerVolume,
        scenesPerChapter: Math.max(1, structure.scenesPerChapter || 3),
        wordsPerChapter: Math.max(200, structure.wordsPerChapter)
      }
    }
    const effectiveWordTarget = structureSpec
      ? structureSpec.chapters * structureSpec.wordsPerChapter
      : wordTarget

    // Point the session budget at THIS run before the first model call.
    //
    // The budget is created once with the generator and defaults to a
    // single-exchange ceiling (100 calls / 100k tokens). A multi-volume request
    // blows through that during planning, and because both the planner and the
    // per-scene writer swallow their failures, the run went on to report success
    // with a full outline and no prose. Sizing it from the requested structure
    // is what makes a large book a long run instead of a silent empty one.
    sizeSessionBudget(runSizeFor(structureSpec, singleChapter))

    error.value = null
    consistencyReport.value = null
    writtenScenes.value = []
    scenePlan.value = []
    rejectedPatterns.value = []

    generationTraceId.value = `vol-gen-${projectId}-${Date.now()}`
    generationRunId.value = generationTraceId.value
    generationCheckpointId.value = generationTraceId.value
    langfuseService.createTrace(generationTraceId.value, {
      name: 'volume-generation',
      projectId,
      genre,
      tone,
      wordTarget
    })
    void recordRunLifecycle('run-start', 'started', {
      projectId,
      meta: { kind: 'story-generation', auto: !!auto }
    })

    // One-click mode: run every phase to completion with no human gates
    autoMode.value = !!auto
    if (auto) sceneReviewMode.value = false
    runFailedScenes.value = 0

    currentTaskId = actLog.addTask({ name: 'Story Generator', type: 'generation' })
    let bpPhase = actLog.addPhase(currentTaskId, 'Bootstrapping')

    const enhancedSynopsis = buildEnhancedSynopsis(synopsis, sparkContext, focus)

    let activeStage: any = null
    try {
      progress.total = 4

      // Restore point BEFORE anything is written. A run rewrites every chapter
      // it touches, and the `snapshots` table was empty after a live 13-scene
      // run — there was no way back at all. Taken first, so it exists even if
      // the run fails during bootstrapping.
      const snapResult = await snapshotBeforeRun(projectId, manuscriptStore.sortedSections)
      if (!snapResult.ok) {
        runHealth.record('artifact_failed', {
          stage: 'pre-run snapshot',
          detail: snapResult.detail
        })
      }
      actLog.appendThought(currentTaskId, bpPhase, `${snapResult.detail}\n`)

      // Phase 0: Create volume first (so bootstrapping has a real volume ID)
      progress.current = 1
      progress.statusText = 'Creating the volume…'
      // The store may not have loaded this project's volumes yet, which is how
      // two runs both produced "Volume 1". Count what is in the database.
      await volumeStore.loadVolumes(projectId)
      const taken = new Set((volumeStore.volumes as any[]).map((v) => String(v.title || '')))
      let n = (volumeStore.volumes as any[]).length + 1
      while (taken.has(`Volume ${n}`)) n += 1
      const vId = await volumeStore.createVolume(projectId, {
        // The title used to be the first 60 characters of the assembled prompt
        // ("Genre: Literary\nWhat this scene should be about: ..."), which is
        // what the Chapters panel then showed as the volume's name.
        title: `Volume ${n}`,
        description: `Generated story — ${genre}, ${tone}`,
        // `getNextColor()` picks the first colour not already in use, from the
        // store's palette. Hardcoding `#6366f1` — which is simply VOLUME_COLORS[0]
        // — meant a generated volume always collided with whatever already held
        // that colour, and the swatch is rendered directly as the volume's
        // background in ChapterManager.
        color: volumeStore.getNextColor(),
        sectionIds: []
      })
      volumeId.value = vId

      await delegatorApi.dispatch('BOOTSTRAP_START', { projectId, volumeId: vId })

      // Load story bible context and existing manuscript as evidence for the Director
      progress.statusText = 'Reading the story so far…'
      const storyDocs = useStoryDocuments()

      const sceneSummaries: string[] = []
      for (const section of manuscriptStore.sortedSections as any[]) {
        const allSubs: any[] = manuscriptStore.subsections as any[]
        const sectionSubs = allSubs
          .filter((s: any) => s.sectionId === section.id)
          .sort((a: any, b: any) => (a.order || 0) - (b.order || 0))
        for (const sub of sectionSubs) {
          if (sub.content || sub.description) {
            // Plain text: the excerpt used to start with "<p>", and the model
            // planned around the markup.
            const plain = sub.content ? stripHtmlTags(sub.content) : ''
            const excerpt = plain ? plain.slice(0, 300).replace(/\s+\S*$/, '') + '...' : ''
            sceneSummaries.push(
              `"${section.title} / ${sub.title}": ${sub.description || excerpt || '(written)'}`
            )
          }
        }
      }

      // Evidence is re-read, not cached: entities are committed at several points
      // in this run (bible, network, cast expansion) and each consumer needs the
      // bible as it stands when *it* runs.
      const buildEvidence = async () => {
        const parts = []
        const bible = await storyDocs.getStoryDocumentContext(projectId)
        if (bible) parts.push(bible)
        if (sceneSummaries.length > 0) {
          // Told as history, not as material: the planner used to lift these
          // titles verbatim into the new chapters ("The Torn Ledger" twice).
          parts.push(
            '# Scenes already written (the new plan continues AFTER these; do not reuse their titles or retell their events)\n' +
              sceneSummaries.slice(-20).join('\n')
          )
        }
        return parts.join('\n\n')
      }

      // How big a cast this story warrants. Falls back to the word target when no
      // explicit structure was requested, so freeform runs still scale.
      const castScope = structureSpec || {
        chapters: Math.round((effectiveWordTarget || 0) / 3000)
      }

      // Phase 1 (Stage A — Story Bible): Bootstrap entities
      progress.current = 2
      progress.statusText = 'Building characters and world…'
      activeStage = 'bible'
      await runStageWithHeartbeat(
        projectId,
        'bible',
        (heartbeat, stageSignal) =>
          bootstrapper.bootstrapEntities({
            synopsis: enhancedSynopsis,
            projectId,
            volumeId: vId,
            scope: castScope,
            ledger: currentRunLedger(projectId),
            // Forwarded, not decorative: the watchdog's abort is the only thing
            // that frees the Ollama slot the Story Network stage queues for next.
            signal: stageSignal,
            onPartialData: (type: any, name: any) => {
              heartbeat(name)
              onPartialData?.(type, name)
            }
          }),
        undefined,
        abort.signal()
      ).catch((err) => {
        console.warn('[useVolumeStoryGenerator] bible stage failed or timed out:', err)
      })
      activeStage = null
      actLog.updatePhase(currentTaskId, bpPhase, { status: 'done' })
      bpPhase = -1

      // Phase 1.5 (Stage B — Story Network): with the Bible entities committed
      // (stable IDs), generate the deliberate relationships between them BEFORE
      // planning, so scenes and views can build on a populated network. Best-effort.
      progress.statusText = 'Mapping relationships…'
      const networkPhase = actLog.addPhase(currentTaskId, 'Story Network')
      // Whether the base was actually laid this run. An expanded cast only needs
      // weaving into a network that was just built from nothing — in a project
      // that already had one, the new entities acquire their edges as they turn
      // up in chapters, which is where those edges belong anyway.
      let baseWasLaid = false
      actLog.appendThought(
        currentTaskId,
        networkPhase,
        `Analyzing relationships across ${storyBibleStore.characters.length} characters, ` +
          `${storyBibleStore.locations.length} locations, ${storyBibleStore.plotThreads.length} plot threads...\n`
      )
      try {
        // Heartbeat on tokens, not on a wall clock. The weave is a single
        // structured call, so the only honest evidence it is alive is the stream
        // underneath it; the stage budget then only has to cover prompt
        // evaluation rather than the whole generation.
        const netResult = await runStageWithHeartbeat(
          projectId,
          'network',
          (heartbeat, stageSignal) =>
            generateRelationships({
              projectId,
              characters: storyBibleStore.characters as any[],
              locations: storyBibleStore.locations as any[],
              plotThreads: storyBibleStore.plotThreads as any[],
              synopsis: enhancedSynopsis,
              genre,
              tone,
              signal: stageSignal,
              // The opening weave describes the story's starting state — it runs
              // before a word of prose exists — so its claims open at chapter 1.
              atChapter: 1,
              runId: currentRunLedger(projectId).runId,
              checkpointId: currentRunLedger(projectId).checkpointId,
              volumeId: vId,
              // Lay the base once. A project that already has a network keeps
              // it; from here it grows chapter by chapter as scenes commit,
              // rather than being re-derived from the synopsis every run.
              seedOnly: true,
              onProgress: () => heartbeat()
            }),
          undefined,
          abort.signal()
        )
        const REASON_MESSAGES: Record<string, string> = {
          ai_empty: 'The model found no relationships to map for this cast.',
          ai_failed: 'The relationship model call failed after retry (see console).',
          all_dropped:
            "Suggested relationships were dropped — the model's names didn't match the cast.",
          all_duplicate: 'All suggested relationships already existed.',
          all_unorderable:
            'Suggested relationships contradicted existing ones that start at the same chapter — nothing could be ordered against them.',
          already_seeded:
            'This story already has a network — it grows from the chapters as they are written.',
          too_few_characters: 'Not enough characters yet to form relationships.'
        }
        baseWasLaid = netResult.reason !== 'already_seeded'
        const rels = netResult.characterRelationships
        const edges = netResult.graphEdges
        const droppedN = netResult.dropped || 0
        let detail = `${rels} relationships, ${edges} edges`
        if (droppedN) detail += ` · ${droppedN} dropped`
        // A reversal that supersedes an earlier claim is the thing this stage
        // could not previously express, so it is worth saying when it happens.
        if (netResult.superseded) detail += ` · ${netResult.superseded} superseded`
        actLog.appendThought(
          currentTaskId,
          networkPhase,
          `Created ${rels} relationships and ${edges} graph edges` +
            (droppedN ? ` (${droppedN} dropped: names didn't match the cast)` : '') +
            '.\n'
        )
        const reasonMessage = REASON_MESSAGES[String(netResult.reason)]
        if (rels === 0 && edges === 0 && reasonMessage) {
          actLog.appendThought(currentTaskId, networkPhase, reasonMessage + '\n')
        }
        actLog.updatePhase(currentTaskId, networkPhase, { status: 'done', detail })
      } catch (err: any) {
        console.warn('[useVolumeStoryGenerator] Story Network generation failed:', err)
        actLog.updatePhase(currentTaskId, networkPhase, { status: 'failed' })
      }

      // Reload story context so the newly generated entities are included in evidence
      const updatedEvidence = await buildEvidence()

      // Phase 2: Generate story plan using the updated context
      progress.current = 3
      progress.statusText = 'Planning scenes…'
      await delegatorApi.dispatch('BOOTSTRAPPED', undefined)
      const planPhase = actLog.addPhase(currentTaskId, 'Planning')
      activeStage = 'structure'
      await updateGenRunStage(projectId, 'structure', { status: 'running' })
      actLog.appendThought(currentTaskId, planPhase, 'Outlining chapters and scenes...\n')

      // Set by the cast-expansion hook below; drives the second network weave.
      let castGrew = false

      // Planning is one call per chapter, serial on Ollama. The old wrapper passed
      // no budget, so it silently took withTimeout's 5-minute default — less time
      // than a 10-chapter plan needs on any local model, which failed the run
      // before a single scene was written. The watchdog now bounds silence
      // between planned chapters instead of total planning time.
      const directorResult = await runStageWithHeartbeat(
        projectId,
        'structure',
        (heartbeat, stageSignal) =>
          director.generateStoryPlan({
            goal: {
              premise: enhancedSynopsis,
              genre,
              tone,
              wordTarget: effectiveWordTarget,
              horizon: 'long_term',
              structure: structureSpec
            },
            evidence: updatedEvidence,
            research,
            signal: stageSignal,
            ledger: { ...currentRunLedger(projectId), step: 'plan-story-structure' },
            // Thread catalog for per-scene threadIds (omitted → director
            // plans without thread links, as before).
            plotThreads: storyBibleStore.plotThreads as any[],
            // Mirror planning progress into the Planning phase so the Activity drawer
            // shows what's being outlined, then forward to the caller's handler.
            onPartialData: (type: any, name: any) => {
              heartbeat(name)
              try {
                actLog.appendThought(currentTaskId, planPhase, `• ${name}\n`)
              } catch {
                // Best-effort progress callback; a throwing consumer must not break the run.
              }
              onPartialData?.(type, name)
            },
            // The arc now exists but no scene has been cast yet — the one moment
            // where a new antagonist or subplot can still be written INTO the
            // plan rather than smuggled in by the prose writer later.
            onSkeletonReady: async ({ chapters: skeleton, storyArc: arc }: any) => {
              heartbeat('Casting the arc')
              actLog.appendThought(
                currentTaskId,
                planPhase,
                'Checking which characters, places and threads this arc still needs...\n'
              )
              const expansion = await bootstrapper
                .expandCast({
                  synopsis: enhancedSynopsis,
                  projectId,
                  volumeId: vId,
                  chapters: skeleton,
                  storyArc: arc,
                  scope: castScope,
                  ledger: currentRunLedger(projectId),
                  signal: stageSignal,
                  onPartialData: (type: any, name: any) => {
                    heartbeat(name)
                    try {
                      actLog.appendThought(currentTaskId, planPhase, `+ ${type}: ${name}\n`)
                    } catch {
                      // Best-effort progress callback; a throwing consumer must not break the run.
                    }
                    onPartialData?.(type, name)
                  }
                })
                .catch((err: any) => {
                  // A cancelled expansion means the whole planning stage is over;
                  // degrading it to "no new cast" would resume scene planning
                  // inside a stage that has already been abandoned.
                  if (isAbortError(err)) throw err
                  console.warn('[useVolumeStoryGenerator] cast expansion failed:', err)
                  return null
                })
              heartbeat('Cast ready')
              if (!expansion?.added) return null
              castGrew = true
              // Re-read the bible so scene planning can cast the new entities by
              // name instead of the writer inventing them mid-prose.
              return await buildEvidence()
            }
          }),
        undefined,
        abort.signal()
      )

      const scenes = directorResult.scenes
      const storyArc = directorResult.storyArc

      // The floor is what was asked for, not a fixed three: the form lets a
      // writer plan one chapter of two scenes, and this used to reject that
      // plan after two minutes of planning it.
      const plannedScenes = structureSpec
        ? structureSpec.chapters * structureSpec.scenesPerChapter
        : 3
      const minScenes = Math.max(1, Math.min(3, plannedScenes))
      if (!Array.isArray(scenes) || scenes.length < minScenes) {
        throw new Error(
          `The planner returned ${Array.isArray(scenes) ? scenes.length : 0} scene(s) for a plan of ${plannedScenes}`
        )
      }

      // A plan that had to pad still has the right shape, which is exactly why it
      // needs saying out loud. Padding is per-batch, so on a long book it arrives
      // in blocks of twelve chapters — a blank volume the author would otherwise
      // only discover by reading 6,000 words of prose written from an empty brief.
      // Titles that repeat a scene already in the manuscript. The evidence
      // block above tells the planner not to; this is the net under it.
      const writtenTitles = new Set(
        (manuscriptStore.subsections as any[])
          .filter((s: any) => s.content)
          .map((s: any) =>
            String(s.title || '')
              .trim()
              .toLowerCase()
          )
          .filter(Boolean)
      )
      const reused = scenes.filter((sc: any) =>
        writtenTitles.has(
          String(sc.title || '')
            .trim()
            .toLowerCase()
        )
      )
      if (reused.length > 0) {
        for (const sc of reused) sc.title = `${sc.title} (continued)`
        runHealth.record('plan_padded', {
          stage: 'structure',
          detail: `${reused.length} planned scene title(s) repeated a written scene and were renamed`
        })
      }

      const planDegradation = (directorResult as any).degradation
      if (planDegradation?.paddedChapters > 0) {
        runHealth.record('plan_padded', {
          stage: 'structure',
          detail: `${planDegradation.paddedChapters} chapter(s) padded — the model returned no outline for them`
        })
      }
      if (planDegradation?.chaptersWithoutScenePlan > 0) {
        runHealth.record('plan_padded', {
          stage: 'structure',
          detail: `${planDegradation.chaptersWithoutScenePlan} chapter(s) got no scene plan — their scene briefs are placeholders`
        })
      }
      if (planDegradation?.duplicateChapterGoals > 0) {
        runHealth.record('plan_padded', {
          stage: 'structure',
          detail: `${planDegradation.duplicateChapterGoals} chapter(s) still share a goal with an earlier chapter after a re-plan`
        })
      }
      if (planDegradation?.repetitiveChapters > 0) {
        runHealth.record('plan_padded', {
          stage: 'structure',
          detail: `${planDegradation.repetitiveChapters} chapter(s) still repeat an earlier chapter's scenes after a re-plan — the prose will retread ground`
        })
      }

      // The first weave ran against the opening cast only, so anyone added for
      // the arc would sit in the bible with no edges at all. Re-weave under the
      // network stage's own budget rather than inside the planner's — a slow
      // relationship pass must not be able to kill a plan that already succeeded.
      if (castGrew && baseWasLaid) {
        const reweavePhase = actLog.addPhase(currentTaskId, 'Story Network')
        try {
          // Deliberately NOT the 'network' stage key: `updateGenRunStage` derives
          // `currentStage` from the first unfinished pipeline stage, so reusing
          // it here would rewind a resumed run back past 'structure'. An off-
          // pipeline key gets the same idle watchdog with no checkpoint effect.
          const reweave = await runStageWithHeartbeat(
            projectId,
            'network_reweave',
            (heartbeat, stageSignal) =>
              generateRelationships({
                projectId,
                characters: storyBibleStore.characters as any[],
                locations: storyBibleStore.locations as any[],
                plotThreads: storyBibleStore.plotThreads as any[],
                synopsis: enhancedSynopsis,
                genre,
                tone,
                signal: stageSignal,
                // Still the opening state: the cast grew, but these are the
                // relationships the story STARTS with, not ones that develop.
                atChapter: 1,
                runId: currentRunLedger(projectId).runId,
                checkpointId: currentRunLedger(projectId).checkpointId,
                volumeId: vId,
                onProgress: () => heartbeat()
              }),
            STAGE_IDLE_TIMEOUT_MS.network,
            abort.signal()
          )
          actLog.updatePhase(currentTaskId, reweavePhase, {
            status: 'done',
            detail: `${reweave.characterRelationships} relationships, ${reweave.graphEdges} edges`
          })
        } catch (err: any) {
          console.warn('[useVolumeStoryGenerator] Story Network re-weave failed:', err)
          actLog.updatePhase(currentTaskId, reweavePhase, { status: 'failed' })
        }
      }

      // Cap to 1 scene for single-chapter mode (ignored when an explicit structure is requested)
      const planScenes = !structureSpec && singleChapter ? [scenes[0]] : scenes

      chapterPlan.value = directorResult.chapters

      // Plan-scene mapping lives in services/generation/planScenes so the
      // director→plan transit is unit-testable (unnamed fields die here).
      scenePlan.value = mapPlanScenes(planScenes, {
        singleChapter,
        structureSpec,
        effectiveWordTarget
      })

      progress.current = 4
      progress.statusText = 'Settling the arc…'
      await buildPreliminaryEdges(projectId, vId, scenePlan.value)

      // Build story contract from the plan
      const storyContract = [
        `Genre: ${genre}`,
        `Tone: ${tone}`,
        `Central conflict: ${storyArc?.centralConflict || 'unknown'}`,
        `Characters in story: ${[
          ...new Set([
            ...scenes.flatMap((s) => s.characters || s.charactersPresent || []),
            ...(storyBibleStore.characters as any[]).map((c: any) => c.name)
          ])
        ].join(', ')}`,
        `Locations in story: ${[
          ...new Set([
            ...scenes.flatMap((s) => (s.location ? [s.location] : [])),
            ...(storyBibleStore.locations as any[]).map((l: any) => l.name)
          ])
        ].join(', ')}`
      ].join('\n')

      actLog.updatePhase(currentTaskId, planPhase, { status: 'done' })

      // Phase 2.5: Pause at plan-preview for user editing
      await delegatorApi.dispatch('PLAN_READY', { projectId, volumeId: vId, plan: scenePlan.value })
      // Return control; user edits plan and calls confirmPlan() to proceed

      // In one-click mode, approve the plan as-is and run straight through to
      // completion — this await only resolves once the whole volume is written.
      if (autoMode.value) {
        await confirmPlan({
          projectId,
          editedPlan: scenePlan.value,
          storyArc,
          storyContract,
          synopsis,
          sparkContext,
          onPhaseChange,
          onChunk
        })
      }

      // Store arc for later use
      return { scenes: scenePlan.value, storyArc, volumeId: vId, storyContract }
    } catch (err: any) {
      // A plan that dies or is stopped before a chapter exists leaves nothing
      // behind: the volume created in phase 0 used to stay, empty, in the
      // Chapters panel after every failed run.
      await dropEmptyRunVolume(projectId)
      // A user-requested stop is an outcome, not a fault. Reporting it as
      // "Generation failed" would be the app lying about its own state.
      if (isAbortError(err)) {
        progress.statusText = 'Stopped'
        pauseReason.value = pauseReason.value ?? null
        if (activeStage) {
          await updateGenRunStage(projectId, activeStage, { status: 'cancelled' })
        }
        if (currentTaskId) actLog.failTask(currentTaskId, 'Stopped')
        releaseActiveRunLock()
        throw err
      }
      // Record the failure BEFORE announcing it. The dispatch below can itself
      // throw (a spent budget, a phase with no ERROR route), and when it did,
      // `error.value` was never assigned and the stage was never marked failed ?
      // so a run that died mid-planning surfaced as a finished one with an empty
      // manuscript. The report has to survive the reporting.
      error.value = describeRunFailure(err)
      pauseReason.value = classifyPauseReason(err)
      pauseDetail.value = err?.message || String(err)
      recordRunFailureOnce(err, projectId, pauseReason.value)
      if (activeStage) {
        await updateGenRunStage(projectId, activeStage, {
          status: 'failed',
          error: error.value
        }).catch(() => {})
      }
      // Close the Activity task too, or the drawer keeps counting.
      //
      // `failTask` marks the task AND every still-running phase failed ? it was
      // written for exactly this and had no callers anywhere, so a run that died
      // mid-planning left "Planning ? RUNNING" ticking next to a panel that
      // already said the run had failed. Nothing ever reconciled the two.
      if (currentTaskId) actLog.failTask(currentTaskId, error.value)
      await commitService.persistCheckpoint(projectId).catch(() => {})
      await delegatorApi
        .dispatch('ERROR', { error: err, message: error.value })
        .catch((dispatchErr: any) => {
          console.warn('[useVolumeStoryGenerator] ERROR dispatch failed:', dispatchErr)
        })
      releaseActiveRunLock()
      throw err
    }
  }

  // ── Write strategies ────────────────────────────────────────────────────
  // The scene gate and both write strategies live in generation/writing/*.
  // They read the orchestrator's run state through this context; the two
  // plain `let`s are exposed as getters so a per-run reassignment is seen.
  const strategyCtx = {
    get currentTaskId() {
      return currentTaskId
    },
    get structuredResults() {
      return structuredResults
    },
    abort,
    actLog,
    activeLearningBridge,
    autoMode,
    bibleChangesDiscovered,
    chapterPlan,
    commitService,
    completeGeneration,
    confirmSync,
    scenesSynced,
    consistencyService,
    critic,
    currentSceneResult,
    currentWriteIndex,
    delegatorApi,
    driftTriggeredEval,
    error,
    evalStore,
    evalUnavailableCount,
    gate,
    generationSpanIds,
    generationTraceId,
    haltRun,
    hasPendingBatches,
    inlineEvalEnabled,
    lastSyncedResultIndex,
    liveDraft,
    logRejectedPattern,
    manuscriptStore,
    pendingBatchStart,
    persistCritiqueEval,
    prefetchStats,
    progress,
    promptAdjuster,
    // Read live: the author can withdraw consent while a long run is writing.
    projectOptIn: () => projectStore.cloudAuditOptIn === true,
    recordSceneDigest,
    rejectedPatterns,
    researchRagOptions,
    runFailedScenes,
    runHealth,
    scenePlan,
    sceneReviewMode,
    scopedEntitiesBlob,
    settings,
    speculativeCache,
    spineArray,
    spineContext,
    storyBibleStore,
    sync,
    syncPreview,
    throwIfAborted,
    volumeId,
    workspaceType,
    writeParams,
    writer,
    writtenScenes
  }
  const sceneGate = createSceneGate(strategyCtx)
  const { makeSceneStream, writeSceneWithGate, chapterLogBefore } = sceneGate
  const { runParallelGeneration } = createParallelStrategy(strategyCtx, sceneGate)
  const { writeOneBatch } = createBatchStrategy(strategyCtx, sceneGate)
  // The multi-agent graph (Writer and Critic on separate lanes, an Editor
  // deciding each step). Selected per run by `settings.orchestrator`; the
  // legacy parallel strategy stays the default and the fallback. Loaded on
  // demand: LangGraph is ~325 KB gzipped and a legacy run never needs it.
  async function runGraphGeneration(
    params: Parameters<typeof runParallelGeneration>[0],
    options: { mode: 'workflow' | 'agentic'; threadId?: string; resume?: boolean }
  ) {
    const { createGraphStrategy } = await import('./generation/writing/graphStrategy')
    return createGraphStrategy(strategyCtx, sceneGate).runGraphGeneration(params, options)
  }

  /**
   * Write batches until something other than "keep going" happens.
   *
   * This used to be tail recursion — each batch awaited the next, so every
   * caller's frame stayed suspended and reachable, holding its own
   * `runningChapterLog`, `earlierChapters` and `existingEntitiesJson` (the last
   * two multi-KB) until the whole run unwound. A hundred-chapter book kept a
   * hundred copies alive at once, and since `batchEndIndex` can return a
   * one-scene batch, that count tracked scenes rather than chapters.
   *
   * Note this was never a stack-depth problem: an awaited call resumes on a
   * fresh stack, so the recursion could not overflow. It was a retention
   * problem, and the fix is that `writeOneBatch` now returns — releasing its
   * context — before the next batch starts. One batch is live at a time.
   *
   * Still callable at an arbitrary index: `confirmSync` re-enters here at
   * `pendingBatchStart` after the user accepts a sync preview.
   */
  async function writeNextBatch(startIndex: any, incomingFocusInstructions = '') {
    await runBatchLoop(writeOneBatch, startIndex, incomingFocusInstructions)
  }

  async function dropEmptyRunVolume(projectId: any) {
    const vId = volumeId.value
    if (vId == null) return
    try {
      const owned = (manuscriptStore.sections || []).some((s: any) => s.volumeId === vId)
      if (!owned) {
        await volumeStore.deleteVolumeData(vId, projectId)
        volumeId.value = null
      }
    } catch (err: any) {
      console.warn('[useVolumeStoryGenerator] could not drop the empty volume:', err)
    }
  }

  async function confirmPlan({
    projectId,
    editedPlan,
    storyArc,
    storyContract,
    synopsis,
    sparkContext,
    focus,
    _onPhaseChange,
    onChunk
  }: any) {
    if (phase.value !== 'plan-preview') return

    // Clear and seed evalStore from persisted history for project-scoped eval tracking
    await clearAndSeedEvalStore(projectId, evalStore)

    scenePlan.value = editedPlan
    progress.total = editedPlan.length
    progress.statusText =
      'Building manuscript structure, initializing sections, and assigning chapters...'

    // Create sections using Director-provided chapter boundaries
    const sections = []

    // Captured before this run creates its own sections.
    //
    // Chapters that already exist are history the writer is entitled to see;
    // everything from here on is what this run is about to write. Gating on it
    // keeps a partially-written span from an aborted earlier run — chapters 11-20
    // half-drafted, say — from leaking backwards into the scenes now rewriting
    // them, which is the case where the graph really does hold the future.
    // One value for the whole run, so the per-run bible cache below still holds.
    const historyChapter = ((useManuscriptStore().sortedSections as any[]) || []).length || null

    // Multi-volume: ensure a volume record exists for each requested volume,
    // so chapters land in the right volume. Volume 1 reuses the primary record.
    const volumeIdByIndex: Record<number, any> = { 1: volumeId.value }
    const maxVolumeIndex = Math.max(1, ...(chapterPlan.value || []).map((c) => c.volumeIndex || 1))
    for (let v = 2; v <= maxVolumeIndex; v++) {
      const vid = await volumeStore.createVolume(projectId, {
        title: `Volume ${v}`,
        description: `Volume ${v}`,
        // This is a LOOP over volumes 2..N. With the colour hardcoded, a
        // five-volume story produced five identically-coloured volumes — the
        // exact thing `getNextColor()` exists to prevent. It reads
        // `volumes.value`, which `createVolume` has already updated by the next
        // iteration, so each volume here gets a distinct colour.
        color: volumeStore.getNextColor(),
        sectionIds: []
      })
      volumeIdByIndex[v] = vid
    }

    // Build chapter groups for batch creation
    const groups = []
    if (chapterPlan.value && chapterPlan.value.length > 0) {
      let offset = 0
      for (const chapter of chapterPlan.value) {
        const group = editedPlan.slice(offset, offset + chapter.scenes.length)
        if (group.length === 0) {
          offset += chapter.scenes.length
          continue
        }
        groups.push({
          title: chapter.title || `Chapter ${chapter.chapterNumber || groups.length + 1}`,
          scenes: group,
          volumeId: volumeIdByIndex[chapter.volumeIndex || 1] || volumeId.value,
          chapterMeta: chapter
        })
        offset += chapter.scenes.length
      }
    } else {
      for (let i = 0; i < editedPlan.length; i += 3) {
        const group = editedPlan.slice(i, i + 3)
        groups.push({
          title: group[0].title
            ? `Part ${groups.length + 1}: ${group[0].title}`
            : `Part ${groups.length + 1}`,
          scenes: group,
          volumeId: volumeId.value,
          chapterMeta: null
        })
      }
    }

    // Batch-create all sections + subsections + volume assignments atomically.
    //
    // The branch id is not optional here. `loadManuscript` reads sections and
    // subsections through the `[projectId+branchId]` compound index, so rows
    // written without one are not in that index at all: the generated chapters
    // showed up in memory for the rest of the session and then vanished on the
    // next load, which is the "my generated chapters aren't in the editor" bug.
    const branchId = await (branchStore as any).branchIdFor(projectId)
    const batchResults = await batchCreatePlanStructure({ projectId, groups, branchId })

    // Track run-created sections for chapter aggregation: buildManuscript
    // only aggregates these, so hand-written chapters are never clobbered.
    // (This set stayed empty for the feature's whole life — aggregation
    // silently skipped every section. Never remove this without a test.)
    for (const sec of batchResults) {
      runCreatedSectionIds.value.add(sec.id)
    }

    // Update Pinia reactive state
    for (const sec of batchResults) {
      ;(manuscriptStore.sections as any[]).push({
        id: sec.id,
        projectId,
        branchId,
        order: (manuscriptStore.sections as any[]).length,
        status: 'planning',
        title: sec.title,
        summary: sec.summary,
        wordCount: 0
      })
      for (let j = 0; j < sec.subsectionIds.length; j++) {
        const scene = sec.scenes[j]
        ;(manuscriptStore.subsections as any[]).push({
          id: sec.subsectionIds[j],
          projectId,
          branchId,
          sectionId: sec.id,
          title: scene.title || `Scene ${scene.sceneNumber}`,
          description: `Scene ${scene.sceneNumber}`,
          content: '',
          wordCount: 0,
          type: 'scene',
          sceneNumber: scene.sceneNumber,
          contentStatus: 'pending',
          order: j
        })
      }
    }
    manuscriptStore.triggerStyleGuideRegen()

    // Build the sections array expected by the write pipeline
    sections.push(
      ...batchResults.map((sec: any) => ({
        id: sec.id,
        scenes: sec.scenes,
        subsectionIds: sec.subsectionIds,
        chapterMeta: sec.chapterMeta
      }))
    )

    // Structure (volumes/sections/subsections) is now materialized.
    await updateGenRunStage(projectId, 'structure', { status: 'done' })

    // Phase 0: Spine Generation
    progress.statusText = 'Building the story spine…'
    await delegatorApi.dispatch('CONFIRMED', {
      autoMode: autoMode.value,
      sceneReviewMode: sceneReviewMode.value,
      inlineEval: inlineEvalEnabled.value
    })
    const spinePhase = actLog.addPhase(currentTaskId, 'Spine Generation')
    const spineSpanId = crypto.randomUUID()
    generationSpanIds.spine = spineSpanId
    langfuseService.span(generationTraceId.value!, spineSpanId, 'spine-generation', { projectId })
    try {
      // One model call per chapter, so a long book legitimately exceeds any fixed
      // budget; the per-chapter callback is the progress signal to bound instead.
      spineArray.value = await runStageWithHeartbeat(
        projectId,
        'spine',
        (heartbeat, stageSignal) =>
          generateSpine(
            chapterPlan.value,
            storyArc,
            (done: any, total: any) => {
              heartbeat(`spine ${done}/${total}`)
              progress.statusText = `Generating narrative spine (${done}/${total} chapters)...`
              actLog.updatePhase(currentTaskId, spinePhase, {
                detail: `${done}/${total} chapter spine entries`
              })
            },
            stageSignal,
            { ...currentRunLedger(projectId), step: 'spine-entry' }
          ),
        undefined,
        abort.signal()
      )
      spineContext.value = compressSpine(spineArray.value)
      actLog.updatePhase(currentTaskId, spinePhase, { status: 'done' })
      langfuseService.endSpan(spineSpanId, { output: { chapters: spineArray.value?.length } })
    } catch (err: any) {
      error.value = describeRunFailure(err)
      actLog.updatePhase(currentTaskId, spinePhase, { status: 'failed' })
      // This catch rethrows past the prose handler below rather than into it, so
      // it has to close the task itself.
      if (currentTaskId) actLog.failTask(currentTaskId, error.value)
      await delegatorApi.dispatch('ERROR', { error: err, message: error.value }).catch(() => {})
      throw err
    }

    // Phase 3: Incremental writing
    await delegatorApi.dispatch('SPINE_GENERATED', undefined)
    error.value = null
    progress.statusText = 'Writing scenes…'
    await updateGenRunStage(projectId, 'prose', {
      status: 'running',
      written: 0,
      total: scenePlan.value.length
    })

    const enhancedSynopsis = buildEnhancedSynopsis(synopsis, sparkContext, focus)

    // Cache story bible docs for the entire run (Fix #4 — avoids Dexie re-query per batch)
    const storyDocuments = useStoryDocuments()
    const storyBibleDocs = await storyDocuments.getStoryDocumentContext(
      projectId,
      undefined,
      historyChapter
    )

    writeParams.value = {
      projectId,
      runId: generationRunId.value ?? generationTraceId.value ?? null,
      checkpointId:
        generationCheckpointId.value ?? generationRunId.value ?? generationTraceId.value ?? null,
      threadId:
        generationCheckpointId.value ?? generationRunId.value ?? generationTraceId.value ?? null,
      storyArc,
      storyContract,
      synopsis: enhancedSynopsis,
      onChunk,
      sections,
      storyBibleDocs,
      // Carried for the whole run so every scene retrieves from the same sources
      // the plan was built from.
      research: activeResearchScope.value
    }

    // Seed prompt adjuster from persisted eval history for cross-run learning
    await seedPromptAdjusterFromHistory(projectId, workspaceType.value, promptAdjuster)

    // Drafting a full volume on local hardware is measured in hours — 30 scenes
    // at ~13 minutes each. The old wrapper passed no budget and so inherited
    // withTimeout's 5-minute default, which is why a 10-chapter run reliably died
    // around chapter 2 with most of its scenes never attempted.
    //
    // The watchdog beats on every streamed token, so the run survives for as long
    // as prose is actually arriving and fails promptly when it is not — and,
    // unlike the Promise.race it replaces, it does not leave the generation
    // running invisibly in the background after it has given up on it.
    try {
      await runStageWithHeartbeat(
        projectId,
        'prose',
        (heartbeat) => {
          const params = {
            ...writeParams.value,
            onChunk: (payload: any) => {
              heartbeat(payload?.scene?.title || `scene ${payload?.sceneIndex ?? ''}`)
              onChunk?.(payload)
            }
          }
          return settings.orchestrator === 'langgraph'
            ? runGraphGeneration(params, {
                mode: settings.orchestratorMode,
                threadId:
                  generationCheckpointId.value ??
                  generationRunId.value ??
                  generationTraceId.value ??
                  undefined,
                resume: false
              })
            : runParallelGeneration(params)
        },
        undefined,
        // The writer already forwards `abort.signal()` per scene; chaining it
        // here too keeps the stage controller from outliving a stopped run.
        abort.signal()
      )
    } catch (err: any) {
      // Prose already committed stays committed, and the checkpoint written per
      // scene is what lets the author pick this back up — so the report says how
      // far it got rather than presenting a part-written book as a total loss.
      error.value = describeRunFailure(err)
      pauseReason.value = isAbortError(err) ? (pauseReason.value ?? null) : classifyPauseReason(err)
      pauseDetail.value = isAbortError(err) ? pauseDetail.value : err?.message || String(err)
      await commitService.persistCheckpoint(projectId)
      if (!isAbortError(err)) recordRunFailureOnce(err, projectId, pauseReason.value)
      if (currentTaskId) actLog.failTask(currentTaskId, error.value)
      await delegatorApi.dispatch('ERROR', { error: err, message: error.value }).catch(() => {})
      if (!isAbortError(err)) releaseActiveRunLock()
      throw err
    }
  }

  // End-of-run repair: regenerate any scene whose subsection was left empty (a
  // failed prose attempt in the parallel path). Isolated, best-effort, one extra
  // attempt each — a single bad scene never leaves a hole in the finished draft.
  async function repairFailedScenes(projectId: any) {
    const repairSpanId = crypto.randomUUID()
    generationSpanIds.repair = repairSpanId
    langfuseService.span(generationTraceId.value!, repairSpanId, 'scene-repair', { projectId })
    const scenesBySub = new Map()
    scenePlan.value.forEach((s, i) => {
      if (s.subsectionId) scenesBySub.set(s.subsectionId, { scene: s, index: i })
    })
    if (scenesBySub.size === 0) {
      langfuseService.endSpan(repairSpanId)
      return
    }

    const failed = (await getFailedSubsections(projectId)).filter((sub: any) =>
      scenesBySub.has(sub.id)
    )
    if (failed.length === 0) {
      langfuseService.endSpan(repairSpanId)
      return
    }

    progress.statusText = `Repairing ${failed.length} unwritten scene(s)...`
    const repairPhase = actLog.addPhase(currentTaskId, `Repairing ${failed.length} scene(s)`)

    const storyDocuments = useStoryDocuments()
    const storyBibleDocs =
      writeParams.value?.storyBibleDocs || (await storyDocuments.getStoryDocumentContext(projectId))
    const storyArc = writeParams.value?.storyArc || null
    const storyContract = writeParams.value?.storyContract || ''
    const existingEntitiesJson = await scopedEntitiesBlob(projectId)

    for (const sub of failed) {
      const { scene, index } = scenesBySub.get(sub.id)
      try {
        const priorScenes = writtenScenes.value
          .filter(Boolean)
          .filter((s) => s.subsectionId !== sub.id)
        const embeddingContext = await buildRetrievalContext(
          scene,
          priorScenes,
          5,
          researchRagOptions()
        )
        const repairLedger = {
          ...currentRunLedger(projectId),
          chapterId: (scene.chapterId ?? scene.sectionId ?? null) as string | number | null,
          sceneId: (scene.id ?? sub.id ?? null) as string | number | null
        }
        const result = await (writer.writeSceneStructured as any)({
          sceneBrief: scene,
          storyArc,
          chapterLog: chapterLogBefore(index),
          storyBible: storyBibleDocs,
          embeddingContext,
          storyContract,
          existingEntitiesJson,
          ledger: { ...repairLedger, step: 'repair-scene' }
        })
        const fullProse = result.prose
        if (fullProse && fullProse.trim()) {
          await manuscriptStore.updateSubsectionData(
            sub.id,
            {
              content: proseToHtml(fullProse),
              wordCount: countProseWords(fullProse),
              contentStatus: 'generated'
            },
            projectId
          )
          const rebuilt = {
            title: scene.title || `Scene ${scene.sceneNumber}`,
            prose: fullProse,
            summary: await computeSummary(fullProse, result.structured, {
              ...repairLedger,
              step: 'scene-summary'
            }),
            characters: scene.characters || scene.charactersPresent || [],
            location: scene.location || '',
            sceneNumber: scene.sceneNumber,
            subsectionId: sub.id
          }
          // Positional, always: the old length-check appended a repaired scene to
          // the end whenever the array was shorter than its index, silently
          // reordering the draft.
          writtenScenes.value[index] = rebuilt
          // Digest feed for repaired scenes too (chapter unknown on this
          // path — states still derive, rollup skips unnumbered chapters).
          recordSceneDigest({
            projectId,
            subsectionId: sub.id,
            chapterNumber: null,
            prose: fullProse,
            structured: result.structured,
            scene
          })
        } else {
          await manuscriptStore.updateSubsectionData(sub.id, { contentStatus: 'failed' }, projectId)
        }
      } catch (err: any) {
        console.warn('[useVolumeStoryGenerator] repair failed for subsection', sub.id, err)
        await manuscriptStore
          .updateSubsectionData(sub.id, { contentStatus: 'failed' }, projectId)
          .catch(() => {})
        // Repair is best-effort per scene, but there is nothing to repair with
        // once the budget is gone — stop rather than mark every hole as failed.
        rethrowIfFatal(err)
      }
    }
    actLog.updatePhase(currentTaskId, repairPhase, { status: 'done' })
    langfuseService.endSpan(repairSpanId)
  }

  /**
   * Dispatch only when the delegator has a route for it out of the current
   * phase. The terminal sequence can be entered from `writing`, `sync-preview`
   * or `scene-review` depending on how the run got here, so it steps through the
   * table rather than assuming a fixed starting phase.
   */
  async function advance(event: any, payload?: any) {
    if (!delegatorApi.canDispatch(event)) return false
    await delegatorApi.dispatch(event, payload)
    return true
  }

  /**
   * Finish a run: repair → continuity audit → commit → complete.
   *
   * This walks the delegator's real phase sequence. It used to jump straight
   * from `writing` to `complete` with a single WRITING_DONE, while the repair
   * and audit work ran unannounced underneath — so the "Checking continuity"
   * and "Saving" steps never lit up, and the audit's own phase assignment left
   * the machine in a phase WRITING_DONE had no route out of, which threw and
   * surfaced as a failed run at the end of every clean generation.
   */
  /**
   * Stop a run that is manufacturing damage, and say why.
   *
   * Deliberately not a silent return: the entire class of bug this exists to
   * prevent is a run that ends without anyone learning it went wrong.
   */
  async function haltRun(projectId: any, reason: string) {
    error.value = reason
    // Invariants evaluated here too, so the halt report says what the run failed
    // to deliver, not only which budget tripped.
    assertRunDelivered()
    actLog.appendThought(
      currentTaskId,
      null,
      `\n■ Generation halted — ${reason}\n${describeRunHealth(runHealth, runHealthViolations.value)}\n`
    )
    try {
      await updateGenRunStage(projectId, 'prose', { status: 'failed', error: reason })
    } catch {
      // Checkpoint bookkeeping must not mask the halt itself.
    }

    // A halted run keeps the scenes it did write, so its derived surfaces are
    // just as stale as a completed run's — and its outcome matters MORE to the
    // next session. `finalizeStoryArtifacts` previously ran only on the
    // completion path, so a stopped or errored run left every derived surface
    // untouched with no partial-progress recovery.
    try {
      const report = await finalizeStoryArtifacts({
        projectId,
        manuscriptStore,
        storyBibleStore,
        storyDocs: useStoryDocuments()
      })
      for (const e of report.errors) {
        runHealth.record('artifact_failed', { stage: 'finalize', detail: e })
      }
    } catch (err: any) {
      runHealth.record('artifact_failed', {
        stage: 'finalize',
        detail: err?.message || String(err)
      })
    }
    await persistRunArtifacts(projectId, { halted: true })

    await delegatorApi.dispatch('ERROR', { error: reason, message: reason })
  }

  /**
   * Did the run deliver what it claimed? Runs at the end of every generation,
   * on the values the pipeline already tracks.
   */
  function assertRunDelivered(): void {
    const written = writtenScenes.value.filter(Boolean)
    const withMetadata = written.filter(
      (s: any) => s?.structured?.metadataStatus === 'ok' || s?.summary
    ).length
    const proseText = written.map((s: any) => s.prose || '').join('\n\n')

    runHealthViolations.value = runHealth.checkInvariants({
      scenesWritten: written.length,
      scenesWithMetadata: withMetadata,
      bibleChangesCommitted: bibleChangesDiscovered.value,
      scenesSynced: scenesSynced.value,
      scenesJudged: written.filter(
        (s: any) => s?.gateEval && !s.gateEval.evalUnavailable && s.gateEval.score != null
      ).length,
      duplicateRatio: proseText ? duplicateRatio(proseText) : undefined
    })

    const report = describeRunHealth(runHealth, runHealthViolations.value)
    if (runHealthViolations.value.length > 0 || runHealth.getEvents().length > 0) {
      actLog.appendThought(currentTaskId, null, `\n${report}\n`)
    }
    const blocking = runHealthViolations.value.filter((v: any) => v.severity === 'block')
    if (blocking.length > 0) {
      // Surfaced, not thrown. The prose exists and the author should keep it —
      // but they must be told it did not meet the run's own claims, which is
      // precisely what thirteen scenes of duplicate text against a frozen bible
      // never told anyone.
      console.warn(
        '[runHealth] run did not deliver:',
        blocking.map((v: any) => v.message).join(' | ')
      )
    }
  }

  /**
   * Write the run-level artifacts: end-of-run story state and a session-archive
   * entry. Runs on BOTH the completion and halt paths — a halted run is exactly
   * the one whose outcome the next session most needs to know about.
   */
  async function persistRunArtifacts(projectId: any, { halted }: { halted: boolean }) {
    const written = writtenScenes.value.filter(Boolean)
    const wordCount = written.reduce((sum: number, s: any) => sum + countProseWords(s.prose), 0)

    const state = stateSummarizer.summarize()
    const stateResult = await saveRunStateSnapshot(projectId, state)
    if (!stateResult.ok) {
      runHealth.record('artifact_failed', { stage: 'state snapshot', detail: stateResult.detail })
    }

    const archiveResult = await archiveRun(projectId, {
      scenesWritten: written.length,
      wordCount,
      degradationSummary: runHealth.summary(),
      violations: runHealthViolations.value,
      halted
    })
    if (!archiveResult.ok) {
      runHealth.record('artifact_failed', {
        stage: 'session archive',
        detail: archiveResult.detail
      })
    }

    actLog.appendThought(currentTaskId, null, `${stateResult.detail} · ${archiveResult.detail}\n`)
  }

  async function completeGeneration(projectId: any) {
    const written = () => writtenScenes.value.filter(Boolean)
    const holes = () => writtenScenes.value.filter((s) => !s)

    // ── Repair: fill any holes left by failed scene generations ──
    await advance('ALL_WRITTEN', { failedScenes: holes() })
    try {
      await repairFailedScenes(projectId)
    } catch (err: any) {
      console.warn('[useVolumeStoryGenerator] repair pass failed:', err)
    }

    await updateGenRunStage(projectId, 'prose', {
      status: 'done',
      written: written().length,
      total: scenePlan.value.length || written().length
    })

    // ── Continuity audit (and, in auto mode, bounded fix rounds) ──
    // Reports what repair could NOT fill, so the activity log says how many
    // scenes are actually still missing rather than always saying zero.
    await advance('REPAIRED', { failedScenes: holes() })
    let auditIssues = 0
    continuityFixesSkipped.value = false
    try {
      const audit = await consistencyService.runTerminalConsistencyAudit(projectId, currentTaskId)
      auditIssues = audit?.issueCount || 0
    } catch (err: any) {
      // An audit outage is not "no contradictions" — record it as unknown
      // so the ledger and the activity log disagree with NO_ISSUES honestly:
      // the prose proceeds (it is written either way) but nothing claims it
      // was checked. Same lie class as eval_unavailable once was.
      console.warn('[useVolumeStoryGenerator] consistency audit failed:', err)
      runHealth.record('audit_unavailable', {
        stage: 'terminal-audit',
        detail: err?.message || String(err)
      })
      const auditPhase = actLog.addPhase(currentTaskId, 'Terminal consistency audit')
      actLog.appendThought(
        currentTaskId,
        auditPhase,
        `\n⚠ Consistency audit did not run (${err?.message || err}) — proceeding with ${auditIssues} confirmed issues, which means unconfirmed, not clean.\n`
      )
      actLog.updatePhase(currentTaskId, auditPhase, { status: 'failed' })
    }

    // The service already ran its fix rounds internally, so any issues left here
    // are ones it could not resolve. Report them, then proceed to commit — the
    // prose is written either way and the report is surfaced in the UI.
    if (auditIssues > 0) {
      const routed = await advance('HAS_ISSUES', {
        issues: consistencyReport.value ? [consistencyReport.value] : []
      })
      if (routed) await advance('MAX_ROUNDS', { round: 1, remaining: auditIssues })
    } else {
      await advance('NO_ISSUES')
    }

    // ── Populate every derived editor surface ──
    //
    // The run has committed the primary data — chapters, scenes, entities, graph
    // edges — but the surfaces built on top of it are not all self-updating. The
    // Story Canvas was only ever written by hand, and the story-bible documents
    // were created when missing but never refreshed, so a finished volume left
    // the canvas empty and the documents describing the project as it stood
    // BEFORE the run. Those same documents are the canon fed back to the model
    // next time, so staleness compounds.
    //
    // Additive and author-safe: an arranged canvas and hand-edited documents are
    // left alone. Never throws — these are derived from data already committed.
    // Status text says what this actually does. It used to promise "Populating
    // canvas, timeline and story bible documents" — but `finalizeStoryArtifacts`
    // only REFRESHES surfaces derived from the bible and touches nothing to do
    // with the timeline, which is a projection of `plotThreads`. With an empty
    // bible it produced an empty canvas while claiming to have populated one.
    progress.statusText = 'Refreshing the canvas and story bible…'
    const artifactsPhase = actLog.addPhase(currentTaskId, 'Story Bible & Canvas')
    try {
      const report = await finalizeStoryArtifacts({
        projectId,
        manuscriptStore,
        storyBibleStore,
        storyDocs: useStoryDocuments()
      })
      actLog.appendThought(currentTaskId, artifactsPhase, describeFinalizeReport(report) + '\n')
      actLog.updatePhase(currentTaskId, artifactsPhase, {
        status: report.errors.length ? 'failed' : 'done',
        detail: `${report.canvasElements} canvas · ${report.documents.length} docs`
      })
      // `report.errors` was collected by three separate failure paths and then
      // used only as a log label. Now it reaches the ledger.
      for (const e of report.errors) {
        runHealth.record('artifact_failed', { stage: 'finalize', detail: e })
      }
    } catch (err: any) {
      console.warn('[useVolumeStoryGenerator] artifact finalization failed:', err)
      runHealth.record('artifact_failed', {
        stage: 'finalize',
        detail: err?.message || String(err)
      })
      actLog.updatePhase(currentTaskId, artifactsPhase, { status: 'failed' })
    }

    // Did this run deliver? Asserted before the run is declared complete.
    assertRunDelivered()

    // ── What the run leaves behind for the NEXT one ──
    // These three tables were empty after a real 13-scene run because nothing in
    // the pipeline ever wrote them. Group B in DERIVED-SURFACES-AUDIT.md.
    await persistRunArtifacts(projectId, { halted: false })

    // Final rollup: the last batch's scenes were committed after the in-run
    // rollup that preceded them, so without this the closing chapters would have
    // no digest and the NEXT run would start blind to how this one ended.
    try {
      await rollupProjectDigests({ projectId, volumeId: volumeId.value })
    } catch (err) {
      console.warn('[useVolumeStoryGenerator] final digest rollup failed:', err)
    }

    // Arrange the network into one box per volume. The grouping already existed
    // but only ever fired from the toolbar button, so a finished run left every
    // generated entity loose on the canvas and the feature read as missing.
    // Non-destructive: each volume's group is reused, manual groups survive.
    try {
      const { placed, grouped } = await groupNetworkByVolume({ projectId })
      if (placed > 0) {
        actLog.appendThought(
          currentTaskId,
          artifactsPhase,
          `Grouped ${placed} network node${placed === 1 ? '' : 's'} into ${grouped} volume${grouped === 1 ? '' : 's'}.\n`
        )
      }
    } catch (err) {
      console.warn('[useVolumeStoryGenerator] group-by-volume after run failed:', err)
    }

    // ── Commit + finalize ──
    await advance('COMMITTED')
    actLog.completeTask(currentTaskId)

    // Run finished cleanly — drop the crash-recovery checkpoint
    void recordRunLifecycle('run-end', 'succeeded', {
      projectId,
      meta: {
        written: written().length,
        total: scenePlan.value.length || written().length
      }
    })
    await clearGenRun(projectId)
    releaseActiveRunLock()
    clearPauseState()

    // Fallback for entry paths that skipped the sequence above (e.g. a
    // single-scene regeneration): make sure the run still lands on `complete`.
    if (phase.value !== 'complete') await advance('WRITING_DONE')

    progress.statusText = 'Done'
    progress.current = written().length
    progress.total = scenePlan.value.length || written().length

    // Leave the user looking at real prose. Without this the editor still shows
    // whatever was open before the run started.
    const firstWritten = written()[0]
    if (firstWritten?.subsectionId) liveDraft.focusSubsection(firstWritten.subsectionId)

    // A scene that failed every attempt leaves a null hole in the positional
    // array; reducing over it unguarded threw *after* the run had succeeded.
    const totalWords = written().reduce((sum, s) => sum + countProseWords(s.prose), 0)

    try {
      const { db } = await import('../services/db-core')
      // Named after what was written: the chapter titles of this run, so the
      // history reads "The Last Log" rather than "Volume Story — 9/15/2026".
      const runTitles = (manuscriptStore.sections || [])
        .filter((s: any) => runCreatedSectionIds.value.has(s.id))
        .map((s: any) => s.title)
        .filter(Boolean)
      const runTitle =
        runTitles.length === 0
          ? 'Generated run'
          : runTitles.length <= 2
            ? runTitles.join(' · ')
            : `${runTitles[0]} … ${runTitles[runTitles.length - 1]} (${runTitles.length} chapters)`
      await (db as any).generatedStories.add({
        projectId,
        title: runTitle,
        generatedAt: new Date().toISOString(),
        totalWords,
        qualityScore: consistencyReport.value
          ? ((consistencyReport.value.characterIssues?.length || 0) +
              (consistencyReport.value.locationIssues?.length || 0)) *
            -1
          : 0
      })
      historyVersion.value += 1
    } catch {
      // Non-critical: generatedStories save
    }
    langfuseService.score(
      generationTraceId.value!,
      'volume-generation',
      error.value ? 0 : 1,
      error.value ? `Failed: ${error.value}` : 'Completed'
    )
  }

  /**
   * Aggregate generated scene content into chapter (section) content.
   *
   * Joins each section's subsections' HTML content (ordered by `order`, skipping
   * empties), separated by `<hr>`. Updates section `content`, `wordCount` (sum of
   * subsection counts), and `status: 'generated'`.
   *
   * Scope guard: only aggregates sections created in THIS run (tracked via
   * `runCreatedSectionIds`), so hand-written/edited chapters are never clobbered.
   */
  async function aggregateChapterContent() {
    const sections = manuscriptStore.sections
    const subsectionsBySection = manuscriptStore.subsectionsBySection

    for (const section of sections) {
      // Only aggregate sections created in this run
      if (!runCreatedSectionIds.value.has(section.id)) continue

      // `subsectionsBySection` is a computed Record<string, any[]>, not a Map
      // (manuscriptStore.ts:74). `.get(id)` therefore read the property named
      // "get", got undefined, and `|| []` turned that into an empty array — so
      // every section hit `subs.length === 0` and chapter aggregation silently
      // did nothing at all.
      const subs = [...(subsectionsBySection[section.id] || [])].sort(
        (a: any, b: any) => (a.order || 0) - (b.order || 0)
      )
      if (subs.length === 0) continue

      const htmlParts = subs.map((s: any) => s.content).filter(Boolean)
      if (htmlParts.length === 0) continue

      // Prose lives in the scene rows only (see CommitService.buildManuscript).
      await manuscriptStore.updateSectionData(
        section.id,
        { status: 'generated' },
        projectStore.currentProjectId
      )
    }
  }

  async function confirmSync(opts: any) {
    await sceneInteractionService.confirmSync(opts)
  }

  async function regenerateScene(projectId: any, sceneIndex: any) {
    speculativeCache.flush()
    await sceneInteractionService.regenerateScene(projectId, sceneIndex)
  }

  async function approveScene() {
    await sceneInteractionService.approveScene()
  }

  async function rejectScene() {
    speculativeCache.flush()
    await sceneInteractionService.rejectScene()
  }

  async function rerequestScene(edits: any) {
    speculativeCache.flush()
    await sceneInteractionService.rerequestScene(edits)
  }

  /**
   * Ask the current run to stop.
   *
   * Aborts the in-flight request via the signal the providers already honour,
   * and the `throwIfAborted()` guards stop the next unit of work from starting.
   * A scene is 3-5 calls, so a run unwinds within roughly one scene rather than
   * one volume.
   *
   * Prose already committed stays committed — that is deliberate. A user who
   * stops after 20 good scenes wants the 20 scenes, not an empty project. The
   * checkpoint written per scene is what makes resuming possible.
   *
   * @returns {boolean} whether there was anything to stop
   */
  function stop() {
    if (!abort.cancel()) return false
    isCancelling.value = true
    progress.statusText = 'Stopping…'
    // A paused run is parked on a promise no other code will ever resolve.
    // Without this, stopping while paused aborts the signal and then waits
    // forever for a gate that never re-checks it.
    pauseGate.clear()
    pauseReason.value = 'user_pause'
    pauseDetail.value =
      'Stopped by user. Completed scenes were saved and the run can be resumed from the last checkpoint.'
    releaseActiveRunLock()
    const pid = writeParams.value?.projectId
    if (pid) void commitService.persistCheckpoint(pid).catch(() => {})
    void recordRunLifecycle('run-stop', 'cancelled', {
      projectId: pid,
      pauseReason: 'user_pause',
      meta: { detail: pauseDetail.value }
    })
    if (currentTaskId) {
      actLog.appendThought(currentTaskId, 0, '\n⏹ Generation stopped by user.\n')
    }
    return true
  }

  /**
   * Ask the run to hold at the next scene boundary.
   *
   * Cooperative, not pre-emptive: the scene in flight finishes rather than
   * being thrown away — it is already paid for. The hold happens in `gate()`,
   * which is also where the phase moves to `paused`, so the state machine
   * reflects where the run actually stopped instead of where the click landed.
   *
   * @returns {boolean} whether there was a running loop to pause
   */
  function pause() {
    if (phase.value !== 'writing') return false
    if (abort.isAborted()) return false
    if (!pauseGate.request()) return false
    progress.statusText = 'Pausing — finishing the current scene…'
    return true
  }

  /**
   * Release a paused run and let the writing loop carry on.
   *
   * The phase returns to `writing` BEFORE the waiters are released: the loop's
   * next act is to dispatch against that phase, and a `SCENE_WRITTEN` arriving
   * while the machine still said `paused` would have no route.
   *
   * @returns {boolean} whether there was a paused run to continue
   */
  async function continueGeneration() {
    if (!isPaused.value && !pauseRequested.value) return false
    // Pausing was asked for but the loop never reached a gate — withdraw the
    // request rather than pausing and immediately continuing.
    if (!isPaused.value) {
      pauseGate.release()
      progress.statusText = 'Writing…'
      return true
    }
    // Phase first, waiters second. The loop's next act is to dispatch against
    // this phase, and a SCENE_WRITTEN arriving while the machine still said
    // `paused` would have no route.
    await advance('RESUMED')
    progress.statusText = 'Resuming…'
    void recordRunLifecycle('run-resume', 'resumed', {
      projectId: writeParams.value?.projectId,
      meta: { mode: 'in-memory' }
    })
    if (currentTaskId) {
      actLog.appendThought(currentTaskId, 0, '\n▶ Generation continued by user.\n')
    }
    pauseGate.release()
    return true
  }

  // ─── Generating on top of an existing manuscript ──────────────────────────
  //
  // Everything above assumes a run owns the book: it plans, it writes, it
  // finishes. That is the only mode there was, which is why a run that stopped
  // partway left the author with no way forward except starting over and
  // throwing away what had been written.
  //
  // These three operations work the other direction — they read the manuscript
  // as it stands and add to it:
  //
  //   fill    — write the scenes that were planned but never drafted
  //   extend  — plan and write new chapters that continue the existing story
  //   expand  — rewrite one thin scene at length, in place
  //
  // All three go through `writeSceneWithGate`, so continuation prose gets the
  // same quality gate, scene chunking, entity scoping and live streaming as a
  // first-pass draft rather than a second, weaker writing path.

  /** Read the project's current state without generating anything. */
  async function surveyContinuation(projectId: any) {
    if (!projectId) return null
    if ((manuscriptStore.sections as any[]).length === 0) {
      await manuscriptStore.loadManuscript(projectId)
    }
    return surveyManuscript(manuscriptStore.sections as any[], manuscriptStore.subsections as any[])
  }

  /**
   * Write a set of already-materialized scenes into their subsections.
   *
   * Serial, deliberately. The parallel writer exists to fill an empty book fast;
   * here every scene is being fitted between prose that already exists, and the
   * scene before is part of the context for the scene after. Writing them out of
   * order would be faster and worse.
   */
  async function writeScenesInto(
    targets: any[],
    {
      projectId,
      survey,
      checkpointPlan,
      targetWords,
      storyBibleDocs,
      storyArc,
      storyContract,
      instructions,
      onChunk
    }: any
  ) {
    const report = emptyReport()
    report.remaining = targets.length
    let consecutiveFailures = 0

    const existingEntitiesJson = await scopedEntitiesBlob(projectId)

    for (const target of targets) {
      await gate()

      const scene = {
        ...briefForScene(target, checkpointPlan, targetWords),
        subsectionId: target.subsectionId
      }
      const phaseLabel = `Continuing: "${target.title}"`
      const scenePhase = actLog.addPhase(currentTaskId, phaseLabel)
      const stream = makeSceneStream({ scene, sceneIndex: target.index, onChunk })

      progress.statusText = `Writing "${target.title}" (${report.written + report.failed + 1} of ${targets.length})...`
      progress.sceneLabel = target.title

      try {
        const sceneLedger = {
          ...currentRunLedger(projectId),
          chapterId: (target.sectionId ?? null) as string | number | null,
          sceneId: (target.subsectionId ?? null) as string | number | null
        }
        const { chosenProse, chosenStructured } = await writeSceneWithGate({
          scene,
          sceneIndex: target.index,
          scenePhase,
          storyArc,
          chapterLog: target.chapterSummary
            ? `This scene belongs to "${target.chapterTitle}": ${target.chapterSummary}`
            : '',
          storyBible: storyBibleDocs,
          storyContract,
          existingEntitiesJson,
          // The prose on either side of this scene, so the new text joins the
          // book instead of restarting it — plus the research it draws on.
          embeddingContext: [
            neighbourContext(survey, target.index),
            instructions || '',
            await researchCitationsFor(scene, projectId)
          ]
            .filter(Boolean)
            .join('\n\n'),
          emitChunk: stream.emitChunk,
          ledger: { ...sceneLedger, step: 'write-continuation' }
        })

        const prose = chosenProse
        if (!prose || !prose.trim()) {
          // An empty result is a failure, not a success with no words. Recording
          // it as `generated` is what let a run of empty scenes look finished.
          stream.abandon()
          actLog.updatePhase(currentTaskId, scenePhase, { status: 'failed' })
          await manuscriptStore.updateSubsectionData(
            target.subsectionId,
            { contentStatus: 'failed' },
            projectId
          )
          report.failed++
          report.remaining--
          continue
        }

        stream.done(prose)
        const wordCount = countProseWords(prose)
        await manuscriptStore.updateSubsectionData(
          target.subsectionId,
          { content: proseToHtml(prose), wordCount, contentStatus: 'generated' },
          projectId
        )

        // Keep the survey current: the scene just written is context for the next.
        target.prose = prose
        target.wordCount = wordCount

        const summary = await computeSummary(prose, chosenStructured, {
          ...sceneLedger,
          step: 'scene-summary'
        })
        // The next scene is shown this summary, not this scene's prose (§48).
        target.summary = summary
        writtenScenes.value[target.index] = {
          title: target.title,
          prose,
          summary,
          characters: scene.charactersPresent || scene.characters || [],
          location: scene.location || '',
          sceneNumber: target.sceneNumber,
          subsectionId: target.subsectionId,
          keyFacts: Array.isArray(chosenStructured?.keyFacts) ? chosenStructured.keyFacts : []
        }

        report.written++
        report.words += wordCount
        report.remaining--
        consecutiveFailures = 0
        progress.current = report.written
        actLog.updatePhase(currentTaskId, scenePhase, { status: 'done' })
      } catch (err: any) {
        stream.abandon()
        actLog.updatePhase(currentTaskId, scenePhase, { status: 'failed' })
        if (!report.error) report.error = err?.message || String(err)
        if (isFatalRunError(err)) {
          // Budget spent or user stopped: every remaining scene would fail the
          // same way. Report where it got to instead of grinding through them.
          report.stoppedBy = describeRunFailure(err)
          report.pauseReason = isAbortError(err) ? 'user_pause' : classifyPauseReason(err)
          return report
        }
        console.warn('[useVolumeStoryGenerator] continuation scene failed:', target.title, err)
        report.failed++
        report.remaining--
        consecutiveFailures++

        // Same reasoning as the drafting path: a run producing nothing is not
        // unlucky, it is broken. Without this the continuation walked every
        // remaining scene and logged an identical failure for each one.
        if (consecutiveFailures >= WRITE_FAILURE_STREAK_ABORT && report.written === 0) {
          report.stoppedBy =
            `the first ${consecutiveFailures} scenes all failed to produce prose ` +
            `(${err.message || 'unknown error'}). Nothing was written, so no work is lost.`
          report.pauseReason = classifyPauseReason(err)
          return report
        }
      }
    }

    return report
  }

  /** Shared setup for every continuation run. */
  async function beginContinuation(
    projectId: any,
    label: string,
    sceneCount: number,
    wordsPerScene?: number
  ) {
    const lockClaim = await claimRunLock(projectId)
    if (!lockClaim.acquired) {
      throw new Error(
        'This project already has an active generation run in another tab or session. Resume or stop that run before starting a new one.'
      )
    }
    abort.renew()
    isCancelling.value = false
    clearPauseState()
    liveDraft.reset()
    error.value = null
    continuationReport.value = null
    isContinuing.value = true
    // Continuation reuses the one-click quality gate — an author asking for more
    // prose wants it held to the same bar as the first pass.
    autoMode.value = true
    // A continuation is a new operation on the manuscript, so it gets its own
    // run/checkpoint identity instead of inheriting the last full run's. Every
    // writer/critic/summary call made below reconciles to this identity.
    const continuationRunId = `cont-gen-${projectId}-${Date.now()}`
    generationTraceId.value = continuationRunId
    generationRunId.value = continuationRunId
    generationCheckpointId.value = continuationRunId
    writeParams.value = {
      ...(writeParams.value || {}),
      projectId,
      runId: continuationRunId,
      checkpointId: continuationRunId,
      threadId: continuationRunId
    }
    activeContinuationLabel = label
    activeContinuationIdentity = {
      projectId,
      runId: continuationRunId,
      checkpointId: continuationRunId
    }
    currentTaskId = actLog.addTask({ name: label, type: 'generation' })
    void recordRunLifecycle('continuation-start', 'started', {
      projectId,
      identity: activeContinuationIdentity,
      meta: { label, sceneCount }
    })
    progress.current = 0
    progress.total = sceneCount
    // A long scene is written in sections, each with its own writer call and
    // critique: budget those, or a run of long chapters runs out part-way (§48).
    sizeSessionBudget({
      chapters: Math.max(1, Math.ceil(sceneCount / 3)),
      scenes: sceneCount * sectionsForScene(wordsPerScene)
    })
    return useStoryDocuments().getStoryDocumentContext(projectId)
  }

  function recordContinuationFailure(err: unknown) {
    if (!activeContinuationIdentity) return
    void recordRunLifecycle('continuation-end', isAbortError(err) ? 'cancelled' : 'failed', {
      identity: activeContinuationIdentity,
      pauseReason: isAbortError(err) ? 'user_pause' : classifyPauseReason(err),
      error: err instanceof Error ? err.message : String(err),
      meta: { label: activeContinuationLabel }
    })
    activeContinuationIdentity = null
  }

  function endContinuation(report: any) {
    continuationReport.value = report
    isContinuing.value = false
    isCancelling.value = false
    releaseActiveRunLock()
    if (activeContinuationIdentity) {
      void recordRunLifecycle('continuation-end', report?.stoppedBy ? 'cancelled' : 'succeeded', {
        identity: activeContinuationIdentity,
        pauseReason: report?.pauseReason ?? null,
        error: report?.stoppedBy || report?.error || null,
        meta: {
          label: activeContinuationLabel,
          written: report?.written ?? 0,
          failed: report?.failed ?? 0,
          words: report?.words ?? 0,
          remaining: report?.remaining ?? 0
        }
      })
      activeContinuationIdentity = null
    }
    progress.statusText = report?.stoppedBy
      ? `Stopped — ${describeReport(report)}`
      : `Done — ${describeReport(report)}`
    if (currentTaskId) actLog.completeTask(currentTaskId)
    return report
  }

  /**
   * Write every planned-but-unwritten scene in the project.
   *
   * This is the direct answer to a run that planned a hundred chapters and
   * drafted none of them: the structure is already correct and already on disk,
   * so there is nothing to re-plan — only prose to write into it.
   *
   * @param {boolean} [includeShort] Also redraft scenes that came out as stubs.
   */
  async function continueDrafting({ projectId, includeShort, targetWords, onChunk }: any) {
    if (isContinuing.value) return null
    const survey = await surveyContinuation(projectId)
    if (!survey) return null

    const targets = includeShort
      ? [...survey.unwritten, ...survey.short].sort((a, b) => a.index - b.index)
      : survey.unwritten
    if (targets.length === 0) {
      return endContinuation({ ...emptyReport(), skipped: survey.scenes.length })
    }

    const run = await getGenRun(projectId)
    const checkpointPlan = Array.isArray(run?.state?.scenePlan) ? run.state.scenePlan : null
    const storyBibleDocs = await beginContinuation(
      projectId,
      'Continue drafting',
      targets.length,
      targetWords || 1200
    )

    try {
      const report = await writeScenesInto(targets, {
        projectId,
        survey,
        checkpointPlan,
        targetWords: targetWords || 1200,
        storyBibleDocs,
        storyArc: run?.state?.storyArc || null,
        storyContract: run?.state?.storyContract || '',
        onChunk
      })
      return endContinuation(report)
    } catch (err: any) {
      error.value = describeRunFailure(err)
      isContinuing.value = false
      releaseActiveRunLock()
      recordContinuationFailure(err)
      throw err
    }
  }

  /**
   * Write a What If branch's rewritten scenes (WHATIF-AND-IMPORT-PLAN.md,
   * step 4). The branch is the active manuscript; the scenes the plan revises
   * are blank with their new brief in `description`, so they are exactly the
   * survey's unwritten scenes, written in reading order against the prose
   * before each one -- the kept scenes included.
   *
   * The canon is the caller's, not the story documents: those describe the
   * whole book, including the future this branch replaces. An imported book
   * has no run to take a story arc from, so its read profile stands in.
   */
  async function writeWhatIf({
    projectId,
    canon,
    instructions,
    targetWords,
    onChunk
  }: {
    projectId: string
    canon: string
    instructions: string
    targetWords?: number
    onChunk?: (chunk: string) => void
  }) {
    if (isContinuing.value) return null
    const survey = await surveyContinuation(projectId)
    if (!survey) return null
    const targets = survey.unwritten
    if (targets.length === 0) {
      return endContinuation({ ...emptyReport(), skipped: survey.scenes.length })
    }
    const run = await getGenRun(projectId)
    const { getProject } = await import('../services/db-projects')
    const profile = (await getProject(projectId))?.storyProfile
    const storyArc =
      run?.state?.storyArc ||
      (profile
        ? {
            genre: profile.genre,
            tone: profile.tone,
            centralConflict: profile.centralConflict,
            premise: profile.premise,
            themes: profile.themes
          }
        : null)
    await beginContinuation(projectId, 'Write What If', targets.length, targetWords || 1200)
    try {
      const report = await writeScenesInto(targets, {
        projectId,
        survey,
        checkpointPlan: null,
        targetWords: targetWords || 1200,
        storyBibleDocs: canon,
        storyArc,
        storyContract: '',
        instructions,
        onChunk
      })
      return endContinuation(report)
    } catch (err) {
      error.value = describeRunFailure(err as Error)
      isContinuing.value = false
      releaseActiveRunLock()
      recordContinuationFailure(err)
      throw err
    }
  }

  /**
   * Write one scene into an existing scene row, with the writer's brief as the
   * instruction. This is what "Generate scene" means when a scene is open: the
   * prose lands where the cursor is. It used to spin up the whole volume
   * pipeline instead and create a new volume and chapter for one scene.
   */
  async function writeSceneInto({
    projectId,
    subsectionId,
    instructions,
    targetWords,
    onChunk
  }: any) {
    if (isContinuing.value) return null
    const survey = await surveyContinuation(projectId)
    const target = survey?.scenes.find((s: any) => s.subsectionId === subsectionId)
    if (!survey || !target) return null

    const run = await getGenRun(projectId)
    const storyBibleDocs = await beginContinuation(projectId, 'Write scene', 1)
    try {
      const report = await writeScenesInto([{ ...target, brief: instructions || target.brief }], {
        projectId,
        survey,
        checkpointPlan: null,
        targetWords: targetWords || 1200,
        storyBibleDocs,
        storyArc: run?.state?.storyArc || null,
        storyContract: run?.state?.storyContract || '',
        instructions,
        onChunk
      })
      return endContinuation(report)
    } catch (err: any) {
      error.value = describeRunFailure(err)
      isContinuing.value = false
      releaseActiveRunLock()
      recordContinuationFailure(err)
      throw err
    }
  }

  /**
   * Plan and write new chapters that continue the existing story.
   *
   * The existing draft is passed to the director as evidence and to the writer
   * as canon, so the new chapters pick up from where the book actually ends
   * rather than restarting the premise — which is what happens if you simply run
   * the generator again on the same project.
   */
  async function extendStory({
    projectId,
    volumes = 1,
    chaptersPerVolume = 1,
    scenesPerChapter = 3,
    wordsPerChapter = 3000,
    synopsis,
    genre,
    tone,
    focus,
    onChunk
  }: any) {
    if (isContinuing.value) return null
    const survey = await surveyContinuation(projectId)
    if (!survey) return null

    const chapters = Math.max(1, volumes * chaptersPerVolume)
    const newScenes = chapters * Math.max(1, scenesPerChapter)
    const storyBibleDocs = await beginContinuation(projectId, 'Extend story', newScenes)

    try {
      progress.statusText = `Planning ${chapters} new chapter(s) from the existing draft...`

      // What the story has actually become, in its own words. Titles alone are
      // not enough — the director has to know where the book currently ends to
      // write a chapter that follows it.
      const tail = survey.written.slice(-6)
      const storySoFar = tail.length
        ? '# The story so far (already written — continue from here)\n' +
          tail
            .map((s) => {
              const text = stripHtmlTags(String(s.prose))
              return `- ${s.chapterTitle} / "${s.title}": ${text.slice(0, 400)}…`
            })
            .join('\n')
        : ''
      const lastScene = survey.written[survey.written.length - 1]
      const endsOn = lastScene
        ? `\n\nThe manuscript currently ENDS on "${lastScene.title}" (in "${lastScene.chapterTitle}"). Chapter 1 of this continuation must follow directly from that moment.`
        : ''

      const evidence = [storyBibleDocs, storySoFar].filter(Boolean).join('\n\n') + endsOn

      const directorResult = await runStageWithHeartbeat(
        projectId,
        'structure',
        (heartbeat, stageSignal) =>
          director.generateStoryPlan({
            goal: {
              premise: buildEnhancedSynopsis(
                synopsis || survey.scenes[0]?.chapterSummary || 'Continue the existing story',
                null,
                focus
              ),
              genre,
              tone,
              wordTarget: chapters * wordsPerChapter,
              horizon: 'long_term',
              structure: { volumes, chaptersPerVolume, chapters, scenesPerChapter, wordsPerChapter }
            },
            evidence,
            research: null,
            signal: stageSignal,
            ledger: { ...currentRunLedger(projectId), step: 'plan-story-structure' },
            // Same thread catalog as the main planning path.
            plotThreads: storyBibleStore.plotThreads as any[],
            onPartialData: (_t: any, name: any) => {
              heartbeat(name)
              actLog.appendThought(currentTaskId, 0, `• ${name}\n`)
            }
          }),
        undefined,
        abort.signal()
      )

      const newChapters = directorResult.chapters || []
      if (newChapters.length === 0) throw new Error('The planner returned no new chapters')

      // Materialize the new chapters AFTER the existing ones. `order` continues
      // from the current section count so the additions read as a continuation
      // rather than being interleaved into the existing book.
      progress.statusText = 'Adding chapters…'
      const branchId = (branchStore as any).activeBranch?.id
      const targetVolumeId =
        (manuscriptStore.sections as any[]).slice(-1)[0]?.volumeId || volumeId.value || null

      const groups = newChapters
        .filter((c: any) => Array.isArray(c.scenes) && c.scenes.length > 0)
        .map((c: any, i: number) => ({
          title: c.title || `Chapter ${survey.chapters + i + 1}`,
          scenes: c.scenes.map((s: any, j: number) => ({
            ...s,
            sceneNumber: survey.scenes.length + i * scenesPerChapter + j + 1,
            estimatedWords: Math.round(wordsPerChapter / Math.max(1, scenesPerChapter))
          })),
          volumeId: targetVolumeId,
          chapterMeta: c
        }))

      const created = await batchCreatePlanStructure({
        projectId,
        groups,
        branchId,
        startOrder: survey.chapters
      })
      // Same run-created tracking as the main planning path (see above).
      for (const sec of created) {
        runCreatedSectionIds.value.add(sec.id)
      }
      await manuscriptStore.loadManuscript(projectId)

      const extended = surveyManuscript(
        manuscriptStore.sections as any[],
        manuscriptStore.subsections as any[]
      )
      const newIds = new Set(created.flatMap((s: any) => s.subsectionIds))
      const targets = extended.scenes.filter((s) => newIds.has(s.subsectionId))
      const plannedBriefs = created.flatMap((s: any) => s.scenes)

      progress.total = targets.length
      const report = await writeScenesInto(targets, {
        projectId,
        survey: extended,
        checkpointPlan: plannedBriefs,
        targetWords: Math.round(wordsPerChapter / Math.max(1, scenesPerChapter)),
        storyBibleDocs,
        storyArc: directorResult.storyArc,
        storyContract: '',
        onChunk
      })
      return endContinuation(report)
    } catch (err: any) {
      error.value = describeRunFailure(err)
      isContinuing.value = false
      releaseActiveRunLock()
      recordContinuationFailure(err)
      throw err
    }
  }

  /**
   * Redraft one scene at length, keeping its place in the book.
   *
   * The existing prose is handed back as the thing being rewritten, not as
   * context to continue from — otherwise the model appends a second scene to the
   * first instead of replacing it.
   */
  async function expandScene({
    projectId,
    subsectionId,
    targetWords = 1500,
    instructions,
    onChunk
  }: any) {
    if (isContinuing.value) return null
    const survey = await surveyContinuation(projectId)
    if (!survey) return null

    const target = survey.scenes.find((s) => s.subsectionId === subsectionId)
    if (!target) return null

    const existing = stripHtmlTags(String(target.prose))
    const rewriteBrief = [
      existing
        ? `EXISTING DRAFT OF THIS SCENE (rewrite it at greater length — keep every event, character and outcome; add depth, sensory detail and interiority rather than new plot):\n${existing}`
        : '',
      instructions ? `AUTHOR'S INSTRUCTIONS: ${instructions}` : ''
    ]
      .filter(Boolean)
      .join('\n\n')

    const run = await getGenRun(projectId)
    const storyBibleDocs = await beginContinuation(projectId, `Expand "${target.title}"`, 1)

    try {
      const report = await writeScenesInto([target], {
        projectId,
        survey,
        checkpointPlan: Array.isArray(run?.state?.scenePlan) ? run.state.scenePlan : null,
        targetWords,
        storyBibleDocs,
        storyArc: run?.state?.storyArc || null,
        storyContract: run?.state?.storyContract || '',
        instructions: rewriteBrief,
        onChunk
      })
      return endContinuation(report)
    } catch (err: any) {
      error.value = describeRunFailure(err)
      isContinuing.value = false
      releaseActiveRunLock()
      recordContinuationFailure(err)
      throw err
    }
  }

  async function reset() {
    // Abort before clearing. Previously reset() cleared the refs while in-flight
    // fetches kept running and their writers kept writing into the store behind
    // it — the state came back, seconds after being wiped.
    stop()
    abort.reset()
    isCancelling.value = false
    clearPauseState()
    releaseActiveRunLock()
    speculativeCache.flush()
    liveDraft.reset()

    await delegatorApi.dispatch('RESET', undefined)
    progress.current = 0
    progress.total = 0
    progress.sceneLabel = ''
    error.value = null
    volumeId.value = null
    scenePlan.value = []
    writtenScenes.value = []
    consistencyReport.value = null
    syncPreview.value = []
    structuredResults = []
    rejectedPatterns.value = []
    hasPendingBatches.value = false
    pendingBatchStart.value = 0
    lastSyncedResultIndex.value = 0
    writeParams.value = null
    sceneReviewMode.value = false
    autoMode.value = false
    runFailedScenes.value = 0
    evalUnavailableCount.value = 0
    currentSceneResult.value = null
    currentWriteIndex.value = 0
    runHealth.reset()
    runHealthViolations.value = []
    bibleChangesDiscovered.value = 0
    scenesSynced.value = 0
    // Rehydrate prompt adjuster from persisted history instead of clearing
    // This preserves cross-run hint history and repeat-dampening
    await rehydratePromptAdjuster(
      projectStore.currentProjectId,
      workspaceType.value,
      promptAdjuster
    )
  }

  return {
    /** The run's one session budget — the Delegator's, shared by every instance. */
    get sessionBudget() {
      return delegatorApi.memory.instances.sessionBudget
    },
    phase,
    progress,
    error,
    volumeId,
    scenePlan,
    // Read-only views of the outline the scenes were planned from, for the
    // plan preview and headless runs; the run state itself is not exposed.
    chapterPlan: readonly(chapterPlan),
    spineArray: readonly(spineArray),
    writtenScenes,
    consistencyReport,
    rejectedPatterns,
    evalUnavailableCount,
    stop,
    skipContinuityFixes,
    continuityFixesSkipped,
    continuityFixesEnabled,
    // The fix rounds run only when both hold; the run view offers "Keep the
    // prose as written" only then.
    continuityFixesActive: computed(() => autoMode.value && continuityFixesEnabled.value),
    historyVersion,
    isCancelling,
    pause,
    continueGeneration,
    isPaused,
    pauseRequested,
    pauseReason,
    pauseDetail,
    // A run is holdable only while the writing loop is live; a run is
    // continuable the moment a hold has been asked for, so the button can flip
    // back before the loop has actually reached its gate.
    canPause: computed(() => phase.value === 'writing' && !isPaused.value && !pauseRequested.value),
    canContinue: computed(() => isPaused.value || pauseRequested.value),
    isBootstrapping: bootstrapper.isBootstrapping,
    isWriting: writer.isWriting,
    isCheckingConsistency: critic.isCheckingConsistency,
    startGeneration,
    // Generating on top of an existing manuscript
    isContinuing,
    continuationReport,
    surveyContinuation,
    continueDrafting,
    writeWhatIf,
    writeSceneInto,
    extendStory,
    expandScene,
    describeContinuation: describeReport,
    confirmPlan,
    dropEmptyRunVolume,
    confirmSync,
    syncPreview,
    prefetchStats,
    runHealth,
    runHealthViolations,
    bibleChangesDiscovered,
    scenesSynced,
    hasPendingBatches,
    pendingBatchStart,
    logRejectedPattern,
    getResumableRun,
    resumeGeneration,
    runFailedScenes,
    sceneReviewMode,
    autoMode,
    inlineEvalEnabled,
    followInEditor,
    setFollowInEditor(value: boolean) {
      followInEditor.value = !!value
      liveDraft.setEnabled(followInEditor.value)
    },
    currentSceneResult,
    currentWriteIndex,
    approveScene,
    rejectScene,
    rerequestScene,
    regenerateScene,
    reset,
    delegator: delegatorApi.delegator,
    memory: delegatorApi.memory,
    dispatch: delegatorApi.dispatch,
    runCreatedSectionIds,
    aggregateChapterContent
  }
}

export {
  buildEmbeddingContext,
  selectRelevantPriorScenes,
  formatFullSpineEntry,
  compressSpine,
  buildExistingEntitiesBlob,
  buildSceneEntitiesBlob,
  parallelWithLimit,
  generateSpine,
  fallbackSpineEntry,
  detectSceneConflicts,
  resolveSceneConflicts,
  assertProse,
  batchEndIndex,
  runBatchLoop
}
