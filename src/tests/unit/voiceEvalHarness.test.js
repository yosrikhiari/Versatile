import { describe, it, expect } from 'vitest'
import { runVoiceEval } from '@/services/voiceEvalHarness'

const pack = {
  id: 1,
  name: 'P',
  scope: 'project',
  projectId: 'p1',
  enabled: true,
  precedence: 0,
  version: 1,
  createdAt: '',
  updatedAt: ''
}
const rule = {
  id: 2,
  packId: 1,
  kind: 'expression_constraint',
  mode: 'deterministic',
  severity: 'warn',
  enabled: true,
  key: 'no_vague',
  label: 'No vague',
  instruction: 'Avoid vague phrasing.',
  checkConfig: { pattern: '\\bsomehow\\b', flags: 'i' },
  createdAt: '',
  updatedAt: ''
}

describe('voiceEvalHarness (P2.7)', () => {
  it('runs deterministic eval and records reproducible summary', () => {
    const run = runVoiceEval({
      packs: [pack],
      rules: [rule],
      samples: [
        { id: 's1', label: 'bad', text: 'Somehow it worked.', expectedRuleKeys: ['no_vague'] },
        { id: 's2', label: 'ok', text: 'The lock clicked shut.' }
      ]
    })

    expect(run.kind).toBe('voice_eval')
    expect(run.sampleCount).toBe(2)
    expect(run.summary.totalDeterministicFindings).toBe(1)
    expect(run.summary.samplesPassingExpectations).toBe(1)
    expect(run.samples[0].passedExpectations).toBe(true)
    expect(run.samples[1].passedExpectations).toBe(null)
    expect(run.manualLabels).toBeUndefined()
  })

  it('keeps manual labels as explicit human input', () => {
    const run = runVoiceEval({
      packs: [pack],
      rules: [rule],
      samples: [{ id: 's1', label: 'a', text: 'Plain.' }],
      manualLabels: { s1: 'better' }
    })
    expect(run.mode).toBe('deterministic_plus_manual')
    expect(run.manualLabels).toEqual({ s1: 'better' })
  })
})
