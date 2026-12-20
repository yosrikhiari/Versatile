import { compileRuleSet, previewRuleSet } from './writingRuleCompiler'
import type {
  CompiledRuleSet,
  WritingRule,
  WritingRulePack,
  VoiceExample
} from '../types/writingQuality'

export interface VoiceEvalSample {
  id: string
  label: string
  text: string
  /** Optional expected deterministic rule keys that should fire. */
  expectedRuleKeys?: string[]
}

export interface VoiceEvalSampleResult {
  sampleId: string
  label: string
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
  mode: 'deterministic' | 'deterministic_plus_manual'
  packIds: number[]
  ruleCount: number
  deterministicRuleCount: number
  llmJudgeRuleCount: number
  sampleCount: number
  samples: VoiceEvalSampleResult[]
  summary: {
    samplesWithFindings: number
    samplesPassingExpectations: number
    samplesWithExpectations: number
    totalDeterministicFindings: number
  }
  /** Human label slot; never auto-filled by flaky LLM score. */
  manualLabels?: Record<string, 'better' | 'worse' | 'same' | 'unknown'>
}

export function runVoiceEval(options: {
  packs: WritingRulePack[]
  rules: WritingRule[]
  examples?: VoiceExample[]
  samples: VoiceEvalSample[]
  manualLabels?: Record<string, 'better' | 'worse' | 'same' | 'unknown'>
}): VoiceEvalRunRecord {
  const compiled: CompiledRuleSet = compileRuleSet({
    packs: options.packs,
    rules: options.rules,
    examples: options.examples ?? []
  })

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
      deterministicFindingKeys,
      advisoryFindingKeys,
      unknownFindingKeys,
      promptConstraintCount: compiled.promptConstraints.length,
      passedExpectations,
      notes
    }
  })

  const samplesWithExpectations = sampleResults.filter((s) => s.passedExpectations !== null)
  return {
    id: `eval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
    kind: 'voice_eval',
    mode: options.manualLabels ? 'deterministic_plus_manual' : 'deterministic',
    packIds: compiled.packIds,
    ruleCount: compiled.rules.length,
    deterministicRuleCount: compiled.deterministicRuleKeys.length,
    llmJudgeRuleCount: compiled.llmJudgeRuleKeys.length,
    sampleCount: sampleResults.length,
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
    manualLabels: options.manualLabels
  }
}
