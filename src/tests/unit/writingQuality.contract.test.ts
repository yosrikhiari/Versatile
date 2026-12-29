import { describe, expect, it, vi } from 'vitest'
import { db } from '@/services/db-core'
import { createProject } from '@/services/db-projects'
import {
  createEvidenceLedger,
  listEvidenceFindings,
  recordEvidenceFinding,
  resolveProvenance
} from '@/services/analysisEvidence'
import { applyPromote, previewPromote } from '@/services/promoteActionService'
import { createRetrievalInspector, listRetrievalTraces } from '@/services/retrievalInspector'
import { createProjectStatusProvider } from '@/services/projectStatus'
import { createRulePackCompiler } from '@/services/writingRuleCompiler'
import {
  appendGenerationCall,
  getGenerationRun,
  summarizeGenerationCalls
} from '@/services/db-generation-ledger'
import { runVoiceEval } from '@/services/voiceEvalHarness'
import type {
  CompiledRuleSet,
  EvidenceFinding,
  EvidenceLedger,
  EvalRun,
  GenerationCallLedger,
  GenerationCallRecord,
  PauseReason,
  ProjectStatusProvider,
  ProjectStatusSnapshot,
  PromoteActionService,
  PromoteApplyResult,
  PromoteDraft,
  ProvenanceRef,
  RetrievalInspector,
  RetrievalTrace,
  RulePackCompiler,
  RulePreviewResult,
  VoiceEvalHarness,
  WritingRule,
  WritingRulePack,
  VoiceExample
} from '@/types/writingQuality'

/**
 * P0.4 contract test surface for Writing Quality / Provenance / Inspectability.
 *
 * These tests lock the public contract shape before implementations exist.
 * Most cases are TODO until the corresponding phase implements them.
 * Original plan: planning/Done/PLAN-WRITING-QUALITY-PROVENANCE-INSPECTABILITY-2026-11-29.md (P0.4)
 */

describe('writingQuality contracts (P0.4)', () => {
  it('exports core provenance/evidence types', () => {
    const provenance: ProvenanceRef = {
      sourceKind: 'scene',
      sourceId: 1,
      projectId: 2,
      locationLabel: 'Ch 1 / Scene 1',
      inferred: false
    }
    const finding: EvidenceFinding = {
      projectId: 2,
      runId: 'run-1',
      kind: 'style_drift',
      summary: 'Voice drift detected',
      evidenceStatus: 'resolved',
      provenance: [provenance],
      createdAt: '2026-11-29T00:00:00.000Z',
      updatedAt: '2026-11-29T00:00:00.000Z'
    }
    expect(finding.provenance[0].sourceKind).toBe('scene')
    expect(finding.evidenceStatus).toBe('resolved')
  })

  it('exports rule pack / voice example types', () => {
    const pack: WritingRulePack = {
      id: 1,
      name: 'Project voice',
      scope: 'project',
      projectId: 2,
      enabled: true,
      precedence: 10,
      version: 1,
      createdAt: '2026-11-29T00:00:00.000Z',
      updatedAt: '2026-11-29T00:00:00.000Z'
    }
    const rule: WritingRule = {
      id: 1,
      packId: 1,
      kind: 'style',
      mode: 'prompt_only',
      severity: 'warn',
      enabled: true,
      key: 'no-purple-prose',
      label: 'Avoid purple prose',
      createdAt: '2026-11-29T00:00:00.000Z',
      updatedAt: '2026-11-29T00:00:00.000Z'
    }
    const example: VoiceExample = {
      id: 1,
      packId: 1,
      projectId: 2,
      scope: 'project',
      label: 'Terse dialogue',
      text: '"Go," she said.',
      enabled: true,
      createdAt: '2026-11-29T00:00:00.000Z',
      updatedAt: '2026-11-29T00:00:00.000Z'
    }
    const compiled: CompiledRuleSet = {
      packIds: [pack.id!],
      rules: [rule],
      voiceExamples: [example],
      promptConstraints: ['Avoid purple prose'],
      deterministicRuleKeys: [],
      llmJudgeRuleKeys: [],
      conflicts: []
    }
    expect(compiled.packIds).toEqual([1])
  })

  it('exports generation call ledger types including pause reason', () => {
    const pause: PauseReason = 'user_pause'
    const record: GenerationCallRecord = {
      projectId: 2,
      runId: 'run-1',
      checkpointId: 'ckpt-1',
      step: 'writer',
      provider: 'ollama',
      model: 'qwen3:8b',
      tokensState: 'unknown',
      costState: 'unknown',
      cacheState: 'unknown',
      status: 'paused',
      pauseReason: pause,
      timestamp: Date.now()
    }
    expect(record.pauseReason).toBe('user_pause')
  })
})

const contractPack = (over: Record<string, unknown> = {}) => ({
  id: 1,
  name: 'Project voice',
  scope: 'project' as const,
  projectId: 'p-contract',
  enabled: true,
  precedence: 1,
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over
})
const contractRule = (over: Record<string, unknown> = {}) => ({
  id: 1,
  packId: 1,
  kind: 'expression_constraint' as const,
  mode: 'deterministic' as const,
  severity: 'warn' as const,
  enabled: true,
  key: 'no_vague',
  label: 'No vague',
  instruction: 'Avoid vague phrasing.',
  checkConfig: { pattern: '\\bsomehow\\b', flags: 'i' },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over
})

describe('RulePackCompiler (P2 contract)', () => {
  it('compiles enabled packs by scope precedence and reports conflicts', () => {
    const compiler = createRulePackCompiler()
    const compiled = compiler.compile({
      packs: [contractPack({ id: 2, scope: 'global', precedence: 99 }), contractPack({ id: 1 })],
      rules: [
        contractRule({ id: 10, packId: 2, instruction: 'global rule' }),
        contractRule({ id: 11, packId: 1, instruction: 'project rule' })
      ],
      examples: []
    })
    expect(compiled.packIds).toEqual([1, 2])
    expect(compiled.rules.find((r) => r.key === 'no_vague')?.id).toBe(11)
    expect(compiled.conflicts).toHaveLength(1)
    expect(compiled.promptConstraints).toContain('project rule')
  })

  it('produces prompt-only, deterministic, and llm-judge buckets', () => {
    const compiler = createRulePackCompiler()
    const compiled = compiler.compile({
      packs: [contractPack()],
      rules: [
        contractRule({ id: 1, key: 'det', mode: 'deterministic' }),
        contractRule({
          id: 2,
          key: 'prompt',
          mode: 'prompt_only',
          instruction: 'Keep sentences short.'
        }),
        contractRule({
          id: 3,
          key: 'judge',
          mode: 'llm_judge',
          instruction: 'Judge tone.',
          checkConfig: {}
        })
      ],
      examples: []
    })
    expect(compiled.deterministicRuleKeys).toEqual(['det'])
    expect(compiled.llmJudgeRuleKeys).toEqual(['judge'])
    expect(compiled.promptConstraints).toEqual([
      'Avoid vague phrasing.',
      'Judge tone.',
      'Keep sentences short.'
    ])
  })

  it('preview returns deterministic findings as warn/block and LLM findings as unknown', () => {
    const compiler = createRulePackCompiler()
    const context = {
      packs: [contractPack()],
      rules: [
        contractRule({ id: 1, key: 'det', severity: 'block' }),
        contractRule({
          id: 2,
          key: 'judge',
          mode: 'llm_judge',
          instruction: 'Judge tone.',
          checkConfig: {}
        })
      ],
      examples: []
    }
    const result = compiler.preview('It somehow worked.', context)
    expect(result.deterministicFindings).toHaveLength(1)
    expect(result.deterministicFindings[0]).toMatchObject({ key: 'det', severity: 'block' })
    expect(result.unknownFindings).toHaveLength(1)
    expect(result.unknownFindings[0]).toMatchObject({ key: 'judge', mode: 'llm_judge' })
    expect(result.advisoryFindings).toEqual([])
  })

  it('respects budget by selecting highest-value voice examples first', () => {
    const compiler = createRulePackCompiler()
    const compiled = compiler.compile({
      packs: [
        contractPack({ id: 1, precedence: 10 }),
        contractPack({ id: 2, scope: 'global', precedence: 0 })
      ],
      rules: [],
      examples: [
        {
          id: 1,
          packId: 2,
          projectId: 'p-contract',
          scope: 'global',
          label: 'Global example',
          text: 'global words here',
          budgetTokens: 5,
          enabled: true,
          createdAt: '',
          updatedAt: ''
        },
        {
          id: 2,
          packId: 1,
          projectId: 'p-contract',
          scope: 'project',
          label: 'Project example',
          text: 'project words here',
          budgetTokens: 5,
          enabled: true,
          createdAt: '',
          updatedAt: ''
        }
      ],
      maxVoiceTokens: 5
    })
    expect(compiled.voiceExamples.map((e) => e.label)).toEqual(['Project example'])
  })
})

describe('RetrievalInspector (P4 contract)', () => {
  it('returns a retrieval trace shape with config, budget and persisted state', async () => {
    const trace = await createRetrievalInspector().inspect('', { projectId: null })
    expect(Array.isArray(trace.candidates)).toBe(true)
    expect(Array.isArray(trace.selectedChunkIds)).toBe(true)
    expect(trace.counts).toMatchObject({ candidates: 0, selected: 0 })
    expect(trace.config.retriever).toBe('multi-hop-hybrid')
    expect(trace.budget).toHaveProperty('maxTokens')
  })
  it('keeps lightweight trace in-memory by default; persists only on explicit inspect/debug/eval', async () => {
    const projectId = `contract-retrieval-${Date.now()}`
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
    try {
      await db.researchChunks.add({
        projectId,
        documentId: 1,
        chunkIndex: 0,
        text: 'Harbour tariffs were paid in salt.',
        embeddingStatus: 'READY'
      })
      const inspector = createRetrievalInspector()
      const memory = await inspector.inspect('harbour tariffs', {
        projectId,
        persist: false
      })
      expect(memory.selectedChunkIds.length).toBeGreaterThan(0)
      expect(memory.candidates.length).toBeGreaterThan(0)
      expect(memory.persisted).toBe(false)
      expect(await listRetrievalTraces(projectId)).toEqual([])

      const persisted = await inspector.inspect('harbour tariffs', {
        projectId,
        persist: true
      })
      expect(persisted.persisted).toBe(true)
      const rows = await listRetrievalTraces(projectId)
      expect(rows).toHaveLength(1)
      expect(rows[0].trace.persisted).toBe(true)
      expect(JSON.stringify(rows)).not.toContain('Harbour tariffs were paid in salt.')
    } finally {
      fetchSpy.mockRestore()
      const chunks = await db.researchChunks.where('projectId').equals(projectId).toArray()
      if (chunks.length) await db.researchChunks.bulkDelete(chunks.map((c) => c.id))
      const traces = await listRetrievalTraces(projectId)
      for (const row of traces) if (row.id != null) await db.retrievalTraces.delete(row.id)
    }
  })
  it('trace candidates carry provenance refs rather than chunk text', async () => {
    const projectId = `contract-shape-${Date.now()}`
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
    try {
      await db.researchChunks.add({
        projectId,
        documentId: 2,
        chunkIndex: 0,
        text: 'A sealed map was hidden in the harbour.',
        embeddingStatus: 'READY'
      })
      const trace = await createRetrievalInspector().inspect('harbour map', {
        projectId,
        persist: false
      })
      expect(trace.candidates.length).toBeGreaterThan(0)
      expect(trace.candidates.every((c) => !('text' in c))).toBe(true)
      expect(trace.candidates[0].provenance?.sourceKind).toBe('research_chunk')
    } finally {
      fetchSpy.mockRestore()
      const chunks = await db.researchChunks.where('projectId').equals(projectId).toArray()
      if (chunks.length) await db.researchChunks.bulkDelete(chunks.map((c) => c.id))
    }
  })
})

describe('EvidenceLedger (P3 contract)', () => {
  it('records findings with evidenceStatus and provenance refs', async () => {
    const projectId = `contract-evidence-${Date.now()}`
    const finding = await createEvidenceLedger().recordFinding({
      projectId,
      runId: 'run-contract',
      kind: 'style_drift',
      summary: 'Voice drift detected',
      evidenceStatus: 'inferred',
      provenance: [{ sourceKind: 'unknown', projectId, inferred: true }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    })
    expect(finding.id).toBeTruthy()
    expect(finding.evidenceStatus).toBe('unresolved')
    expect(finding.provenance[0].sourceKind).toBe('unknown')
  })

  it('lists findings by project without losing unresolved/inferred labels', async () => {
    const projectId = `contract-list-${Date.now()}`
    await recordEvidenceFinding({
      projectId,
      kind: 'fact',
      summary: 'Inferred claim',
      evidenceStatus: 'inferred',
      provenance: [{ sourceKind: 'unknown', projectId, inferred: true }]
    })
    await recordEvidenceFinding({
      projectId,
      kind: 'fact',
      summary: 'Unresolved claim',
      provenance: [{ sourceKind: 'unknown', projectId }]
    })
    const rows = await listEvidenceFindings(projectId)
    expect(rows.map((r) => r.evidenceStatus).sort()).toEqual(['unresolved', 'unresolved'])
  })

  it('resolveProvenance returns explicit unknown/inferred state, never silent drop', async () => {
    const unknown = await resolveProvenance({ sourceKind: 'unknown' })
    expect(unknown.evidenceStatus).toBe('unresolved')
    expect(unknown.sourceKind).toBe('unknown')
    const inferred = await resolveProvenance({
      sourceKind: 'book',
      sourceId: 'missing-project',
      inferred: true,
      inferenceReason: 'model inference'
    })
    expect(['inferred', 'unresolved']).toContain(inferred.evidenceStatus)
    expect(inferred.evidenceStatus).toBeTruthy()
  })
})

describe('PromoteActionService (P3 contract)', () => {
  it('previewPromote creates a draft without mutating canonical targets', async () => {
    const projectId = await createProject(`contract-promote-${Date.now()}`, 'Literary', '')
    const before = await db.voiceExamples.count()
    const draft = await previewPromote({
      projectId,
      sourceKind: 'analysis',
      sourceId: 'finding-contract',
      targetKind: 'style_candidate',
      payload: { label: 'Terse', text: '"Go," she said.' },
      provenance: [{ sourceKind: 'book', sourceId: projectId, projectId }]
    })
    expect(draft.status).toBe('draft')
    expect(await db.voiceExamples.count()).toBe(before)
  })

  it('applyPromote is idempotent by applyKey and reports conflicts', async () => {
    const projectId = await createProject(`contract-idem-${Date.now()}`, 'Literary', '')
    const input = {
      projectId,
      sourceKind: 'analysis',
      sourceId: 'finding-idem',
      targetKind: 'kb_document' as const,
      payload: { title: 'Motif notes', text: 'The map is both burden and promise.' },
      provenance: [{ sourceKind: 'book' as const, sourceId: projectId, projectId }]
    }
    const first = await previewPromote(input)
    const applied = await applyPromote(first)
    expect(applied.status).toBe('applied')
    const second = await previewPromote(input)
    expect(second.applyKey).toBe(first.applyKey)
    const again = await applyPromote(second)
    expect(again.status).toBe('applied')
    expect(again.appliedId).toBe(applied.appliedId)
  })

  it('blocks auto-apply when evidence is unresolved/inferred unless explicitly reviewed', async () => {
    const projectId = await createProject(`contract-review-${Date.now()}`, 'Literary', '')
    const draft = await previewPromote({
      projectId,
      sourceKind: 'analysis',
      sourceId: 'finding-review',
      targetKind: 'kb_document',
      payload: { title: 'Inferred note', text: 'Unverified claim.' },
      provenance: [{ sourceKind: 'unknown', projectId, inferred: true }]
    })
    const blocked = await applyPromote(draft)
    expect(blocked.status).toBe('conflict')
    const reviewed = await applyPromote(draft, { reviewed: true })
    expect(reviewed.status).toBe('applied')
  })
})

describe('GenerationCallLedger (P1 contract)', () => {
  it('append is append-only and preserves run/checkpoint identity across resume', async () => {
    const runId = `contract-run-${Date.now()}`
    await appendGenerationCall({
      projectId: 'p-contract',
      runId,
      checkpointId: 'ckpt-contract',
      step: 'writer',
      status: 'started',
      tokensState: 'unknown',
      costState: 'unknown',
      cacheState: 'unknown',
      timestamp: 100
    })
    await appendGenerationCall({
      projectId: 'p-contract',
      runId,
      checkpointId: 'ckpt-contract',
      step: 'writer',
      status: 'resumed',
      tokensState: 'unknown',
      costState: 'unknown',
      cacheState: 'unknown',
      timestamp: 200
    })
    const rows = await getGenerationRun(runId)
    expect(rows.map((r) => r.status)).toEqual(['started', 'resumed'])
    expect(rows.every((r) => r.checkpointId === 'ckpt-contract')).toBe(true)
  })
  it('summarize reports known vs unknown counts and status groups', async () => {
    const runId = `contract-summary-${Date.now()}`
    await appendGenerationCall({
      projectId: 'p-contract',
      runId,
      provider: 'ollama',
      model: 'qwen3:8b',
      step: 'writer',
      status: 'succeeded',
      tokensState: 'known',
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      costState: 'known',
      cost: 0,
      cacheState: 'known',
      cacheHit: false,
      timestamp: 1
    })
    await appendGenerationCall({
      projectId: 'p-contract',
      runId,
      provider: 'ollama',
      model: 'qwen3:8b',
      step: 'critic',
      status: 'failed',
      tokensState: 'unknown',
      costState: 'unknown',
      cacheState: 'unknown',
      timestamp: 2
    })
    const summary = await summarizeGenerationCalls({ runId })
    expect(summary.totalCalls).toBe(2)
    expect(summary.knownTotalTokens).toBe(15)
    expect(summary.unknownTokenCalls).toBe(1)
    expect(summary.unknownCostCalls).toBe(1)
    expect(summary.byStatus).toMatchObject({ succeeded: 1, failed: 1 })
  })
  it('getRun returns chronological records including paused/resumed/cancelled states', async () => {
    const runId = `contract-states-${Date.now()}`
    for (const [status, timestamp] of [
      ['cancelled', 300],
      ['paused', 100],
      ['resumed', 200]
    ] as const) {
      await appendGenerationCall({
        projectId: 'p-contract',
        runId,
        status,
        tokensState: 'unknown',
        costState: 'unknown',
        cacheState: 'unknown',
        timestamp
      })
    }
    const rows = await getGenerationRun(runId)
    expect(rows.map((r) => r.status)).toEqual(['paused', 'resumed', 'cancelled'])
  })
})

describe('ProjectStatusProvider (P5 contract)', () => {
  it('returns derive-only snapshot items with source refs and deep links', async () => {
    const provider = createProjectStatusProvider({
      loaders: {
        loadSections: async () => [{ id: 1 }],
        loadSubsections: async () => [{ id: 1, wordCount: 10, content: '' }],
        loadGenRun: async () => null,
        loadAnalysisQueueStats: async () => ({
          total: 0,
          pending: 0,
          running: 0,
          completed: 0,
          failed: 0,
          totalProgress: 0
        }),
        loadAnalysisRuns: async () => [],
        loadResearchDocuments: async () => [],
        loadChunkStatus: async () => ({ total: 0 }),
        loadKnowledgeJobs: async () => [],
        loadFindings: async () => [],
        loadPromoteDrafts: async () => [],
        loadLedgerRows: async () => []
      }
    })
    const snapshot = await provider.getStatus('p1')
    expect(snapshot.projectId).toBe('p1')
    expect(snapshot.items).toHaveLength(6)
    expect(snapshot.items.every((i) => i.to?.startsWith('/editor/p1?panel='))).toBe(true)
    expect(snapshot.items.find((i) => i.id === 'manuscript')?.sourceRef?.sourceKind).toBe('book')
  })
  it('marks missing/stale upstream data as unknown/warn, not ok', async () => {
    const provider = createProjectStatusProvider({
      loaders: {
        loadSections: async () => {
          throw new Error('missing source')
        },
        loadGenRun: async () => ({
          updatedAt: Date.now() - 6 * 60 * 60 * 1000,
          state: { version: 2, phase: 'writing', stages: { prose: { status: 'running' } } }
        })
      }
    })
    const snapshot = await provider.getStatus('p1')
    const manuscript = snapshot.items.find((i) => i.id === 'manuscript')
    const run = snapshot.items.find((i) => i.id === 'generation-run')
    expect(manuscript?.status).toBe('unknown')
    expect(run?.status).toBe('warn')
    expect(run?.detail).toMatch(/stale/i)
  })
})

describe('VoiceEvalHarness (P0.5/P2 contract)', () => {
  it('runs fixture suites with explicit config and records explicit unknowns', () => {
    const run = runVoiceEval({
      packs: [contractPack()],
      rules: [contractRule({ id: 1, key: 'no_vague' })],
      suite: 'contract-suite',
      samples: [
        { id: 's1', label: 'bad', text: 'It somehow worked.', expectedRuleKeys: ['no_vague'] }
      ]
    })
    expect(run.kind).toBe('voice_eval')
    expect(run.suite).toBe('contract-suite')
    expect(run.samples[0].passedExpectations).toBe(true)
    expect(run.unknowns.join(' ')).toMatch(/model|provider/i)
    expect(run.manualLabels).toBeUndefined()
  })
  it('uses only synthetic/user-authored/licensed fixtures; no authorship verdicts', () => {
    const run = runVoiceEval({
      packs: [contractPack()],
      rules: [],
      fixtures: [
        {
          id: 'fx-1',
          license: 'synthetic',
          source: 'user-authored fixture',
          prompt: 'Write a quiet scene.'
        }
      ],
      samples: [{ id: 's1', label: 'a', text: 'The lock clicked shut.' }]
    })
    expect(run.fixtures[0].license).toBe('synthetic')
    expect(run.fixtures[0].source).toBe('user-authored fixture')
    expect(JSON.stringify(run)).not.toMatch(
      /authorshipProbability|aiProbability|authorshipVerdict/i
    )
  })
  it('supports opt-in blind small-sample human A/B spot checks without leaderboard storage', () => {
    const run = runVoiceEval({
      packs: [contractPack()],
      rules: [],
      samples: [
        { id: 's1', label: 'A', text: 'The kettle clicked off.', condition: 'off' },
        { id: 's2', label: 'B', text: 'Mina waited.', condition: 'on' }
      ],
      humanJudgments: [
        {
          sampleId: 's1',
          preference: 'unknown',
          rationale: 'too close to call',
          confidence: 'low',
          deidentified: true
        }
      ]
    })
    expect(run.humanJudgments).toHaveLength(1)
    expect(run.humanJudgments?.[0].deidentified).toBe(true)
    expect(run.humanJudgments?.[0].preference).toBe('unknown')
    expect(JSON.stringify(run)).not.toMatch(/leaderboard/i)
  })
})

// Compile-time contract surface: if interfaces drift, this file fails typecheck.
export type P04ContractSurface = {
  rulePackCompiler: RulePackCompiler
  retrievalInspector: RetrievalInspector
  evidenceLedger: EvidenceLedger
  promoteActionService: PromoteActionService
  generationCallLedger: GenerationCallLedger
  projectStatusProvider: ProjectStatusProvider
  voiceEvalHarness: VoiceEvalHarness
  rulePreviewResult: RulePreviewResult
  retrievalTrace: RetrievalTrace
  promoteDraft: PromoteDraft
  promoteApplyResult: PromoteApplyResult
  projectStatusSnapshot: ProjectStatusSnapshot
  evalRun: EvalRun
}
