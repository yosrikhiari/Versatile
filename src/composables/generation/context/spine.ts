import { aiGenerateJson, resolveFeatureConfig } from '../../useAiService'
import { FEATURES, PROVIDERS } from '../../../config/ai'
import { estimateTokens, trimToTokens } from '../../../services/ai/contextBudget'
import { parallelWithLimit } from '../utils'

function isOllamaProvider() {
  try {
    const config = resolveFeatureConfig(FEATURES.STORY_GENERATION)
    return config.provider === PROVIDERS.OLLAMA
  } catch {
    return false
  }
}

const PARALLEL_CHAPTER_LIMIT = () => (isOllamaProvider() ? 1 : 3)

function formatFullSpineEntry(s: any) {
  const facts =
    Array.isArray(s.keyFacts) && s.keyFacts.length
      ? `\n- Established facts: ${s.keyFacts.join('; ')}`
      : ''
  return `Chapter ${s.chapterNumber} (${s.chapterTitle}):\n- Emotion at end: ${s.emotionalStateAtEnd}\n- Reader knows: ${s.readerKnowledgeAtEnd}\n- Transition: ${s.transitionToNext}${facts}`
}

const SPINE_ENTRY_SCHEMA = {
  type: 'object',
  properties: {
    emotionalStateAtEnd: { type: 'string' },
    readerKnowledgeAtEnd: { type: 'string' },
    transitionToNext: { type: 'string' },
    keyFacts: { type: 'array', items: { type: 'string' } },
    wordCount: { type: 'number' }
  },
  required: ['emotionalStateAtEnd']
}

const SPINE_TRUNCATION_MARKER = '\n[spine truncated]'

function compressSpine(spine: any, tokenCap = 800) {
  if (spine.length <= 3) return spine.map(formatFullSpineEntry).join('\n')
  const full = spine.slice(-3)
  const compressed = spine
    .slice(0, -3)
    .map((s: any) => `Chapter ${s.chapterNumber} (${s.chapterTitle}): ${s.emotionalStateAtEnd}`)
  const combined = [...compressed, ...full.map(formatFullSpineEntry)]
  const text = combined.join('\n')

  if (estimateTokens(text) <= tokenCap) return text
  // The marker is part of what gets sent, so it comes out of the cap. The old
  // `tokenCap * 4` slice inlined the 4:1 guess and then appended the marker on
  // top, landing over budget by however much the guess was wrong plus the marker.
  const room = Math.max(1, tokenCap - estimateTokens(SPINE_TRUNCATION_MARKER))
  return trimToTokens(text, room) + SPINE_TRUNCATION_MARKER
}

const SPINE_TIMEOUT_MS = 120000
// Silence budget between streamed tokens of one spine entry.

/**
 * The outline's progression contract for one chapter — its events (one per
 * scene), what it reveals and how things stand after it. Empty when the
 * skeleton did not supply them, so older plans render as before.
 */
function progressionBlock(chapter: any) {
  const lines: string[] = []
  if (Array.isArray(chapter.events) && chapter.events.length) {
    lines.push('EVENTS IN THIS CHAPTER (in order):')
    chapter.events.forEach((e: string, k: number) => lines.push(`${k + 1}. ${e}`))
  }
  if (chapter.revealed) lines.push(`REVEALED BY THE END: ${chapter.revealed}`)
  if (chapter.stateAfter) lines.push(`SITUATION AFTER THIS CHAPTER: ${chapter.stateAfter}`)
  return lines.length ? lines.join('\n') + '\n' : ''
}

function fallbackSpineEntry(chapter: any) {
  return {
    chapterNumber: chapter.chapterNumber,
    chapterTitle: chapter.title,
    emotionalStateAtEnd: chapter.emotionalTarget || 'the chapter reaches its turning point',
    readerKnowledgeAtEnd: chapter.revealed || chapter.goal || `the events of "${chapter.title}"`,
    transitionToNext: chapter.hookEnding || 'the story carries forward into the next chapter',
    // The outline's events are durable facts even when the model call failed.
    keyFacts: Array.isArray(chapter.events) ? chapter.events.slice(0, 5) : [],
    wordCount: chapter.estimatedWords || 100
  }
}

// `signal` is the `spine` stage's abort signal. One call per chapter means a
// cancelled stage that cannot forward it does not stop — it keeps working
// through the remaining chapters on the provider slot the next stage is queued
// for, which is what makes an abandoned stage expensive rather than merely wrong.
async function generateSpine(
  chapters: any,
  storyArc: any,
  onEntryDone: any,
  signal?: AbortSignal,
  ledger?: {
    projectId?: string | number | null
    runId?: string | null
    checkpointId?: string | null
    chapterId?: string | number | null
    sceneId?: string | number | null
    step?: string | null
  }
) {
  const spine = new Array(chapters.length)
  let completed = 0

  const tasks = chapters.map((chapter: any, i: any) => async () => {
    if (signal?.aborted) {
      spine[i] = fallbackSpineEntry(chapter)
      return
    }
    const prevChapter = i > 0 ? chapters[i - 1] : null

    let prompt = `You are designing a narrative spine for a novel.
Generate a 150-word spine entry for Chapter ${chapter.chapterNumber}: "${chapter.title}"

CHAPTER GOAL: ${chapter.goal}
EMOTIONAL TARGET: ${chapter.emotionalTarget}
HOOK ENDING: ${chapter.hookEnding}
${progressionBlock(chapter)}
`
    if (prevChapter) {
      prompt += `THE PREVIOUS CHAPTER (${prevChapter.chapterNumber}: "${prevChapter.title}") WAS PLANNED TO END ON:
- Emotional target: ${prevChapter.emotionalTarget || 'unspecified'}
- Hook into this chapter: ${prevChapter.hookEnding || 'unspecified'}

This chapter must pick up from that.

`
    }

    prompt += `Provide a JSON object with EXACTLY these keys:
{
  "emotionalStateAtEnd": "string (emotional state of characters at chapter END)",
  "readerKnowledgeAtEnd": "string (what the reader knows by chapter end)",
  "transitionToNext": "string (what changes between this chapter and the next)",
  "keyFacts": ["durable fact established this chapter (who is alive/injured/where, who knows what, what has changed) — 2-5 short facts"],
  "wordCount": number
}`

    const parsed = await aiGenerateJson(
      prompt,
      `You are a structural story architect. Genre: ${storyArc?.genre || 'fiction'}. Tone: ${storyArc?.tone || 'standard'}. Return ONLY valid JSON.`,
      {
        feature: FEATURES.STORY_GENERATION,
        temperature: 0.7,
        // Match spine stage's 7-min idle timeout (STAGE_IDLE_TIMEOUT_MS.spine = 420_000).
        // Provider's first-token timeout must exceed stage timeout to avoid premature kill.
        firstTokenTimeout: 480_000,
        idleTimeout: 420_000,
        schema: SPINE_ENTRY_SCHEMA,
        schemaName: 'spine_entry',
        role: 'utility',
        signal,
        ledger: ledger
          ? {
              projectId: ledger.projectId ?? null,
              runId: ledger.runId ?? null,
              checkpointId: ledger.checkpointId ?? null,
              chapterId: ledger.chapterId ?? chapter.chapterNumber ?? null,
              sceneId: ledger.sceneId ?? null,
              step: ledger.step ?? 'spine-entry'
            }
          : undefined,
        // Heartbeat on every token chunk so the stage watchdog knows streaming is alive
        onToken: (_chunk, _full) => {
          try {
            if (onEntryDone) onEntryDone(completed + 1, chapters.length)
          } catch {
            // Best-effort heartbeat; a throwing consumer must not break streaming.
          }
        }
      }
    ).catch(() => null)

    spine[i] =
      parsed && parsed.emotionalStateAtEnd
        ? {
            chapterNumber: chapter.chapterNumber,
            chapterTitle: chapter.title,
            emotionalStateAtEnd: parsed.emotionalStateAtEnd,
            readerKnowledgeAtEnd: parsed.readerKnowledgeAtEnd,
            transitionToNext: parsed.transitionToNext,
            keyFacts: Array.isArray(parsed.keyFacts) ? parsed.keyFacts : [],
            wordCount: parsed.wordCount || 100
          }
        : fallbackSpineEntry(chapter)

    completed++
    try {
      onEntryDone?.(completed, chapters.length)
    } catch {}
  })

  await parallelWithLimit(tasks, PARALLEL_CHAPTER_LIMIT())
  return spine
}

interface SpineEntryLike {
  chapterNumber: number | string
  chapterTitle?: string
}

interface WrittenForSpine {
  chapterId?: number | string | null
  sceneNumber?: number | null
  summary?: string | null
  keyFacts?: string[] | null
}

/**
 * The spine as the writer of `chapterNumber` should see it (§35): chapters
 * BEFORE it as they were written -- the closing written scene's summary and
 * the facts lifted from its prose -- and the rest as planned.
 *
 * The spine is generated from the outline before any prose exists, and was
 * compressed once, so chapter 5 was written against what chapters 1-4 were
 * planned to do. The fact ledger already switched to written facts
 * (`buildStoryStateContext`); this does the same for the chapter arc. A
 * chapter with no written summary yet stays planned. Later chapters stay
 * planned on purpose: they are the road ahead, and the anchor-first writer
 * may already have drafted their anchors -- those must not leak backwards.
 */
function spineContextFromProse(
  spine: Array<SpineEntryLike | null | undefined>,
  writtenScenes: Array<WrittenForSpine | null | undefined> | null | undefined,
  chapterNumber: number | null | undefined,
  tokenCap = 800
): string {
  if (!Array.isArray(spine) || spine.length === 0) return ''
  if (chapterNumber == null) return compressSpine(spine, tokenCap)
  const byChapter = new Map<string, WrittenForSpine[]>()
  for (const s of Array.isArray(writtenScenes) ? writtenScenes : []) {
    if (!s || s.chapterId == null) continue
    const key = String(s.chapterId)
    if (!byChapter.has(key)) byChapter.set(key, [])
    byChapter.get(key)!.push(s)
  }
  const written: string[] = []
  const planned: SpineEntryLike[] = []
  for (const entry of spine) {
    if (!entry) continue
    const scenes = byChapter.get(String(entry.chapterNumber)) || []
    const last = [...scenes]
      .filter((s) => typeof s.summary === 'string' && s.summary.trim())
      .sort((a, b) => Number(a.sceneNumber ?? 0) - Number(b.sceneNumber ?? 0))
      .at(-1)
    if (Number(entry.chapterNumber) < Number(chapterNumber) && last) {
      const facts = scenes
        .flatMap((s) => (Array.isArray(s.keyFacts) ? s.keyFacts : []))
        .filter((f) => typeof f === 'string' && f.trim())
        .slice(0, 5)
      written.push(
        `Chapter ${entry.chapterNumber} (${entry.chapterTitle}), as written: ${String(last.summary).trim()}` +
          (facts.length ? `\n- Established: ${facts.join('; ')}` : '')
      )
    } else {
      planned.push(entry)
    }
  }
  if (!written.length) return compressSpine(spine, tokenCap)
  const plannedText = planned.length
    ? `\nPLANNED FROM HERE:\n${compressSpine(planned, tokenCap)}`
    : ''
  const text = `WRITTEN SO FAR:\n${written.join('\n')}${plannedText}`
  if (estimateTokens(text) <= tokenCap) return text
  const room = Math.max(1, tokenCap - estimateTokens(SPINE_TRUNCATION_MARKER))
  // Keep the most recent written chapters and the plan: drop the oldest first.
  const keep = [...written]
  while (
    keep.length > 1 &&
    estimateTokens(`WRITTEN SO FAR:\n${keep.join('\n')}${plannedText}`) > room
  )
    keep.shift()
  return (
    trimToTokens(`WRITTEN SO FAR:\n${keep.join('\n')}${plannedText}`, room) +
    SPINE_TRUNCATION_MARKER
  )
}

export {
  spineContextFromProse,
  isOllamaProvider,
  PARALLEL_CHAPTER_LIMIT,
  formatFullSpineEntry,
  SPINE_ENTRY_SCHEMA,
  compressSpine,
  SPINE_TIMEOUT_MS,
  fallbackSpineEntry,
  generateSpine
}
