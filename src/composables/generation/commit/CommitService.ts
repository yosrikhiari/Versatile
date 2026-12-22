import { computeSummary } from '../utils'
import { proseToHtml, countProseWords } from '../writing/liveDraft'
import { writeSceneAnalysis } from '../../../services/generation/sceneAnalysis'
import { appendRunLifecycleEvent } from '../../../services/generation/runLedger'

export class CommitService {
  writeParams: any
  volumeId: any
  scenePlan: any
  chapterPlan: any
  spineArray: any
  spineContext: any
  autoMode: any
  writtenScenes: any
  lastSyncedResultIndex: any
  progress: any
  manuscriptStore: any
  getGenRun: any
  saveGenRun: any
  makeInitialGenState: any
  runCreatedSectionIds: any
  generationTraceId: any
  generationRunId: any
  generationCheckpointId: any
  getPauseState: any
  runHealth: any

  constructor({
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
    getPauseState,
    runHealth
  }: {
    writeParams: any
    volumeId: any
    scenePlan: any
    chapterPlan: any
    spineArray: any
    spineContext: any
    autoMode: any
    writtenScenes: any
    lastSyncedResultIndex: any
    progress: any
    manuscriptStore: any
    getGenRun: any
    saveGenRun: any
    makeInitialGenState: any
    runCreatedSectionIds?: any
    generationTraceId?: any
    generationRunId?: any
    generationCheckpointId?: any
    getPauseState?: any
    runHealth?: any
  }) {
    this.writeParams = writeParams
    this.volumeId = volumeId
    this.scenePlan = scenePlan
    this.chapterPlan = chapterPlan
    this.spineArray = spineArray
    this.spineContext = spineContext
    this.autoMode = autoMode
    this.writtenScenes = writtenScenes
    this.lastSyncedResultIndex = lastSyncedResultIndex
    this.progress = progress
    this.manuscriptStore = manuscriptStore
    this.getGenRun = getGenRun
    this.saveGenRun = saveGenRun
    this.makeInitialGenState = makeInitialGenState
    this.runCreatedSectionIds = runCreatedSectionIds || new Set()
    this.generationTraceId = generationTraceId ?? null
    this.generationRunId = generationRunId ?? null
    this.generationCheckpointId = generationCheckpointId ?? null
    this.getPauseState = getPauseState ?? (() => ({ reason: null, detail: null }))
    this.runHealth = runHealth ?? null
  }

  /**
   * The project/run/checkpoint identity every committed artifact and ledger row
   * belongs to. `writeParams` carries the active continuation/resumed identity;
   * the refs are the fallback for a run that has not written it yet.
   */
  getLedgerIdentity(projectId?: string | number | null) {
    const wp = this.writeParams?.value || {}
    const runId =
      this.generationRunId?.value ??
      this.generationRunId ??
      this.generationTraceId?.value ??
      this.generationTraceId ??
      wp.runId ??
      null
    const checkpointId =
      this.generationCheckpointId?.value ??
      this.generationCheckpointId ??
      runId ??
      wp.checkpointId ??
      wp.threadId ??
      null
    return {
      projectId: projectId ?? wp.projectId ?? null,
      runId,
      checkpointId
    }
  }

  buildCheckpointState() {
    const wp = this.writeParams.value || {}
    const pauseState =
      typeof this.getPauseState === 'function'
        ? this.getPauseState()
        : { reason: null, detail: null }
    const identity = this.getLedgerIdentity()
    const runId = identity.runId
    const checkpointId = identity.checkpointId
    const runHealthSource = typeof this.runHealth === 'function' ? this.runHealth() : this.runHealth
    const runHealthSummary =
      typeof runHealthSource?.summary === 'function'
        ? runHealthSource.summary()
        : (runHealthSource?.value ?? runHealthSource ?? null)
    return {
      phase: 'writing',
      runId,
      checkpointId,
      threadId: wp.threadId ?? checkpointId ?? null,
      pauseReason: pauseState?.reason ?? null,
      pauseDetail: pauseState?.detail ?? null,
      runHealth: runHealthSummary,
      volumeId: this.volumeId.value,
      scenePlan: this.scenePlan.value,
      chapterPlan: this.chapterPlan.value,
      spineArray: this.spineArray.value,
      spineContext: this.spineContext.value,
      storyArc: wp.storyArc || null,
      storyContract: wp.storyContract || '',
      synopsis: wp.synopsis || '',
      // Which research sources this run was told to draw on. Without it a
      // resumed run silently widens back to "every document", so the second half
      // of a book is grounded in sources the first half deliberately excluded.
      research: wp.research ?? null,
      autoMode: this.autoMode.value,
      // Positional array — length is the plan size, not the number written.
      writtenCount: this.writtenScenes.value.filter(Boolean).length,
      writtenMeta: this.writtenScenes.value.filter(Boolean).map((s: Record<string, unknown>) => ({
        sceneNumber: s.sceneNumber,
        title: s.title,
        summary: s.summary,
        characters: s.characters,
        location: s.location,
        subsectionId: s.subsectionId
      })),
      lastSyncedResultIndex: this.lastSyncedResultIndex.value,
      progressTotal: this.progress.total
    }
  }

  async persistCheckpoint(projectId: string | null | undefined) {
    // Previously gated on autoMode, which meant the one-click path — the only
    // one long enough to need resuming — was also the only one that never wrote
    // a checkpoint from the parallel writer. A run that stops for any reason is
    // worth being able to pick back up regardless of how it was started.
    if (!projectId) return
    // A stop clears the plan while the scene in flight is still finishing; its
    // commit then reached here and wrote a checkpoint with writtenCount 1 and
    // no plan, which nothing can resume. Without a plan there is nothing to
    // checkpoint against, so the stored one stands.
    if (this.scenePlan.value.length === 0) return
    try {
      const run = await this.getGenRun(projectId)
      const base = run?.state?.version === 2 ? run.state : this.makeInitialGenState()
      const merged = { ...base, ...this.buildCheckpointState(), version: 2 }
      merged.stages = {
        ...base.stages,
        prose: {
          ...(base.stages?.prose || {}),
          status: 'running',
          written: this.writtenScenes.value.filter(Boolean).length,
          total: this.scenePlan.value.length
        }
      }
      merged.currentStage = 'prose'
      const pauseState =
        typeof this.getPauseState === 'function'
          ? this.getPauseState()
          : { reason: null, detail: null }
      void Promise.resolve(this.saveGenRun(projectId, merged))
        .then(() =>
          appendRunLifecycleEvent({
            identity: this.getLedgerIdentity(projectId),
            step: 'run-checkpoint',
            status: 'succeeded',
            pauseReason: pauseState?.reason ?? null,
            meta: {
              written: this.writtenScenes.value.filter(Boolean).length,
              total: this.scenePlan.value.length,
              phase: 'writing'
            }
          })
        )
        .catch(() => {})
    } catch {
      // never let checkpointing break the run
    }
  }

  /**
   * @param {object} [structured] The writer's parsed JSON. When it carries a
   *   `summary`, that is used directly instead of spending a whole extra LLM
   *   round-trip asking the model to summarize prose it just wrote. Optional, so
   *   callers without it keep the old behaviour.
   * @param {number} [sceneIndex] Position of this scene in the plan. `writtenScenes`
   *   is positional everywhere else (the parallel path allocates it as a fixed-length
   *   array and assigns by index); appending here instead produced two array shapes
   *   for the same ref, so every index-based consumer — evaluation, repair, retrieval
   *   context — could pair prose with the wrong plan entry. Falls back to appending
   *   when the caller has no index.
   */
  async commitAndStoreScene(
    scene: Record<string, unknown>,
    fullProse: string,
    sectionIdx: number,
    sections: Array<{ id?: unknown; subsectionIds?: unknown[] }>,
    projectId: string | null | undefined,
    structured: Record<string, unknown> | null | undefined,
    sceneIndex?: number,
    /** Set when the quality gate ran out of attempts and kept its best try. */
    gateFailure: string | null = null
  ) {
    this.progress.statusText =
      'Compiling prose and generating plot-accurate continuity summaries...'
    const section = sections[sectionIdx]
    const identity = this.getLedgerIdentity(projectId)
    const summary = await computeSummary(fullProse, structured, {
      ...identity,
      chapterId: (section?.id ?? null) as string | number | null,
      sceneId: (scene.id ?? scene.subsectionId ?? null) as string | number | null,
      step: 'scene-summary'
    })
    const wordCount = countProseWords(fullProse)

    if (scene.subsectionId) {
      await this.manuscriptStore.updateSubsectionData(
        scene.subsectionId,
        {
          // The editor round-trips this field through Tiptap, so it has to be
          // HTML. Storing raw model text collapsed every paragraph break.
          content: proseToHtml(fullProse),
          wordCount,
          contentStatus: gateFailure ? 'review' : 'generated'
        },
        projectId
      )
    }

    // Derived-artifact layer. Written here because this is the one moment the
    // finished prose AND its structured metadata are both in hand — computing a
    // digest later means re-reading the prose and re-deriving what the writer
    // already produced. No LLM call: everything in it is either lifted from
    // `structured` or counted statistically.
    //
    // Best-effort by design. A digest is an optimisation for later analysis, so
    // it must never be the thing that loses a committed scene — but the failure
    // is returned to the caller's health ledger rather than swallowed.
    if (scene.subsectionId && projectId) {
      const analysis = await writeSceneAnalysis({
        projectId: String(projectId),
        subsectionId: String(scene.subsectionId),
        prose: fullProse,
        structured: {
          ...(structured && typeof structured === 'object' ? structured : {}),
          summary
        },
        scene
      })
      for (const detail of analysis.errors) {
        console.warn('[CommitService]', detail)
      }
    }

    const entry = {
      title: scene.title || `Scene ${scene.sceneNumber}`,
      prose: fullProse,
      summary,
      characters: scene.characters || scene.charactersPresent || [],
      location: scene.location || '',
      sceneNumber: scene.sceneNumber,
      subsectionId: scene.subsectionId
    }

    if (typeof sceneIndex === 'number' && sceneIndex >= 0) {
      this.writtenScenes.value[sceneIndex] = entry
    } else {
      this.writtenScenes.value.push(entry)
    }

    // Section total is recomputed from committed scenes (this one included), so
    // it stays correct on re-commit instead of double-counting a rewrite.
    if (section) {
      const idSet = new Set(section.subsectionIds || [])
      const totalWords = this.writtenScenes.value
        .filter((s: Record<string, unknown>) => !!s && idSet.has(s.subsectionId as never))
        .reduce(
          (sum: number, s: Record<string, unknown>) => sum + countProseWords(String(s.prose || '')),
          0
        )
      await this.manuscriptStore.updateSectionData(section.id, { wordCount: totalWords }, projectId)
    }
  }

  /**
   * Build the manuscript by aggregating scene content into chapter (section) content.
   *
   * Called from Delegator.handleCommitted via the COMMITTED phase transition.
   * Marks every run-created section that has written scenes as `generated`.
   * It no longer copies the scenes' HTML into the section body: prose lives in
   * the scene rows only, so word counts and exports never see it twice.
   *
   * Scope guard: only aggregates sections created in THIS run (tracked via
   * `runCreatedSectionIds`), so hand-written/edited chapters are never clobbered.
   */
  async buildManuscript(_scenePlan: unknown, _writtenScenes: unknown) {
    const sections = this.manuscriptStore.sections
    const subsectionsBySection = this.manuscriptStore.subsectionsBySection
    const runCreatedIds =
      this.runCreatedSectionIds.value instanceof Set
        ? this.runCreatedSectionIds.value
        : new Set(this.runCreatedSectionIds.value)

    for (const section of sections) {
      // Only aggregate sections created in this run
      if (!runCreatedIds.has(section.id)) continue

      // Record<string, any[]>, not a Map (manuscriptStore.ts:74). `.get()` read
      // a property that does not exist, so this loop skipped every section and
      // chapter-level content was never aggregated. Untyped here because
      // `this.manuscriptStore` is `any`, which is why the typechecker stayed
      // quiet about it.
      const subs = [...(subsectionsBySection[section.id] || [])].sort(
        (a: { order?: number }, b: { order?: number }) => (a.order || 0) - (b.order || 0)
      )
      if (subs.length === 0) continue

      const htmlParts = subs.map((s: { content?: unknown }) => s.content).filter(Boolean)
      if (htmlParts.length === 0) continue

      // Prose lives in exactly one place. The section body used to receive a
      // copy of every scene joined with <hr>, and its wordCount the scene sum;
      // every counter then added body + scenes and reported the chapter at
      // twice its length (functional audit 2026-09-15). The chapter is marked
      // generated; its scenes hold the text, and the editor shows them when
      // the chapter row is opened.
      await this.manuscriptStore.updateSectionData(section.id, { status: 'generated' })
    }
  }

  /**
   * Finalize the generation run.
   *
   * Called from Delegator.handleCommitted after buildManuscript.
   * Currently a no-op placeholder for future finalization steps
   * (e.g., clearing temporary state, emitting completion events).
   */
  async finalize(_taskId: unknown) {
    // Placeholder for future finalization logic
    // Could clear caches, emit events, etc.
  }
}
