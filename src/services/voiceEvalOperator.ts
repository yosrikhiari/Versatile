import {
  hashText,
  runVoiceEval,
  type VoiceEvalFixtureReference,
  type VoiceEvalHumanJudgment,
  type VoiceEvalOutputRecord,
  type VoiceEvalPreference,
  type VoiceEvalRevisions,
  type VoiceEvalRunRecord,
  type VoiceEvalSample
} from './voiceEvalHarness'
import type { WritingRule, WritingRulePack, VoiceExample } from '../types/writingQuality'

export interface VoiceEvalDraftInput {
  id?: string | null
  fixtureId: string
  condition?: string | null
  label?: string | null
  text: string
  provider?: string | null
  model?: string | null
  settings?: Record<string, unknown> | null
  expectedRuleKeys?: string[]
}

export interface VoiceEvalComparisonRow {
  fixtureId: string | null
  outputs: Array<{
    sampleId: string
    condition: string | null
    label: string
    wordCount: number
    textHash: string
    deterministicFindingKeys: string[]
    advisoryFindingKeys: string[]
    unknownFindingKeys: string[]
    passedExpectations: boolean | null
  }>
}

const EXCLUDED_LICENSE = /^(?:unknown|unclear|excluded|none|n\/?a|unlicensed|missing)\b/i

/** Load and validate the synthetic/licensed JSONL fixture set (P0.5 schema). */
export function parseVoiceFixturesJsonl(text: string): VoiceEvalFixtureReference[] {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) throw new Error('Fixture file is empty.')
  const fixtures: VoiceEvalFixtureReference[] = []
  const seen = new Set<string>()
  lines.forEach((line, index) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch (err: unknown) {
      throw new Error(
        `Fixture line ${index + 1} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`
      )
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Fixture line ${index + 1} must be a JSON object.`)
    }
    const row = parsed as Record<string, unknown>
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    if (!id) throw new Error(`Fixture line ${index + 1} is missing an id.`)
    if (seen.has(id)) throw new Error(`Duplicate fixture id "${id}".`)
    seen.add(id)
    const license = typeof row.license === 'string' ? row.license.trim() : ''
    if (!license || EXCLUDED_LICENSE.test(license)) {
      throw new Error(
        `Fixture "${id}" must have an explicit allowed license (synthetic, user-authored, or licensed); got "${license || '(none)'}".`
      )
    }
    const source = typeof row.source === 'string' ? row.source.trim() : ''
    if (!source) throw new Error(`Fixture "${id}" is missing its provenance source.`)
    fixtures.push({
      id,
      suite: typeof row.suite === 'string' ? row.suite : null,
      license,
      source,
      prompt: typeof row.prompt === 'string' ? row.prompt : null,
      voice_target:
        row.voice_target && typeof row.voice_target === 'object' && !Array.isArray(row.voice_target)
          ? (row.voice_target as Record<string, unknown>)
          : null,
      reference_notes: typeof row.reference_notes === 'string' ? row.reference_notes : null,
      rubric_focus: Array.isArray(row.rubric_focus) ? row.rubric_focus.map(String) : [],
      disallowed_checks: Array.isArray(row.disallowed_checks)
        ? row.disallowed_checks.map(String)
        : []
    })
  })
  return fixtures
}

function validateFixtures(fixtures: VoiceEvalFixtureReference[]): VoiceEvalFixtureReference[] {
  const lines = fixtures.map((fixture) => JSON.stringify(fixture)).join('\n')
  return parseVoiceFixturesJsonl(lines)
}

function validateHumanJudgments(
  judgments: VoiceEvalHumanJudgment[] | undefined
): VoiceEvalHumanJudgment[] | undefined {
  if (judgments == null) return undefined
  if (!Array.isArray(judgments)) throw new Error('humanJudgments must be an array.')
  const allowed = new Set(['better', 'worse', 'same', 'tie', 'unknown', 'A', 'B'])
  return judgments.map((judgment, index) => {
    if (!judgment || typeof judgment !== 'object') {
      throw new Error(`Human judgment ${index + 1} must be an object.`)
    }
    if (!allowed.has(judgment.preference)) {
      throw new Error(
        `Human judgment ${index + 1} has invalid preference "${String(judgment.preference)}".`
      )
    }
    if (judgment.deidentified === false) {
      throw new Error(
        `Human judgment ${index + 1} must be de-identified before it is stored in a voice-eval record.`
      )
    }
    return {
      sampleId: judgment.sampleId ?? null,
      fixtureId: judgment.fixtureId ?? null,
      preference: judgment.preference,
      rationale: judgment.rationale ?? null,
      confidence: judgment.confidence ?? null,
      ...(judgment.deidentified === true ? { deidentified: true } : {})
    }
  })
}

export interface VoiceEvalOperatorInput {
  fixtures: VoiceEvalFixtureReference[]
  drafts: VoiceEvalDraftInput[]
  packs?: WritingRulePack[]
  rules?: WritingRule[]
  examples?: VoiceExample[]
  suite?: string | null
  revisions?: Partial<VoiceEvalRevisions> | null
  provider?: string | null
  model?: string | null
  settings?: Record<string, unknown> | null
  manualLabels?: Record<string, VoiceEvalPreference>
  humanJudgments?: VoiceEvalHumanJudgment[]
}

/**
 * One operator run: fixed fixtures + draft outputs -> deterministic record.
 * There is no LLM judge call and no authorship/quality verdict; unknowns stay
 * null and are listed in `unknowns`.
 */
export function buildVoiceEvalRecord(input: VoiceEvalOperatorInput): VoiceEvalRunRecord {
  const fixtures = validateFixtures(input.fixtures || [])
  if (!Array.isArray(input.drafts) || input.drafts.length === 0) {
    throw new Error('At least one draft output is required.')
  }
  const fixtureIds = new Set(fixtures.map((f) => f.id))
  const seenSampleIds = new Set<string>()
  const samples: VoiceEvalSample[] = input.drafts.map((draft, index) => {
    if (!draft || typeof draft !== 'object') {
      throw new Error(`Draft ${index + 1} must be an object.`)
    }
    if (!draft.fixtureId || !fixtureIds.has(String(draft.fixtureId))) {
      throw new Error(
        `Draft ${index + 1} references unknown fixture "${String(draft.fixtureId ?? '')}".`
      )
    }
    if (typeof draft.text !== 'string') {
      throw new Error(`Draft ${index + 1} must include a string text output.`)
    }
    const condition = draft.condition == null ? 'unspecified' : String(draft.condition)
    const id = draft.id ? String(draft.id) : `${draft.fixtureId}:${condition}`
    if (seenSampleIds.has(id)) throw new Error(`Duplicate draft id "${id}".`)
    seenSampleIds.add(id)
    return {
      id,
      label: draft.label ?? `${draft.fixtureId} (${condition})`,
      text: draft.text,
      fixtureId: draft.fixtureId,
      condition,
      provider: draft.provider ?? null,
      model: draft.model ?? null,
      settings: draft.settings ?? null,
      expectedRuleKeys: draft.expectedRuleKeys
    }
  })
  const humanJudgments = validateHumanJudgments(input.humanJudgments)
  return runVoiceEval({
    packs: input.packs ?? [],
    rules: input.rules ?? [],
    examples: input.examples ?? [],
    samples,
    suite: input.suite ?? null,
    fixtures,
    revisions: input.revisions ?? null,
    modelSettings: {
      provider: input.provider ?? null,
      model: input.model ?? null,
      settings: input.settings ?? null
    },
    manualLabels: input.manualLabels,
    humanJudgments
  })
}

/** Deterministic side-by-side view of stored outputs, grouped by fixture. */
export function compareVoiceEvalOutputs(record: VoiceEvalRunRecord): VoiceEvalComparisonRow[] {
  const byFixture = new Map<string | null, VoiceEvalComparisonRow>()
  for (const sample of record.samples || []) {
    const key = sample.fixtureId ?? null
    let row = byFixture.get(key)
    if (!row) {
      row = { fixtureId: key, outputs: [] }
      byFixture.set(key, row)
    }
    row.outputs.push({
      sampleId: sample.sampleId,
      condition: sample.condition,
      label: sample.label,
      wordCount: sample.wordCount,
      textHash: sample.textHash,
      deterministicFindingKeys: [...(sample.deterministicFindingKeys || [])],
      advisoryFindingKeys: [...(sample.advisoryFindingKeys || [])],
      unknownFindingKeys: [...(sample.unknownFindingKeys || [])],
      passedExpectations: sample.passedExpectations
    })
  }
  return [...byFixture.values()]
}

const FORBIDDEN_RECORD_KEYS = new Set([
  'authorshipVerdict',
  'authorshipScore',
  'aiDetectionScore',
  'aiDetectionProbability',
  'qualityGatePassed',
  'leaderboardRank'
])

function assertNoForbiddenKeys(value: unknown, path = 'record'): void {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenKeys(item, `${path}[${index}]`))
    return
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_RECORD_KEYS.has(key)) {
      throw new Error(`Voice-eval record must not contain "${key}" (${path}.${key}).`)
    }
    assertNoForbiddenKeys(child, `${path}.${key}`)
  }
}

/** Structural + ethics validation for read-back of saved records. */
export function validateVoiceEvalRecord(record: unknown): VoiceEvalRunRecord {
  if (!record || typeof record !== 'object') throw new Error('Voice-eval record must be an object.')
  const r = record as Partial<VoiceEvalRunRecord>
  if (r.kind !== 'voice_eval') throw new Error('Voice-eval record kind must be "voice_eval".')
  if (typeof r.id !== 'string' || !r.id) throw new Error('Voice-eval record is missing its id.')
  if (typeof r.createdAt !== 'string' || !r.createdAt) {
    throw new Error('Voice-eval record is missing createdAt.')
  }
  if (!Array.isArray(r.fixtures)) throw new Error('Voice-eval record is missing fixtures.')
  if (!Array.isArray(r.outputs)) throw new Error('Voice-eval record is missing outputs.')
  if (!Array.isArray(r.samples)) throw new Error('Voice-eval record is missing samples.')
  if (!Array.isArray(r.unknowns)) throw new Error('Voice-eval record is missing unknowns.')
  if (!r.revisions || typeof r.revisions !== 'object') {
    throw new Error('Voice-eval record is missing revisions (use null fields when unknown).')
  }
  if (!r.modelSettings || typeof r.modelSettings !== 'object') {
    throw new Error('Voice-eval record is missing modelSettings (use null fields when unknown).')
  }
  if (!r.summary || typeof r.summary !== 'object') {
    throw new Error('Voice-eval record is missing summary.')
  }
  for (const output of r.outputs as VoiceEvalOutputRecord[]) {
    if (!output || typeof output.text !== 'string' || typeof output.sampleId !== 'string') {
      throw new Error('Each output must carry sampleId and text.')
    }
    if (!output.textHash) throw new Error(`Output "${output.sampleId}" is missing textHash.`)
  }
  const allowedLabels = new Set(['better', 'worse', 'same', 'unknown'])
  if (r.manualLabels) {
    for (const [key, value] of Object.entries(r.manualLabels)) {
      if (!allowedLabels.has(String(value))) {
        throw new Error(`Manual label for "${key}" is invalid: ${String(value)}.`)
      }
    }
  }
  if (r.humanJudgments) {
    validateHumanJudgments(r.humanJudgments)
  }
  assertNoForbiddenKeys(r)
  return r as VoiceEvalRunRecord
}

export function serializeVoiceEvalRecord(record: VoiceEvalRunRecord): string {
  return JSON.stringify(validateVoiceEvalRecord(record), null, 2)
}

export function parseVoiceEvalRecordJson(text: string): VoiceEvalRunRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(String(text))
  } catch (err: unknown) {
    throw new Error(
      `Invalid voice-eval record JSON: ${err instanceof Error ? err.message : String(err)}`
    )
  }
  return validateVoiceEvalRecord(parsed)
}

export function formatVoiceEvalRecordSummary(record: VoiceEvalRunRecord): string {
  const valid = validateVoiceEvalRecord(record)
  const lines: string[] = []
  lines.push(`Voice eval record ${valid.id}`)
  lines.push(`Created: ${valid.createdAt}`)
  lines.push(`Suite: ${valid.suite ?? 'unknown'}`)
  lines.push(`Mode: ${valid.mode}`)
  lines.push(`Fixtures: ${valid.fixtures.length}`)
  lines.push(`Outputs: ${valid.outputs.length}`)
  lines.push(`Deterministic findings: ${valid.summary.totalDeterministicFindings}`)
  lines.push(
    `Model: ${valid.modelSettings.provider ?? 'unknown'} / ${valid.modelSettings.model ?? 'unknown'}`
  )
  lines.push('Revisions:')
  for (const [key, value] of Object.entries(valid.revisions)) {
    lines.push(`  ${key}: ${value ?? 'unknown'}`)
  }
  lines.push('Comparison:')
  for (const row of compareVoiceEvalOutputs(valid)) {
    lines.push(`  Fixture ${row.fixtureId ?? 'unknown'}:`)
    for (const output of row.outputs) {
      const findings = output.deterministicFindingKeys.length
        ? output.deterministicFindingKeys.join(', ')
        : 'none'
      lines.push(
        `    ${output.sampleId} [${output.condition ?? 'unspecified'}] ${output.wordCount} words ` +
          `hash=${output.textHash} findings=${findings}`
      )
    }
  }
  lines.push(
    `Manual labels: ${
      valid.manualLabels ? JSON.stringify(valid.manualLabels) : 'not recorded (unknown)'
    }`
  )
  lines.push(
    `Human judgments: ${
      valid.humanJudgments?.length ? `${valid.humanJudgments.length} recorded` : 'not recorded'
    }`
  )
  lines.push(`Unknowns: ${valid.unknowns.length ? valid.unknowns.join(' ') : 'none'}`)
  lines.push(
    'Note: diagnostic voice-fit evaluation only; not an authorship verdict or quality gate.'
  )
  return lines.join('\n')
}

export function exportVoiceEvalRecordMarkdown(record: VoiceEvalRunRecord): string {
  const valid = validateVoiceEvalRecord(record)
  const lines: string[] = []
  lines.push(`# Voice eval record \`${valid.id}\``)
  lines.push('')
  lines.push(`- Created: ${valid.createdAt}`)
  lines.push(`- Suite: ${valid.suite ?? 'unknown'}`)
  lines.push(`- Mode: ${valid.mode}`)
  lines.push(`- Provider: ${valid.modelSettings.provider ?? 'unknown'}`)
  lines.push(`- Model: ${valid.modelSettings.model ?? 'unknown'}`)
  lines.push(
    `- Settings: ${
      valid.modelSettings.settings ? JSON.stringify(valid.modelSettings.settings) : 'unknown'
    }`
  )
  lines.push(`- Summary: ${JSON.stringify(valid.summary)}`)
  lines.push('')
  lines.push('## Revisions')
  lines.push('')
  lines.push('| Revision | Value |')
  lines.push('|---|---|')
  for (const [key, value] of Object.entries(valid.revisions)) {
    lines.push(`| ${key} | ${value ?? 'unknown'} |`)
  }
  lines.push('')
  lines.push('## Fixtures')
  lines.push('')
  for (const fixture of valid.fixtures) {
    lines.push(`### ${fixture.id}`)
    lines.push(`- License: ${fixture.license ?? 'unknown'}`)
    lines.push(`- Source: ${fixture.source ?? 'unknown'}`)
    lines.push(`- Prompt: ${fixture.prompt ?? 'unknown'}`)
    if (fixture.reference_notes) lines.push(`- Notes: ${fixture.reference_notes}`)
    lines.push('')
  }
  lines.push('## Outputs and deterministic findings')
  lines.push('')
  const sampleById = new Map(valid.samples.map((sample) => [sample.sampleId, sample]))
  for (const output of valid.outputs) {
    const sample = sampleById.get(output.sampleId)
    lines.push(`### ${output.sampleId}`)
    lines.push(`- Fixture: ${output.fixtureId ?? 'unknown'}`)
    lines.push(`- Condition: ${output.condition ?? 'unknown'}`)
    lines.push(`- Provider/model: ${output.provider ?? 'unknown'} / ${output.model ?? 'unknown'}`)
    lines.push(`- Word count: ${output.wordCount}`)
    lines.push(`- Text hash: ${output.textHash}`)
    lines.push(
      `- Deterministic findings: ${
        sample?.deterministicFindingKeys?.length
          ? sample.deterministicFindingKeys.join(', ')
          : 'none'
      }`
    )
    lines.push(
      `- Advisory findings: ${
        sample?.advisoryFindingKeys?.length ? sample.advisoryFindingKeys.join(', ') : 'none'
      }`
    )
    lines.push(
      `- Unknown findings: ${
        sample?.unknownFindingKeys?.length ? sample.unknownFindingKeys.join(', ') : 'none'
      }`
    )
    lines.push('')
    lines.push('```text')
    lines.push(output.text)
    lines.push('```')
    lines.push('')
  }
  lines.push('## Human judgments (optional)')
  lines.push('')
  if (valid.manualLabels && Object.keys(valid.manualLabels).length > 0) {
    for (const [key, value] of Object.entries(valid.manualLabels)) {
      lines.push(`- ${key}: ${value}`)
    }
  } else {
    lines.push('- Not recorded.')
  }
  if (valid.humanJudgments?.length) {
    for (const judgment of valid.humanJudgments) {
      const target = judgment.sampleId || judgment.fixtureId || 'unspecified'
      lines.push(
        `- ${target}: ${judgment.preference}` +
          (judgment.confidence ? ` (confidence: ${judgment.confidence})` : '') +
          (judgment.rationale ? ` — ${judgment.rationale}` : '')
      )
    }
  }
  lines.push('')
  lines.push('## Unknowns')
  lines.push('')
  if (valid.unknowns.length === 0) lines.push('- None recorded.')
  else for (const unknown of valid.unknowns) lines.push(`- ${unknown}`)
  lines.push('')
  lines.push(
    '_Diagnostic voice-fit evaluation only; not an authorship verdict, leaderboard, or production quality gate._'
  )
  return lines.join('\n')
}

export { hashText }
