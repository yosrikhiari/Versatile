import {
  getOllamaEndpoint,
  getOllamaNumCtx,
  getOllamaRepeatPenalty,
  getOllamaRepeatLastN,
  getOllamaTopP,
  getOllamaMinP
} from '../../config/ollama'
import { PROVIDERS } from '../../config/ai'
import { resolveRolePlacement } from '../../config/roles'
import { resolveTimeLimit } from '../../config/timeLimits'
import { TokenLimitError } from '../ai/tokenLimitError'
import { recordThroughput } from '../generationEstimate'
import { isAgentOpsTracing } from '../../config/agentops'
import { reportTrace } from '../traceContext'
import { buildAgentOpsRequest, describeAgentOpsError, parseAgentOpsLine } from './agentopsTransport'

interface OllamaOptions {
  apiKey?: string
  timeout?: number
  signal?: AbortSignal
  maxTokens?: number
  temperature?: number
  stop?: string[]
  numCtx?: number
  /** Role placement: 0 keeps the model entirely on the CPU (config/roles.ts). */
  numGpu?: number
  /** Ollama keep_alive duration string, e.g. '30m'. */
  keepAlive?: string
  /**
   * The agent role making this call (config/roles.ts). Only used when tracing
   * through AgentOps: it is sent as `X-Agent-Role` and lands on the trace.
   */
  agentRole?: string | null
  repeatPenalty?: number
  repeatLastN?: number
  topP?: number
  minP?: number
  /** Max ms between two streamed tokens before the call is considered stalled. */
  idleTimeout?: number
  /** Max ms to wait for the FIRST token (covers prompt evaluation). */
  firstTokenTimeout?: number
  /** @deprecated alias for `idleTimeout`, kept so existing callers keep working. */
  chunkTimeout?: number
  /**
   * Progress hook for calls that return one blob (`generateStructured`). The
   * tokens are still streamed — this exposes them so a caller can prove the call
   * is alive without waiting for the parsed result.
   */
  onToken?: (chunk: string, full: string) => void
  format?: Record<string, unknown> | string
  /**
   * Let a reasoning-capable model emit chain-of-thought. Off by default — see
   * THINKING_DISABLED_BY_DEFAULT.
   */
  think?: boolean
}

/**
 * Reasoning models put their chain-of-thought in a separate `thinking` field,
 * NOT in `response`, and it is billed against the same `num_predict` budget.
 *
 * This app discards that field entirely, so every thinking token was paid for
 * and thrown away. Worse, it displaces real output: measured on qwen3:8b — the
 * default model here — "Reply with exactly: ready" under a 40-token budget spent
 * all 40 on reasoning and returned an EMPTY response. The same call with
 * thinking off answers correctly in 2 tokens.
 *
 * For prose the effect is quieter but more expensive: a scene budgeted at 4,500
 * tokens silently spends part of it reasoning, so the scene lands short of the
 * word count it was explicitly told to hit. At ~6 tok/s that is minutes per
 * scene bought and discarded.
 *
 * Non-reasoning models ignore the flag, so it is safe to send unconditionally.
 */
const THINKING_DISABLED_BY_DEFAULT = false

/**
 * Timeout policy for a local model.
 *
 * A wall-clock budget cannot distinguish "the server is wedged" from "a 4 GB GPU
 * is honestly producing 6 tokens a second", and on this class of hardware the
 * second case is normal: 4,500 tokens at 5.85 tok/s is 13 minutes of healthy
 * work. Bounding total time therefore killed generations that were succeeding —
 * which is exactly how a 10-chapter run died at chapter 2.
 *
 * So we bound *lack of progress* instead. While tokens keep arriving the call
 * lives; when they stop for IDLE_TIMEOUT_MS it dies immediately, which is both
 * more forgiving of slow hardware and faster to detect a real hang than any
 * total-time budget was.
 *
 * ABSOLUTE_CEILING_MS remains only as a backstop against a server that streams
 * forever (a looping generation still emits tokens, so the idle timer never
 * fires). It is deliberately far above any legitimate single call.
 */
const IDLE_TIMEOUT_MS = 90_000
/**
 * Prompt evaluation happens before the first token and scales with prompt size;
 * on a partially-offloaded model a 10k-token prompt can take minutes with no
 * output at all. This is the one phase where silence is expected.
 *
 * Increased to 8 minutes (480s) to exceed the bible stage's 7-minute idle timeout
 * (STAGE_IDLE_TIMEOUT_MS.bible = 420_000). The provider's first-token timeout must
 * be longer than the stage watchdog's timeout, otherwise the provider kills the
 * call before the stage can observe progress via heartbeat.
 */
const FIRST_TOKEN_TIMEOUT_MS = 480_000
/**
 * Fifteen minutes, not an hour.
 *
 * The ceiling only ever fires on a call that is streaming steadily but far too
 * slowly — a healthy call finishes long before it, and a wedged one is caught by
 * the idle timer in 90s. Its single job is to cut losses, and at an hour it did
 * that job badly: a contended run spent 3600s per scene producing prose that was
 * then thrown away, so an author waited an hour per scene to be told it failed.
 * No legitimate single scene on working hardware approaches this.
 */
const ABSOLUTE_CEILING_MS = 900_000

/**
 * The one guard that stays on when time limits are switched off (§36).
 *
 * With limits off every timer above resolves to 0, so a request Ollama
 * accepts and never answers waits forever. That happened twice in live runs
 * (2026-09-26/27): two clients alternated `num_ctx` on one model, Ollama
 * reloaded the runner on every switch, and a request was left with no answer --
 * GPU idle, no further `[GIN]` line, the run frozen for good. Ten minutes of
 * complete silence is well past any legitimate one (the first-token budget,
 * sized to outlast the slowest stage, is eight), so a request silent that long
 * before its first token is treated as lost and sent again once; silent that
 * long mid-stream it is a stall, reported with its partial output. Healthy
 * slow calls stream, and a streaming call never reaches either.
 */
const LOST_REQUEST_MS = 600_000

/** A request that produced nothing at all for LOST_REQUEST_MS with limits off. */
export class OllamaLostRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OllamaLostRequestError'
  }
}

export class OllamaStalledError extends Error {
  /** Tokens received before the stall — non-empty output may still be salvageable. */
  partial: string
  idleMs: number

  constructor(message: string, partial: string, idleMs: number) {
    super(message)
    this.name = 'OllamaStalledError'
    this.partial = partial
    this.idleMs = idleMs
  }
}

function decorateOllamaError(message: string, original: unknown) {
  const lower = message.toLowerCase()
  if (lower.includes('cuda') || lower.includes('shared object') || lower.includes('llama runner')) {
    const detail =
      typeof original === 'string'
        ? original
        : original instanceof Error
          ? original.message
          : String(original ?? '')
    const reason = detail || message
    return new Error(
      `Ollama GPU error: ${reason}\n\n` +
        `The local model could not run on your GPU. Try restarting Ollama, ` +
        `set the Writer role to CPU in Settings > AI Providers, or start Ollama with ` +
        `OLLAMA_INTEL_GPU=1 to force CPU mode.`
    )
  }
  return original instanceof Error ? original : new Error(message)
}

const modelCache = new Set<string>()
let modelCacheLoaded = false

async function ensureModelAvailable(model: string) {
  if (!model) return
  if (modelCache.has(model)) return

  if (!modelCacheLoaded) {
    try {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 10000)
      const response = await fetch(`${getOllamaEndpoint()}/api/tags`, { signal: controller.signal })
      clearTimeout(timeout)
      if (response.ok) {
        const data = await response.json()
        for (const m of data.models || []) {
          modelCache.add(m.name)
        }
        modelCacheLoaded = true
      }
    } catch {
      // Best-effort model-cache warm-up; leave cache empty on failure.
    }
  }

  if (modelCacheLoaded && !modelCache.has(model)) {
    throw new Error(
      `Model "${model}" not found in Ollama. Pull it first with: ollama pull ${model}`
    )
  }
}

export function __resetModelCache() {
  modelCache.clear()
  modelCacheLoaded = false
}

function buildOllamaOptions(options: OllamaOptions = {}) {
  const opts: Record<string, unknown> = {}
  if (options.maxTokens) opts.num_predict = options.maxTokens
  if (options.temperature != null) opts.temperature = options.temperature
  if (Array.isArray(options.stop) && options.stop.length) opts.stop = options.stop
  const numCtx = options.numCtx ?? getOllamaNumCtx()
  if (numCtx > 0) opts.num_ctx = numCtx
  if (typeof options.numGpu === 'number') opts.num_gpu = options.numGpu

  // Always sent. An unset Ollama sampling option is not "no opinion" — it is the
  // server's default silently applying, and the defaults here (repeat_last_n=64)
  // are tuned for chat turns, not for multi-thousand-token prose. See the note in
  // config/ollama.ts.
  const repeatPenalty = options.repeatPenalty ?? getOllamaRepeatPenalty()
  if (repeatPenalty > 0) opts.repeat_penalty = repeatPenalty

  // -1 is llama.cpp's "whole context", but Ollama's request validation rejects
  // it ("must be between 0 and 2147483647") — and the skeleton call, the one
  // planning call that sees the whole arc, was sending exactly that and dying
  // with a 400 on every run. Ask for the same thing in terms the API accepts.
  const repeatLastN = options.repeatLastN ?? getOllamaRepeatLastN()
  if (repeatLastN === -1) opts.repeat_last_n = numCtx > 0 ? numCtx : 8192
  else if (repeatLastN > 0) opts.repeat_last_n = repeatLastN

  const topP = options.topP ?? getOllamaTopP()
  if (topP > 0 && topP <= 1) opts.top_p = topP

  const minP = options.minP ?? getOllamaMinP()
  if (minP > 0 && minP <= 1) opts.min_p = minP

  return Object.keys(opts).length ? { options: opts } : {}
}

function readWithTimeout(reader: ReadableStreamDefaultReader<Uint8Array>, timeoutMs: number) {
  return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new DOMException(`Stream read timed out after ${timeoutMs}ms`, 'TimeoutError'))
    }, timeoutMs)
    reader.read().then(
      (result) => {
        clearTimeout(timer)
        resolve(result)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

interface StreamRunResult {
  text: string
  usage: { promptTokens: number; completionTokens: number; totalTokens: number }
}

/**
 * The single request path every Ollama call goes through.
 *
 * Streaming is used even when the caller wants one blob back, because the token
 * stream is the only evidence we have that a local model is alive. Non-streaming
 * `/api/generate` returns nothing until it is completely finished, so a slow-but-
 * healthy call and a wedged one are indistinguishable until the budget expires —
 * and then the partial work is gone too. Streaming makes progress observable,
 * lets `format` (structured output) still apply, and preserves partial text when
 * something does go wrong.
 */
async function runStream(
  prompt: string,
  systemPrompt: string,
  model: string,
  onChunk: ((text: string, full: string) => void) | null | undefined,
  options: OllamaOptions
): Promise<StreamRunResult> {
  // Every budget below is resolved through `resolveTimeLimit`, which returns 0
  // (disabled) while time limits are switched off. Doing it here rather than at
  // each call site means the explicit budgets callers pass — plan timeouts, the
  // 480s first-token allowances — are neutralised too.
  const configuredIdleMs = options.idleTimeout ?? options.chunkTimeout ?? IDLE_TIMEOUT_MS
  const ceilingMs = resolveTimeLimit(
    options.timeout && options.timeout > 0 ? options.timeout : ABSOLUTE_CEILING_MS
  )
  const idleMs = resolveTimeLimit(configuredIdleMs)
  const firstTokenMs = resolveTimeLimit(
    options.firstTokenTimeout ?? Math.max(FIRST_TOKEN_TIMEOUT_MS, configuredIdleMs)
  )

  let ceilingTimer: ReturnType<typeof setTimeout> | undefined
  const externalSignal = options.signal
  const controller = new AbortController()
  const onAbort = () => controller.abort(externalSignal!.reason)

  let fullResponse = ''

  /**
   * The first-token deadline has to cover the `fetch` itself, not just the reads
   * after it.
   *
   * Ollama does not flush response headers until it writes the first token, so
   * model load and prompt evaluation — the slowest, silent part of a cold local
   * call — happen entirely inside `await fetch`. Arming the budget only around
   * `reader.read()` therefore left that phase guarded by nothing but the 900s
   * ceiling, and every stage watchdog above this layer is shorter than that. The
   * result: a stage died at its own budget and reported "made no progress",
   * which is true but useless, while the provider — the layer that can tell
   * "still evaluating a 16k prompt" from "wedged" — never got to speak. Three
   * stages in one run each failed at exactly their own budget and never at this
   * one, which is only possible if this timer was unreachable.
   */
  let firstTokenTimer: ReturnType<typeof setTimeout> | undefined
  let firstTokenExpired = false
  // With time limits off, the lost-request guard (LOST_REQUEST_MS) stands in
  // for the first-token and idle timers; with them on it stays out of the way.
  const lostMs = firstTokenMs > 0 ? 0 : LOST_REQUEST_MS
  const stallMs = idleMs > 0 ? idleMs : LOST_REQUEST_MS
  let lostTimer: ReturnType<typeof setTimeout> | undefined
  let lostRequest = false

  try {
    await ensureModelAvailable(model)

    if (lostMs > 0) {
      lostTimer = setTimeout(() => {
        lostRequest = true
        controller.abort(new DOMException(`No response within ${lostMs}ms`, 'TimeoutError'))
      }, lostMs)
    }
    if (firstTokenMs > 0) {
      firstTokenTimer = setTimeout(() => {
        firstTokenExpired = true
        controller.abort(new DOMException(`No output within ${firstTokenMs}ms`, 'TimeoutError'))
      }, firstTokenMs)
    }

    if (ceilingMs > 0) {
      ceilingTimer = setTimeout(
        () =>
          controller.abort(
            new DOMException(`Request timed out after ${ceilingMs}ms`, 'AbortError')
          ),
        ceilingMs
      )
    }
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason)
      } else {
        externalSignal.addEventListener('abort', onAbort, { once: true })
      }
    }

    // Two transports, one request path. Native Ollama is NDJSON on
    // /api/generate; through AgentOps it is the OpenAI chat shape streamed as
    // SSE, with the role and a client ref in headers so the gateway's trace can
    // be joined back to this run (services/traceContext.ts).
    const traced = isAgentOpsTracing()
    const think = options.think ?? THINKING_DISABLED_BY_DEFAULT
    const ollamaOptions = buildOllamaOptions(options).options ?? {}
    const gateway = traced
      ? buildAgentOpsRequest({
          model,
          systemPrompt,
          prompt,
          ollamaOptions,
          format: options.format,
          keepAlive: options.keepAlive,
          think,
          agentRole: options.agentRole
        })
      : null
    const response = gateway
      ? await fetch(gateway.url, {
          method: 'POST',
          headers: gateway.headers,
          body: gateway.body,
          signal: controller.signal
        })
      : await fetch(`${getOllamaEndpoint()}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: model,
            system: systemPrompt,
            prompt: prompt,
            stream: true,
            think,
            ...(options.format ? { format: options.format } : {}),
            // A placed role asks Ollama to keep its model resident between calls;
            // without it a CPU-placed Critic would be unloaded after Ollama's default
            // five minutes and reloaded (5-18 s) on the next scene.
            ...(options.keepAlive ? { keep_alive: options.keepAlive } : {}),
            ...(Object.keys(ollamaOptions).length ? { options: ollamaOptions } : {})
          }),
          signal: controller.signal
        })

    if (!response.ok) {
      let detail = ''
      let errBody: { error?: { code?: string; message?: string } } | null = null
      try {
        errBody = await response.json()
        const e = errBody?.error
        detail = typeof e === 'string' ? e : e?.message || JSON.stringify(errBody)
      } catch {
        // Response body wasn't JSON; fall through and throw with status only.
      }
      const msg = gateway
        ? describeAgentOpsError(response.status, errBody, model)
        : `Ollama error (${response.status}): ${detail}`.trim()
      if (
        /(?:context length exceeded|context_length_exceeded|maximum context|prompt too large)/i.test(
          msg
        )
      ) {
        throw new TokenLimitError(msg, PROVIDERS.OLLAMA, model, options.maxTokens)
      }
      throw decorateOllamaError(msg, detail)
    }

    const traceId = gateway ? response.headers.get('X-Trace-ID') : null
    if (gateway && traceId) {
      reportTrace({
        traceId,
        clientRef: gateway.clientRef,
        agentRole: gateway.agentRole,
        model,
        at: Date.now(),
        backend: null
      })
    }

    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    // A JSON object can be split across two network chunks; without carrying the
    // remainder forward the tail of one object and the head of the next are both
    // dropped, which silently truncates output.
    let buffered = ''
    let thinkingChars = 0

    function onStreamAbort() {
      // `cancel()` returns a promise, and by the time this runs the fetch abort
      // (`onAbort`, registered first) has usually errored the body already, so
      // it rejects with that AbortError. The old try/catch only caught a
      // synchronous throw: every Stop logged "Uncaught (in promise) AbortError:
      // BodyStreamBuffer was aborted" (#106). The read loop reports the abort.
      try {
        reader.cancel().catch(() => {})
      } catch {
        // Reader may already be released; nothing to cancel.
      }
    }
    if (externalSignal) {
      if (externalSignal.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      externalSignal.addEventListener('abort', onStreamAbort, { once: true })
    }

    try {
      let sawFirstToken = false
      while (true) {
        // Before the first token the deadline is the one already running across
        // the fetch; restarting it here would hand a stalled prompt evaluation a
        // second full budget.
        let result: ReadableStreamReadResult<Uint8Array>
        try {
          result = sawFirstToken ? await readWithTimeout(reader, stallMs) : await reader.read()
        } catch (err) {
          if (lostRequest) {
            throw new OllamaLostRequestError(
              `Ollama accepted the request and produced nothing for ${lostMs}ms`
            )
          }
          if (firstTokenExpired) {
            throw new OllamaStalledError(
              `Ollama produced no output within ${firstTokenMs}ms (prompt evaluation stalled)`,
              fullResponse,
              firstTokenMs
            )
          }
          if (err instanceof DOMException && err.name === 'TimeoutError') {
            // No progress for `idleMs`. This is the real hang signal; report it
            // with whatever was produced so callers can salvage partial work.
            throw new OllamaStalledError(
              `Ollama stopped producing tokens for ${stallMs}ms (received ${fullResponse.length} chars)`,
              fullResponse,
              stallMs
            )
          }
          throw err
        }
        if (result.done) break
        if (!sawFirstToken) {
          sawFirstToken = true
          clearTimeout(firstTokenTimer)
          clearTimeout(lostTimer)
        }

        buffered += decoder.decode(result.value, { stream: true })
        const lines = buffered.split('\n')
        // The last element is either '' (clean boundary) or a partial object.
        buffered = lines.pop() ?? ''

        for (const line of lines) {
          if (!line.trim()) continue
          if (gateway) {
            const chunk = parseAgentOpsLine(line)
            if (!chunk) continue
            if (chunk.error) throw new Error(`AgentOps stream failed: ${chunk.error}`)
            if (chunk.text) {
              fullResponse += chunk.text
              if (onChunk) onChunk(chunk.text, fullResponse)
            }
            if (chunk.usage) Object.assign(usage, chunk.usage)
            continue
          }
          try {
            const parsed = JSON.parse(line)
            if (parsed.response) {
              fullResponse += parsed.response
              if (onChunk) onChunk(parsed.response, fullResponse)
            }
            // Reasoning tokens are progress even though they are not output —
            // they must reset the idle timer, but must never be mistaken for
            // prose. Only reachable when a caller opts thinking back on.
            if (parsed.thinking) thinkingChars += parsed.thinking.length
            // The final streamed object carries the counts. Capturing them here
            // means streaming calls report real token usage for cost tracking;
            // previously only the non-streaming path did, so every streamed
            // scene was billed as zero.
            if (parsed.done) {
              usage.promptTokens = parsed.prompt_eval_count || 0
              usage.completionTokens = parsed.eval_count || 0
              usage.totalTokens = usage.promptTokens + usage.completionTokens
              // `eval_duration` (ns) times generation alone — excluding prompt
              // evaluation, queueing, and the request-level semaphore that
              // serialises Ollama calls. Timing this one layer up would fold all
              // of that in and report a rate several times lower than the model's,
              // which would make every run estimate built on it useless.
              if (parsed.eval_duration > 0) {
                recordThroughput(model, usage.completionTokens, parsed.eval_duration / 1e6)
              }
            }
          } catch {
            // Not a complete JSON object — should not happen now that partial
            // lines are buffered, but a malformed line must not kill the stream.
          }
        }
      }
    } finally {
      if (externalSignal) externalSignal.removeEventListener('abort', onStreamAbort)
    }

    // Silent empty output is the worst failure mode here: the call "succeeded",
    // billed its tokens, and handed back nothing. Name the cause instead.
    if (!fullResponse && thinkingChars > 0) {
      console.warn(
        `[ollama] ${model} spent its entire ${usage.completionTokens}-token budget on reasoning ` +
          `and produced no output. Disable thinking or raise maxTokens for this call.`
      )
    }

    return { text: fullResponse, usage }
  } catch (error) {
    if (error instanceof OllamaStalledError || error instanceof OllamaLostRequestError) throw error
    if (lostRequest && !externalSignal?.aborted) {
      throw new OllamaLostRequestError(
        `Ollama accepted the request and produced nothing for ${lostMs}ms`
      )
    }
    // Reached when the deadline expired inside `fetch` — i.e. Ollama never
    // flushed a header because it was still loading the model or evaluating the
    // prompt. The abort surfaces as a generic AbortError, so the flag is what
    // distinguishes it from the caller pressing Stop.
    if (firstTokenExpired && !externalSignal?.aborted) {
      throw new OllamaStalledError(
        `Ollama produced no output within ${firstTokenMs}ms (prompt evaluation stalled)`,
        fullResponse,
        firstTokenMs
      )
    }
    if (error instanceof DOMException && error.name === 'AbortError') {
      // An abort the caller asked for is a cancellation, not a timeout — saying
      // "timed out" made every user-pressed Stop look like a failure.
      if (externalSignal?.aborted) throw error
      throw new Error(`Ollama request exceeded its ${ceilingMs}ms ceiling`)
    }
    throw decorateOllamaError((error as Error).message || String(error), error)
  } finally {
    clearTimeout(ceilingTimer)
    clearTimeout(firstTokenTimer)
    clearTimeout(lostTimer)
    if (externalSignal) externalSignal.removeEventListener('abort', onAbort)
  }
}

/**
 * A lost request produced nothing -- no tokens reached the caller -- so sending
 * it again is safe and is the fix: the first attempt was dropped, not slow.
 * Once only; a second loss is reported.
 */
async function runStreamRetryingLost(
  prompt: string,
  systemPrompt: string,
  model: string,
  onChunk: ((text: string, full: string) => void) | null | undefined,
  options: OllamaOptions
): Promise<StreamRunResult> {
  try {
    return await runStream(prompt, systemPrompt, model, onChunk, options)
  } catch (err) {
    if (!(err instanceof OllamaLostRequestError) || options.signal?.aborted) throw err
    console.warn(`[ollama] ${model}: ${err.message}; sending it once more`)
    return await runStream(prompt, systemPrompt, model, onChunk, options)
  }
}

export async function generate(
  prompt: string,
  systemPrompt: string,
  model: string,
  options: OllamaOptions = {}
) {
  const { text, usage } = await runStreamRetryingLost(
    prompt,
    systemPrompt,
    model,
    options.onToken ?? null,
    options
  )
  return { text, usage }
}

export async function stream(
  prompt: string,
  systemPrompt: string,
  model: string,
  onChunk?: (text: string, full: string) => void,
  options: OllamaOptions = {}
) {
  const { text } = await runStreamRetryingLost(prompt, systemPrompt, model, onChunk, options)
  return text
}

/**
 * Structured output: constrain decoding to the JSON schema via Ollama's `format`
 * field. Streams like everything else — `format` and `stream` compose fine, and
 * streaming is what makes the idle-timeout (rather than a wall-clock guess)
 * possible for the planning calls that need it most.
 */
export async function generateStructured(
  prompt: string,
  systemPrompt: string,
  model: string,
  schema: Record<string, unknown>,
  options: OllamaOptions = {}
) {
  const raw = await runStreamRetryingLost(prompt, systemPrompt, model, options.onToken ?? null, {
    ...options,
    format: schema
  })
  try {
    return { data: JSON.parse(raw.text), usage: raw.usage }
  } catch (err) {
    // Grammar-constrained output that ran out of num_predict is valid JSON up to
    // the truncation point. Carrying the text on the error lets the caller repair
    // it instead of paying for the whole generation a second time.
    throw new OllamaStalledError(
      `Ollama returned unparseable structured output (${raw.text.length} chars): ${(err as Error).message}`,
      raw.text,
      0
    )
  }
}

/**
 * The model's probability for each of a few one-token answers ("A", "B", "C"),
 * read from the log-probabilities of its first output token (Ollama >= 0.12.11).
 *
 * Asked as a JSON field constrained to an enum, qwen3:8b answered "A" for
 * sentences whose unconstrained P(A) was 0.0001 -- three false contradictions
 * on 42 clean scenes (§32). The probability is what the judge actually
 * believes. Returns null, never a guess, when it cannot be read: through the
 * AgentOps gateway (OpenAI shape, no log-probabilities), on any HTTP error, or
 * when none of the choices is among the top tokens. Non-streaming on purpose:
 * one token needs no liveness evidence, and the ceiling bounds it.
 */
export async function choiceProbabilities(
  prompt: string,
  systemPrompt: string,
  model: string,
  choices: string[],
  options: OllamaOptions = {}
): Promise<Record<string, number> | null> {
  if (isAgentOpsTracing()) return null
  const ollamaOptions = buildOllamaOptions({ ...options, maxTokens: 1, temperature: 0 }).options
  const controller = new AbortController()
  // One token: bounded even with time limits off, since a lost request here
  // would hang the critic with nothing to salvage (null is a safe answer).
  const ceilingMs = resolveTimeLimit(FIRST_TOKEN_TIMEOUT_MS) || LOST_REQUEST_MS
  const timer = setTimeout(() => controller.abort(), ceilingMs)
  const onAbort = () => controller.abort(options.signal!.reason)
  options.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    await ensureModelAvailable(model)
    const response = await fetch(`${getOllamaEndpoint()}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        system: systemPrompt,
        prompt,
        stream: false,
        think: false,
        logprobs: true,
        top_logprobs: 20,
        ...(options.keepAlive ? { keep_alive: options.keepAlive } : {}),
        ...(ollamaOptions ? { options: ollamaOptions } : {})
      }),
      signal: controller.signal
    })
    if (!response.ok) return null
    const data = (await response.json()) as {
      logprobs?: Array<{ top_logprobs?: Array<{ token?: string; logprob?: number }> }>
    }
    const top = data.logprobs?.[0]?.top_logprobs
    if (!Array.isArray(top)) return null
    const mass: Record<string, number> = Object.fromEntries(choices.map((c) => [c, 0]))
    for (const t of top) {
      const key = String(t?.token ?? '')
        .trim()
        .toUpperCase()
      if (key in mass && typeof t.logprob === 'number') mass[key] += Math.exp(t.logprob)
    }
    const total = Object.values(mass).reduce((a, b) => a + b, 0)
    if (!(total > 0)) return null
    return Object.fromEntries(Object.entries(mass).map(([k, v]) => [k, v / total]))
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
  }
}

export async function listModels() {
  try {
    const response = await fetch(`${getOllamaEndpoint()}/api/tags`)
    if (response.ok) {
      const data = await response.json()
      return data.models?.map((m: { name: string }) => m.name) || []
    }
    return []
  } catch {
    return []
  }
}

export async function testConnection() {
  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5000)
    const response = await fetch(`${getOllamaEndpoint()}/api/tags`, { signal: controller.signal })
    clearTimeout(timeout)
    return response.ok
  } catch {
    return false
  }
}

export async function generateEmbedding(text: string, model = 'nomic-embed-text') {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 30000)

  // Where the embedder runs (config/roles.ts). On the CPU by default so it
  // never evicts the writer from the GPU — see the note on the `embedding` role.
  const placement = resolveRolePlacement('embedding')
  try {
    const response = await fetch(`${getOllamaEndpoint()}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        input: text,
        keep_alive: placement.keepAlive,
        ...(placement.numGpu != null ? { options: { num_gpu: placement.numGpu } } : {})
      }),
      signal: controller.signal
    })

    clearTimeout(timeout)

    if (!response.ok) {
      throw new Error(`Ollama embeddings error: ${response.status}`)
    }

    const data = await response.json()
    return data.embeddings?.[0]
  } catch (error) {
    clearTimeout(timeout)
    throw error
  }
}

export { IDLE_TIMEOUT_MS, FIRST_TOKEN_TIMEOUT_MS, ABSOLUTE_CEILING_MS }
