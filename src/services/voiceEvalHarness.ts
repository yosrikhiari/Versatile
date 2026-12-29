import { compileRuleSet, previewRuleSet } from './writingRuleCompiler'
import type {
  CompiledRuleSet,
  WritingRule,
  WritingRulePack,
  VoiceExample
} from '../types/writingQuality'

export type VoiceEvalPreference = 'better' | 'worse' | 'same' | 'unknown'

export interface VoiceEvalFixtureReference {
  id: string
  suite?: string | null
  license?: string | null
  source?: string | null
  prompt?: string | null
  voice_target?: Record<string, unknown> | null
  reference_notes?: string | null
  rubric_focus?: string[]
  disallowed_checks?: string[]
}

export interface VoiceEvalRevisions {
  fixtureRevision: string | null
  promptRevision: string | null
  ruleRevision: string | null
  rubricVersion: string | null
}

export interface VoiceEvalModelSettings {
  provider: string | null
  model: string | null
  settings: Record<string, unknown> | null
}

export interface VoiceEvalOutputRecord {
  sampleId: string
  fixtureId: string | null
  condition: string | null
  label: string
  text: string
  textHash: string
  wordCount: number
  provider: string | null
  model: string | null
  settings: Record<string, unknown> | null
}

export interface VoiceEvalHumanJudgment {
  sampleId?: string | null
  fixtureId?: string | null
  preference: 'better' | 'worse' | 'same' | 'tie' | 'unknown' | 'A' | 'B'
  rationale?: string | null
  confidence?: 'low' | 'medium' | 'high' | null
  /** Human review artifacts must be opt-in and de-identified. */
  deidentified?: boolean
}

export interface VoiceEvalSample {
  id: string
  label: string
  text: string
  fixtureId?: string | null
  condition?: string | null
  provider?: string | null
  model?: string | null
  settings?: Record<string, unknown> | null
  /** Optional expected deterministic rule keys that should fire. */
  expectedRuleKeys?: string[]
}

export interface VoiceEvalSampleResult {
  sampleId: string
  label: string
  fixtureId: string | null
  condition: string | null
  textHash: string
  wordCount: number
  deterministicFindingKeys: string[]
  advisoryFindingKeys: string[]
  unknownFindingKeys: string[]
  promptConstraintCount: number
  passedExpectations: boolean | null
  notes: string[]
}

export interface VoiceEvalRunRecord {
  id: string
  createdAt: string
  kind: 'voice_eval'
  suite: string | null
  mode: 'deterministic' | 'deterministic_plus_manual'
  packIds: number[]
  ruleCount: number
  deterministicRuleCount: number
  llmJudgeRuleCount: number
  sampleCount: number
  fixtures: VoiceEvalFixtureReference[]
  revisions: VoiceEvalRevisions
  modelSettings: VoiceEvalModelSettings
  outputs: VoiceEvalOutputRecord[]
  samples: VoiceEvalSampleResult[]
  summary: {
    samplesWithFindings: number
    samplesPassingExpectations: number
    samplesWithExpectations: number
    totalDeterministicFindings: number
  }
  /** Human label slot; never auto-filled by flaky LLM score. */
  manualLabels?: Record<string, VoiceEvalPreference>
  /** Optional de-identified human judgments (preference/tie/unknown + rationale). */
  humanJudgments?: VoiceEvalHumanJudgment[]
  /** Missing metadata or unrun advisory checks; nulls above stay null, never guessed. */
  unknowns: string[]
}

/** Small deterministic hash for record identity/read-back (not a security digest). */
export function hashText(text: unknown): string {
  const input = String(text ?? '')
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    a ^= code
    a = Math.imul(a, 0x01000193) >>> 0
    b = Math.imul(b ^ code, 0x811c9dc5) >>> 0
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}

export function countVoiceEvalWords(text: unknown): number {
  return String(text ?? '')
    .split(/\s+/)
    .filter(Boolean).length
}

function normalizeRevisions(
  revisions: Partial<VoiceEvalRevisions> | null | undefined
): VoiceEvalRevisions {
  const clean = (value: unknown): string | null => {
    if (typeof value !== 'string') return null
    const trimmed = value.trim()
    return trimmed ? trimmed : null
  }
  return {
    fixtureRevision: clean(revisions?.fixtureRevision),
    promptRevision: clean(revisions?.promptRevision),
    ruleRevision: clean(revisions?.ruleRevision),
    rubricVersion: clean(revisions?.rubricVersion)
  }
}

function normalizeModelSettings(
  modelSettings: Partial<VoiceEvalModelSettings> | null | undefined
): VoiceEvalModelSettings {
  const clean = (value: unknown): string | null => {
    if (typeof value !== 'string') return null
    const trimmed = value.trim()
    return trimmed ? trimmed : null
  }
  const settings =
    modelSettings?.settings &&
    typeof modelSettings.settings === 'object' &&
    !Array.isArray(modelSettings.settings)
      ? modelSettings.settings
      : null
  return {
    provider: clean(modelSettings?.provider),
    model: clean(modelSettings?.model),
    settings
  }
}

function normalizeFixtures(
  fixtures: VoiceEvalFixtureReference[] | null | undefined
): VoiceEvalFixtureReference[] {
  return (fixtures || []).map((fixture) => ({
    id: String(fixture.id),
    suite: fixture.suite ?? null,
    license: fixture.license ?? null,
    source: fixture.source ?? null,
    prompt: fixture.prompt ?? null,
    voice_target:
      fixture.voice_target && typeof fixture.voice_target === 'object'
        ? fixture.voice_target
        : null,
    reference_notes: fixture.reference_notes ?? null,
    rubric_focus: Array.isArray(fixture.rubric_focus) ? [...fixture.rubric_focus] : [],
    disallowed_checks: Array.isArray(fixture.disallowed_checks)
      ? [...fixture.disallowed_checks]
      : []
  }))
}

export function runVoiceEval(options: {
  packs: WritingRulePack[]
  rules: WritingRule[]
  examples?: VoiceExample[]
  samples: VoiceEvalSample[]
  suite?: string | null
  fixtures?: VoiceEvalFixtureReference[]
  revisions?: Partial<VoiceEvalRevisions> | null
  modelSettings?: Partial<VoiceEvalModelSettings> | null
  manualLabels?: Record<string, VoiceEvalPreference>
  humanJudgments?: VoiceEvalHumanJudgment[]
}): VoiceEvalRunRecord {
  const compiled: CompiledRuleSet = compileRuleSet({
    packs: options.packs,
    rules: options.rules,
    examples: options.examples ?? []
  })
  const revisions = normalizeRevisions(options.revisions)
  const modelSettings = normalizeModelSettings(options.modelSettings)
  const fixtures = normalizeFixtures(options.fixtures)
  const manualLabels = options.manualLabels !== undefined ? options.manualLabels : undefined
  const humanJudgments =
    Array.isArray(options.humanJudgments) && options.humanJudgments.length > 0
      ? options.humanJudgments
      : undefined

  const sampleResults: VoiceEvalSampleResult[] = options.samples.map((sample) => {
    const preview = previewRuleSet(sample.text, compiled)
    const deterministicFindingKeys = preview.deterministicFindings.map((f) => f.key)
    const advisoryFindingKeys = preview.advisoryFindings.map((f) => f.key)
    const unknownFindingKeys = preview.unknownFindings.map((f) => f.key)
    const notes: string[] = []
    let passedExpectations: boolean | null = null
    if (sample.expectedRuleKeys && sample.expectedRuleKeys.length > 0) {
      const missing = sample.expectedRuleKeys.filter((k) => !deterministicFindingKeys.includes(k))
      passedExpectations = missing.length === 0
      if (missing.length > 0) notes.push(`Missing expected keys: ${missing.join(', ')}`)
    }
    if (unknownFindingKeys.length > 0) notes.push('LLM judge rules not run (advisory/unknown).')
    return {
      sampleId: sample.id,
      label: sample.label,
      fixtureId: sample.fixtureId ?? null,
      condition: sample.condition ?? null,
      textHash: hashText(sample.text),
      wordCount: countVoiceEvalWords(sample.text),
      deterministicFindingKeys,
      advisoryFindingKeys,
      unknownFindingKeys,
      promptConstraintCount: compiled.promptConstraints.length,
      passedExpectations,
      notes
    }
  })

  const outputs: VoiceEvalOutputRecord[] = options.samples.map((sample) => ({
    sampleId: sample.id,
    fixtureId: sample.fixtureId ?? null,
    condition: sample.condition ?? null,
    label: sample.label,
    text: sample.text,
    textHash: hashText(sample.text),
    wordCount: countVoiceEvalWords(sample.text),
    provider: sample.provider ?? modelSettings.provider ?? null,
    model: sample.model ?? modelSettings.model ?? null,
    settings: sample.settings ?? modelSettings.settings ?? null
  }))

  const unknowns: string[] = []
  if (!modelSettings.provider || !modelSettings.model) {
    unknowns.push('Model/provider not recorded (unknown).')
  }
  if (!modelSettings.settings) unknowns.push('Model settings not recorded (unknown).')
  if (!revisions.fixtureRevision) unknowns.push('Fixture revision not recorded (unknown).')
  if (!revisions.promptRevision) unknowns.push('Prompt revision not recorded (unknown).')
  if (!revisions.ruleRevision) unknowns.push('Rule revision not recorded (unknown).')
  if (!revisions.rubricVersion) unknowns.push('Rubric version not recorded (unknown).')
  if (compiled.llmJudgeRuleKeys.length > 0) {
    unknowns.push('LLM judge rules not run (advisory/unknown).')
  }

  const samplesWithExpectations = sampleResults.filter((s) => s.passedExpectations !== null)
  return {
    id: `eval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
    kind: 'voice_eval',
    suite: options.suite ?? null,
    mode: manualLabels || humanJudgments ? 'deterministic_plus_manual' : 'deterministic',
    packIds: compiled.packIds,
    ruleCount: compiled.rules.length,
    deterministicRuleCount: compiled.deterministicRuleKeys.length,
    llmJudgeRuleCount: compiled.llmJudgeRuleKeys.length,
    sampleCount: sampleResults.length,
    fixtures,
    revisions,
    modelSettings,
    outputs,
    samples: sampleResults,
    summary: {
      samplesWithFindings: sampleResults.filter((s) => s.deterministicFindingKeys.length > 0)
        .length,
      samplesPassingExpectations: samplesWithExpectations.filter(
        (s) => s.passedExpectations === true
      ).length,
      samplesWithExpectations: samplesWithExpectations.length,
      totalDeterministicFindings: sampleResults.reduce(
        (n, s) => n + s.deterministicFindingKeys.length,
        0
      )
    },
    ...(manualLabels !== undefined ? { manualLabels } : {}),
    ...(humanJudgments !== undefined ? { humanJudgments } : {}),
    unknowns
  }
}
