import 'fake-indexeddb/auto'
import { describe, it, expect } from 'vitest'
import { db } from '@/services/db-core'
import {
  buildVoiceEvalRecord,
  compareVoiceEvalOutputs,
  exportVoiceEvalRecordMarkdown,
  formatVoiceEvalRecordSummary,
  parseVoiceEvalRecordJson,
  parseVoiceFixturesJsonl,
  serializeVoiceEvalRecord,
  validateVoiceEvalRecord
} from '@/services/voiceEvalOperator'
import {
  getVoiceEvalRecord,
  listVoiceEvalRecords,
  saveVoiceEvalRecord
} from '@/services/voiceEvalStore'

const fixtureLine = JSON.stringify({
  id: 'voice-synth-001',
  suite: 'voice-fit-v1',
  license: 'synthetic',
  source: 'created for test',
  prompt: 'Write a short scene.',
  voice_target: { tone: 'tense' },
  rubric_focus: ['voice_fit'],
  disallowed_checks: ['authorship_verdict']
})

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

describe('voice eval operator entry point (P2.7)', () => {
  it('loads valid synthetic fixtures and rejects missing/invalid provenance', () => {
    const fixtures = parseVoiceFixturesJsonl(fixtureLine)
    expect(fixtures).toHaveLength(1)
    expect(fixtures[0]).toMatchObject({
      id: 'voice-synth-001',
      suite: 'voice-fit-v1',
      license: 'synthetic',
      source: 'created for test'
    })
    expect(() => parseVoiceFixturesJsonl('{"id":"x","source":"s"}')).toThrow(/license/)
    expect(() => parseVoiceFixturesJsonl('{"id":"x","license":"unknown","source":"s"}')).toThrow(
      /license/
    )
    expect(() => parseVoiceFixturesJsonl('{"id":"x","license":"synthetic"}')).toThrow(/source/)
  })

  it('builds a reproducible record with fixtures, revisions, model/settings, outputs and findings', () => {
    const fixtures = parseVoiceFixturesJsonl(fixtureLine)
    const record = buildVoiceEvalRecord({
      fixtures,
      drafts: [
        {
          id: 'rules-off',
          fixtureId: 'voice-synth-001',
          condition: 'rules-off',
          text: 'Somehow it worked.'
        },
        {
          id: 'rules-on',
          fixtureId: 'voice-synth-001',
          condition: 'rules-on',
          text: 'The lock clicked shut.'
        }
      ],
      packs: [pack],
      rules: [rule],
      provider: 'ollama',
      model: 'qwen3:8b',
      settings: { temperature: 0.7 },
      revisions: { promptRevision: 'p1', ruleRevision: 'r1' }
    })

    expect(record.kind).toBe('voice_eval')
    expect(record.fixtures).toHaveLength(1)
    expect(record.outputs).toHaveLength(2)
    expect(record.outputs[0]).toMatchObject({
      sampleId: 'rules-off',
      fixtureId: 'voice-synth-001',
      condition: 'rules-off',
      text: 'Somehow it worked.'
    })
    expect(record.outputs[0].textHash).toHaveLength(16)
    expect(record.samples[0].deterministicFindingKeys).toContain('no_vague')
    expect(record.samples[1].deterministicFindingKeys).toEqual([])
    expect(record.modelSettings).toEqual({
      provider: 'ollama',
      model: 'qwen3:8b',
      settings: { temperature: 0.7 }
    })
    // Supplied revisions are kept; unsupplied ones stay explicit null/unknown.
    expect(record.revisions).toEqual({
      fixtureRevision: null,
      promptRevision: 'p1',
      ruleRevision: 'r1',
      rubricVersion: null
    })
    expect(record.unknowns.join(' ')).toMatch(/Fixture revision not recorded/)
    expect(record.unknowns.join(' ')).toMatch(/Rubric version not recorded/)
    expect(record.manualLabels).toBeUndefined()
    const rows = compareVoiceEvalOutputs(record)
    expect(rows).toHaveLength(1)
    expect(rows[0].outputs.map((o) => o.condition)).toEqual(['rules-off', 'rules-on'])

    const roundTrip = parseVoiceEvalRecordJson(serializeVoiceEvalRecord(record))
    expect(roundTrip).toEqual(record)
    const summary = formatVoiceEvalRecordSummary(roundTrip)
    expect(summary).toContain('rules-off')
    expect(summary).toContain('not an authorship verdict')
    const md = exportVoiceEvalRecordMarkdown(roundTrip)
    expect(md).toContain('## Revisions')
    expect(md).toContain('Somehow it worked.')
    expect(md).toContain('Diagnostic voice-fit evaluation only')
  })

  it('keeps optional de-identified human judgments and rejects forbidden verdicts', () => {
    const fixtures = parseVoiceFixturesJsonl(fixtureLine)
    const record = buildVoiceEvalRecord({
      fixtures,
      drafts: [{ id: 'd1', fixtureId: 'voice-synth-001', condition: 'rules-on', text: 'Plain.' }],
      manualLabels: { d1: 'same' },
      humanJudgments: [
        {
          sampleId: 'd1',
          preference: 'tie',
          confidence: 'low',
          rationale: 'Both fit equally.',
          deidentified: true
        }
      ]
    })
    expect(record.mode).toBe('deterministic_plus_manual')
    expect(record.manualLabels).toEqual({ d1: 'same' })
    expect(record.humanJudgments).toHaveLength(1)
    expect(record.humanJudgments[0].preference).toBe('tie')
    // Missing model/provider stays null + unknown; never guessed.
    expect(record.modelSettings).toEqual({ provider: null, model: null, settings: null })
    expect(record.unknowns.join(' ')).toMatch(/Model\/provider not recorded/)

    expect(() =>
      buildVoiceEvalRecord({
        fixtures,
        drafts: [{ id: 'd1', fixtureId: 'voice-synth-001', text: 'Plain.' }],
        humanJudgments: [{ sampleId: 'd1', preference: 'better', deidentified: false }]
      })
    ).toThrow(/de-identified/)
    expect(() => validateVoiceEvalRecord({ ...record, authorshipVerdict: 'human' })).toThrow(
      /authorshipVerdict/
    )
  })

  it('saves durable local records and reads them back from the store', async () => {
    await db.open()
    await db.voiceEvalRecords.clear()
    const fixtures = parseVoiceFixturesJsonl(fixtureLine)
    const record = buildVoiceEvalRecord({
      fixtures,
      drafts: [{ id: 'd1', fixtureId: 'voice-synth-001', condition: 'rules-on', text: 'Plain.' }],
      provider: 'ollama',
      model: 'qwen3:8b',
      settings: { temperature: 0.7 },
      revisions: {
        fixtureRevision: 'f1',
        promptRevision: 'p1',
        ruleRevision: 'r1',
        rubricVersion: 'v1'
      },
      manualLabels: { d1: 'better' }
    })
    const id = await saveVoiceEvalRecord(record, 'p1')
    expect(id).toBe(record.id)
    const saved = await getVoiceEvalRecord(record.id)
    expect(saved).toMatchObject({
      id: record.id,
      kind: 'voice_eval',
      projectId: 'p1',
      modelSettings: record.modelSettings,
      revisions: record.revisions,
      manualLabels: { d1: 'better' },
      unknowns: record.unknowns
    })
    expect(saved.outputs[0].text).toBe('Plain.')
    expect(saved.samples[0].deterministicFindingKeys).toEqual([])
    expect((await listVoiceEvalRecords('p1')).map((r) => r.id)).toEqual([record.id])
    expect(await listVoiceEvalRecords('other')).toEqual([])
  })
})
