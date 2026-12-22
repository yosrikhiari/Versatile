import { useStoryDocuments } from '../../useStoryDocuments'
import { computeSummary } from '../utils'
import { proseToHtml, countProseWords } from '../writing/liveDraft'
import {
  buildRetrievalContext,
  buildExistingEntitiesBlob,
  buildFactLedger,
  planConsistencyFixes,
  CONSISTENCY_FIX_ROUNDS,
  CONSISTENCY_FIX_MAX_SCENES
} from '../context/sceneContext'
import { buildRagOptions } from '../../../services/researchScope'

/** Case-insensitive name match, tolerant of stray whitespace. */
function sameName(a: unknown, b: unknown): boolean {
  return (
    String(a || '')
      .trim()
      .toLowerCase() ===
    String(b || '')
      .trim()
      .toLowerCase()
  )
}

/**
 * The characters and locations that appear in `scenes`.
 *
 * The audit costs one model call per entity. An entity that does not appear in
 * any scene written since the last audit cannot have acquired a new
 * contradiction, so auditing it again buys nothing. This is the filter that
 * turns "every entity, every chapter" into "entities this chapter touched".
 */
export function scopeEntitiesToScenes(
  characters: any[],
  locations: any[],
  scenes: any[]
): { characters: any[]; locations: any[] } {
  const castNames = new Set<string>()
  const placeNames = new Set<string>()
  for (const scene of scenes || []) {
    if (!scene) continue
    for (const name of scene.characters || scene.charactersPresent || []) {
      castNames.add(String(name).trim().toLowerCase())
    }
    if (scene.location) placeNames.add(String(scene.location).trim().toLowerCase())
  }
  return {
    characters: (characters || []).filter((c) =>
      castNames.has(
        String(c?.name || '')
          .trim()
          .toLowerCase()
      )
    ),
    locations: (locations || []).filter((l) =>
      placeNames.has(
        String(l?.name || '')
          .trim()
          .toLowerCase()
      )
    )
  }
}

/**
 * The entities a report flagged, plus any that appear in `alsoScenes` — after
 * a fix round, the rewritten scenes may have introduced a new problem for an
 * entity that was clean before. Everything else was clean and stays so.
 */
export function entitiesToRecheck(
  report: any,
  characters: any[],
  locations: any[],
  alsoScenes: any[] = []
): { characters: any[]; locations: any[] } {
  const flaggedChars = new Set(
    (report?.characterIssues || []).map((i: any) =>
      String(i.character || '')
        .trim()
        .toLowerCase()
    )
  )
  const flaggedLocs = new Set(
    (report?.locationIssues || []).map((i: any) =>
      String(i.location || '')
        .trim()
        .toLowerCase()
    )
  )
  const touched = scopeEntitiesToScenes(characters, locations, alsoScenes)
  const chars = (characters || []).filter(
    (c) =>
      flaggedChars.has(
        String(c?.name || '')
          .trim()
          .toLowerCase()
      ) || touched.characters.some((t) => sameName(t.name, c.name))
  )
  const locs = (locations || []).filter(
    (l) =>
      flaggedLocs.has(
        String(l?.name || '')
          .trim()
          .toLowerCase()
      ) || touched.locations.some((t) => sameName(t.name, l.name))
  )
  return { characters: chars, locations: locs }
}

/** Scenes with no cast or location metadata cannot be scoped — audit everything. */
export function scenesCarryCast(scenes: any[]): boolean {
  return (scenes || []).some(
    (s) => s && ((s.characters || s.charactersPresent || []).length > 0 || s.location)
  )
}

export class ConsistencyService {
  /** How many written scenes the incremental audit has already covered. */
  auditedUpTo = 0
  writeParams: any
  scenePlan: any
  chapterPlan: any
  spineArray: any
  autoMode: any
  /**
   * Opt-in (UX-AUDIT #51): the fix rounds rewrite scenes the writer has seen
   * land and cost more than the writing on a local model, so the audit only
   * reports unless the writer asked for fixes. Off when not supplied.
   */
  fixesEnabled: { value: boolean }
  writtenScenes: any
  consistencyReport: any
  phase: any
  progress: any
  storyBibleStore: any
  critic: any
  writer: any
  manuscriptStore: any
  updateGenRunStage: any
  actLog: any
  /** Set by `skipFixes()`: the round in flight finishes its current rewrite, then the prose stands. */
  skipRequested = false

  constructor({
    writeParams,
    scenePlan,
    chapterPlan,
    spineArray,
    autoMode,
    fixesEnabled,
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
  }: {
    writeParams: any
    scenePlan: any
    chapterPlan: any
    spineArray: any
    autoMode: any
    fixesEnabled?: { value: boolean }
    writtenScenes: any
    consistencyReport: any
    phase: any
    progress: any
    storyBibleStore: any
    critic: any
    writer: any
    manuscriptStore: any
    updateGenRunStage: any
    actLog: any
  }) {
    this.writeParams = writeParams
    this.scenePlan = scenePlan
    this.chapterPlan = chapterPlan
    this.spineArray = spineArray
    this.autoMode = autoMode
    this.fixesEnabled = fixesEnabled ?? { value: false }
    this.writtenScenes = writtenScenes
    this.consistencyReport = consistencyReport
    this.phase = phase
    this.progress = progress
    this.storyBibleStore = storyBibleStore
    this.critic = critic
    this.writer = writer
    this.manuscriptStore = manuscriptStore
    this.updateGenRunStage = updateGenRunStage
    this.actLog = actLog
  }

  /**
   * The fix rounds rewrite whole scenes with the model, which on a local model
   * can cost more than the writing did. The writer can decide the prose stands
   * as written; whatever rewrite is in flight completes, the rest are skipped.
   */
  skipFixes() {
    this.skipRequested = true
  }

  /** Run/checkpoint identity for ledger rows emitted from the consistency pass. */
  aiLedger(
    projectId: string | number | null | undefined,
    step: string,
    extra: { chapterId?: string | number | null; sceneId?: string | number | null } = {}
  ) {
    const wp = this.writeParams.value || {}
    return {
      projectId: projectId ?? wp.projectId ?? null,
      runId: wp.runId ?? null,
      checkpointId: wp.checkpointId ?? wp.threadId ?? null,
      chapterId: extra.chapterId ?? null,
      sceneId: extra.sceneId ?? null,
      step
    }
  }

  async rewriteSceneForConsistency(
    projectId: any,
    sceneIndex: any,
    instruction: any,
    storyBibleDocs: any
  ) {
    const scene = this.scenePlan.value[sceneIndex]
    if (!scene || !this.writeParams.value) return
    const { storyArc, storyContract } = this.writeParams.value
    const priorScenes = this.writtenScenes.value.filter((_: any, i: any) => i !== sceneIndex)
    // Same research the run was written from — a continuity fix that loses the
    // source material can "fix" a fact back into being wrong.
    const embeddingContext = await buildRetrievalContext(
      scene,
      priorScenes,
      5,
      buildRagOptions(projectId, this.writeParams.value?.research)
    )
    const chapterLog = priorScenes
      .map((ws: any, idx: any) => `Scene ${idx + 1} ("${ws.title}"): ${ws.summary || '(written)'}`)
      .slice(-20)
      .join('\n')
    const existingEntitiesJson = buildExistingEntitiesBlob(
      this.storyBibleStore.characters,
      this.storyBibleStore.locations,
      this.storyBibleStore.plotThreads
    )
    scene.totalScenes = this.scenePlan.value.length

    const fixContract = `${storyContract}\n\nCONTINUITY FIX (mandatory): rewrite this scene to resolve the following contradictions while keeping the scene's events, outcome and length the same:\n${instruction}`

    const previous = this.writtenScenes.value[sceneIndex] || {}
    const sceneIdentity = {
      chapterId: (scene.chapterId ?? previous.chapterId ?? null) as string | number | null,
      sceneId: (scene.id ?? scene.subsectionId ?? previous.subsectionId ?? null) as
        string | number | null
    }
    const result = await this.writer.writeSceneStructured({
      sceneBrief: scene,
      storyArc,
      chapterLog,
      storyBible: storyBibleDocs,
      embeddingContext,
      storyContract: fixContract,
      existingEntitiesJson,
      ledger: this.aiLedger(projectId, 'consistency-rewrite', sceneIdentity)
    })
    const fullProse = result.prose
    const rewrittenFacts = (result.structured as { keyFacts?: unknown } | undefined)?.keyFacts
    this.writtenScenes.value[sceneIndex] = {
      // Kept through the rewrite (§35): without `chapterId` and `keyFacts` the
      // fact ledger, the writer's established facts and the spine silently
      // lost every scene a continuity fix had touched.
      ...(previous.chapterId != null ? { chapterId: previous.chapterId } : {}),
      keyFacts: Array.isArray(rewrittenFacts)
        ? rewrittenFacts
        : Array.isArray(previous.keyFacts)
          ? previous.keyFacts
          : [],
      title: scene.title || `Scene ${scene.sceneNumber}`,
      prose: fullProse,
      // Reuses the summary the writer already returned; only costs a separate
      // LLM call when the model omitted it.
      summary: await computeSummary(
        fullProse,
        result.structured,
        this.aiLedger(projectId, 'scene-summary', sceneIdentity)
      ),
      characters: scene.characters || scene.charactersPresent || [],
      location: scene.location || '',
      sceneNumber: scene.sceneNumber,
      subsectionId: scene.subsectionId
    }
    if (scene.subsectionId) {
      await this.manuscriptStore.updateSubsectionData(
        scene.subsectionId,
        {
          content: proseToHtml(fullProse),
          wordCount: countProseWords(fullProse),
          contentStatus: 'generated'
        },
        projectId
      )
    }
  }

  async maybeRunIncrementalConsistency(writtenUpToIndex: any) {
    const chapters = this.chapterPlan.value
    if (!Array.isArray(chapters) || chapters.length < 1) return
    let boundary = 0
    let atChapterEnd = false
    for (const ch of chapters) {
      boundary += (ch.scenes && ch.scenes.length) || 0
      if (boundary === writtenUpToIndex) {
        atChapterEnd = true
        break
      }
    }
    if (!atChapterEnd || writtenUpToIndex >= this.scenePlan.value.length) return

    const written = this.writtenScenes.value.filter(Boolean)
    if (written.length < 2) return

    // Only entities this chapter's scenes touched. The excerpts still come
    // from every written scene, so an old fact can still be contradicted —
    // but an entity absent from the new scenes is not re-audited.
    const newScenes = this.writtenScenes.value
      .slice(this.auditedUpTo, writtenUpToIndex)
      .filter(Boolean)
    this.auditedUpTo = writtenUpToIndex
    const { characters, locations } = scenesCarryCast(newScenes)
      ? scopeEntitiesToScenes(
          this.storyBibleStore.characters,
          this.storyBibleStore.locations,
          newScenes
        )
      : { characters: this.storyBibleStore.characters, locations: this.storyBibleStore.locations }
    if (characters.length <= 1 && locations.length <= 1) return

    try {
      const report = await this.critic.checkContradictions({
        characters,
        locations,
        sceneProse: written,
        synopsis: '',
        ledger: buildFactLedger(this.spineArray.value, this.writtenScenes.value),
        aiLedger: this.aiLedger(this.writeParams.value?.projectId ?? null, 'consistency-audit')
      })
      const issueCount =
        (report.characterIssues?.length || 0) + (report.locationIssues?.length || 0)
      if (issueCount > 0) {
        this.consistencyReport.value = report
      }
    } catch (err) {
      console.warn('[ConsistencyService] incremental consistency check failed:', err)
    }
  }

  /**
   * Terminal continuity audit + (in auto mode) bounded fix rounds.
   *
   * Does NOT set `phase` itself. It used to assign `phase.value = 'consistency-check'`
   * directly, which moved the delegator into a phase the caller's next event had
   * no route out of — every clean run ended by throwing a routing error that
   * surfaced as "Conjuration Failed". The delegator owns phase transitions; this
   * reports what it found and lets the caller route on it.
   *
   * @returns {{ issueCount: number, checked: boolean }}
   */
  async runTerminalConsistencyAudit(projectId: any, currentTaskId: any) {
    const consistencyPhase = this.actLog.addPhase(currentTaskId, 'Consistency Check')
    await this.updateGenRunStage(projectId, 'consistency', { status: 'running' })
    this.skipRequested = false
    this.progress.statusText = 'Reading the scenes against the story bible…'
    const characters = this.storyBibleStore.characters
    const locations = this.storyBibleStore.locations
    // A scene that failed generation leaves a null hole in the positional array;
    // the critic must never be handed one.
    const written = this.writtenScenes.value.filter(Boolean)
    const canCheck = (characters.length > 1 || locations.length > 1) && written.length > 0

    if (canCheck) {
      const report = await this.critic.checkContradictions({
        characters,
        locations,
        sceneProse: written,
        synopsis: '',
        ledger: buildFactLedger(this.spineArray.value, written),
        aiLedger: this.aiLedger(projectId, 'consistency-audit')
      })
      this.consistencyReport.value = report
    }

    const foundIssues =
      (this.consistencyReport.value?.characterIssues?.length || 0) +
      (this.consistencyReport.value?.locationIssues?.length || 0)
    if (this.autoMode.value && !this.fixesEnabled.value && canCheck && foundIssues > 0) {
      // Say why nothing was rewritten, so a report of issues does not read as
      // fixes that failed.
      this.actLog.appendThought?.(
        currentTaskId,
        consistencyPhase,
        `
${foundIssues} continuity issue${foundIssues === 1 ? '' : 's'} found. Fixing continuity is off, so the prose stands as written; the finished run lists them.
`
      )
    }

    if (
      this.autoMode.value &&
      this.fixesEnabled.value &&
      canCheck &&
      this.consistencyReport.value
    ) {
      const storyDocuments = useStoryDocuments()
      const storyBibleDocs =
        this.writeParams.value?.storyBibleDocs ||
        (await storyDocuments.getStoryDocumentContext(projectId))
      for (let round = 0; round < CONSISTENCY_FIX_ROUNDS; round++) {
        const fixMap = planConsistencyFixes(this.consistencyReport.value, this.writtenScenes.value)
        if (fixMap.size === 0) break
        const targets = [...fixMap.entries()]
          .sort((a, b) => b[0] - a[0])
          .slice(0, CONSISTENCY_FIX_MAX_SCENES)
        if (this.skipRequested) break
        let k = 0
        for (const [sceneIndex, reasons] of targets) {
          if (this.skipRequested) break
          k += 1
          // One line per rewrite: the round used to sit on "Resolving 3
          // issue(s) (pass 1)" for minutes with nothing moving.
          this.progress.statusText = `Rewriting scene ${sceneIndex + 1} for continuity — ${k} of ${targets.length}, pass ${round + 1} of ${CONSISTENCY_FIX_ROUNDS}`
          try {
            await this.rewriteSceneForConsistency(
              projectId,
              sceneIndex,
              [...reasons].map((r) => `- ${r}`).join('\n'),
              storyBibleDocs
            )
          } catch (err) {
            console.warn('[ConsistencyService] Consistency fix failed for scene', sceneIndex, err)
          }
        }
        if (this.skipRequested) break
        this.progress.statusText = `Rechecking the rewritten scenes — pass ${round + 1} of ${CONSISTENCY_FIX_ROUNDS}`
        const rechecked = this.writtenScenes.value.filter(Boolean)
        // Re-audit what was flagged and what the rewrites touched — not the
        // whole cast again. Entities that were clean and untouched stay clean.
        const rewritten = targets.map(([sceneIndex]) => this.writtenScenes.value[sceneIndex])
        const scope = entitiesToRecheck(
          this.consistencyReport.value,
          characters,
          locations,
          rewritten
        )
        const recheck = await this.critic.checkContradictions({
          characters: scope.characters,
          locations: scope.locations,
          sceneProse: rechecked,
          synopsis: '',
          ledger: buildFactLedger(this.spineArray.value, rechecked),
          aiLedger: this.aiLedger(projectId, `consistency-recheck-${round + 1}`)
        })
        this.consistencyReport.value = recheck
        if ((recheck.characterIssues?.length || 0) + (recheck.locationIssues?.length || 0) === 0)
          break
      }
    }

    this.actLog.updatePhase(currentTaskId, consistencyPhase, { status: 'done' })
    await this.updateGenRunStage(projectId, 'consistency', { status: 'done' })

    const report = this.consistencyReport.value
    const issueCount =
      (report?.characterIssues?.length || 0) + (report?.locationIssues?.length || 0)
    return { issueCount, checked: canCheck }
  }
}
