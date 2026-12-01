import { aiGenerate } from '../useAiService'
import { FEATURES } from '../../config/ai'

export {
  retryWithBackoff,
  sanitizeJsonResponse,
  sanitizeJson,
  FIELD_LENGTH_CONSTRAINTS
} from '../../services/ai/aiHelpers'

export function normalizeField(parsed: any, field: any) {
  return parsed[field] || parsed[field.charAt(0).toUpperCase() + field.slice(1)] || ''
}

/**
 * Merge the author's topic guidance into the premise the planner/writer see.
 *
 * `synopsis` is the project's standing premise, `sparkContext` the optional
 * brainstorming excerpt, and `focus` the per-run "what should this scene /
 * chapter be about" field from the Story Tools form. Empty parts are skipped
 * so a blank field leaves the prompt byte-identical to before.
 */
export function buildEnhancedSynopsis(
  synopsis: string,
  sparkContext?: string | null,
  focus?: string | null
): string {
  let out = String(synopsis ?? '')
  const context = String(sparkContext ?? '').trim()
  if (context) out += `\n\nAdditional context from brainstorming:\n${context}`
  const topic = String(focus ?? '').trim()
  if (topic) out += `\n\nWhat this scene / chapter should be about:\n${topic}`
  return out
}

export function wrapApiError(error: any) {
  if (!error)
    return new Error('Generation failed. Ensure Ollama is running and your model is loaded.')
  const isApiError = error.message?.includes('Ollama error') || error.message?.includes('Model')
  throw new Error(
    isApiError
      ? error.message
      : 'Generation failed. Ensure Ollama is running and your model is loaded.'
  )
}

/**
 * Strip the wrappers models put around a one-line summary.
 *
 * Peels in a loop rather than one pass because the two wrappers nest in either
 * order — `Summary: "X"` and `"Summary: X"` both occur. The original stripped
 * the prefix first and the quotes second, so the latter left `Summary: X`
 * stranded in the chapter log.
 */
function cleanSummary(text: any) {
  let out = String(text).trim()
  for (let i = 0; i < 3; i++) {
    const before = out
    out = out
      .replace(/^summary:\s*/i, '')
      .replace(/^["']|["']$/g, '')
      .trim()
    if (out === before) break
  }
  return out
}

/** Last resort: the opening of the prose, cut at a word boundary. */
function sliceSummary(fullProse: any) {
  return String(fullProse || '')
    .slice(0, 150)
    .replace(/\s+\S*$/, '')
    .concat('...')
}

/**
 * One-sentence summary of a scene, for the chapter log.
 *
 * Prefers the summary the writer already produced. This used to be an
 * unconditional `aiGenerate` — a whole extra round-trip, with a 3,000-char
 * prompt, asking the model to summarize prose it had just written itself. At one
 * per scene that was ~30 calls on a 30-scene volume: 13-23% of the entire call
 * budget of a run, spent on a task the writer was already mid-way through.
 *
 * The writer emits structured JSON regardless (prose, usedEntities, newEntities,
 * networkEvents, keyFacts), so a `summary` field costs ~20 output tokens on a
 * request already in flight. The LLM path stays as the fallback for callers with
 * no structured output and for models that ignore the field.
 *
 * @param {string} fullProse
 * @param {object} [structured] The writer's parsed JSON, when the caller has it.
 * @returns {Promise<string>}
 */
/**
 * What the summarizer is allowed to read, when it has to read at all.
 *
 * This was `prose.slice(0, 3000)`, and the scene summary is not a throwaway:
 * `sceneContext` feeds it to every later scene as "previous events" and embeds
 * it for semantic retrieval, so it is the story's memory of that scene. The
 * committed salt-road scenes run 4,380-6,313 chars, so a head slice summarized
 * the first ~55% of a scene and dropped the outcome — the one thing the next
 * scene has to follow on from. Keeping the head and the tail costs the same
 * tokens and keeps the ending, which is where a scene says what changed.
 */
const SUMMARY_EXCERPT_MAX_CHARS = 3000

export function excerptForSummary(prose: string, max = SUMMARY_EXCERPT_MAX_CHARS): string {
  if (prose.length <= max) return prose
  const head = Math.floor(max * 0.6)
  const tail = max - head
  return `${prose.slice(0, head)}\n\n[... middle of the scene omitted ...]\n\n${prose.slice(-tail)}`
}

export async function computeSummary(
  fullProse: any,
  structured: any,
  ledger?: {
    projectId?: string | number | null
    runId?: string | null
    checkpointId?: string | null
    chapterId?: string | number | null
    sceneId?: string | number | null
    step?: string | null
  }
) {
  const provided = structured?.summary
  if (typeof provided === 'string' && provided.trim()) return cleanSummary(provided)

  try {
    const summaryPrompt = `You are a copyeditor. Summarize the following narrative scene in exactly one concise sentence:\n\n"${excerptForSummary(String(fullProse || ''))}"`
    const summaryResponse = await aiGenerate(
      summaryPrompt,
      'Summarize the scene in one sentence.',
      {
        feature: FEATURES.STORY_GENERATION,
        temperature: 0.3,
        maxTokens: 200,
        ...(ledger ? { ledger } : {})
      }
    )
    return cleanSummary(summaryResponse)
  } catch (err) {
    console.warn('[useVolumeStoryGenerator] Fallback slice summary used:', err)
    return sliceSummary(fullProse)
  }
}

export async function parallelWithLimit(tasks: any, limit = 3) {
  const results = []
  const executing: Promise<void>[] = []
  for (const task of tasks) {
    const p = Promise.resolve().then(() => task())
    results.push(p)
    const e = p.then(
      () => {
        const idx = executing.indexOf(e)
        if (idx !== -1) executing.splice(idx, 1)
      },
      () => {
        const idx = executing.indexOf(e)
        if (idx !== -1) executing.splice(idx, 1)
      }
    )
    executing.push(e)
    if (executing.length >= limit) await Promise.race(executing)
  }
  return Promise.all(results)
}
