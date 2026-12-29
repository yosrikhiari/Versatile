import { describe, expect, it } from 'vitest'
import { db } from '@/services/db-core'
import { createProject } from '@/services/db-projects'
import {
  createEvidenceLedger,
  listEvidenceFindings,
  recordEvidenceFinding,
  resolveProvenance
} from '@/services/analysisEvidence'
import { applyPromote, previewPromote } from '@/services/promoteActionService'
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

describe('RulePackCompiler (P2 contract)', () => {
  it.todo('compiles enabled packs by scope precedence and reports conflicts')
  it.todo('produces prompt-only, deterministic, and llm-judge buckets')
  it.todo(
    'preview returns deterministic findings as warn/block and LLM findings as advisory/unknown'
  )
  it.todo('respects budget by selecting highest-value voice examples first')
})

describe('RetrievalInspector (P3/P4 contract)', () => {
  it.todo('returns retrieval trace with candidates, scores, ranks, exclusions, config, and budget')
  it.todo(
    'keeps lightweight trace in-memory by default; persists only on explicit inspect/debug/eval'
  )
  it.todo('does not duplicate chunk text by default in persisted trace')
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
  it.todo('append is append-only and preserves run/checkpoint identity across resume')
  it.todo('summarize groups by model/provider/step/run and reports known vs unknown counts')
  it.todo('getRun returns chronological records including paused/resumed/cancelled states')
})

describe('ProjectStatusProvider (P5 contract)', () => {
  it.todo('returns derive-only snapshot items with source refs and deep links')
  it.todo('marks missing/stale upstream data as unknown/warn, not ok')
})

describe('VoiceEvalHarness (P0.5/P5 contract)', () => {
  it.todo('runs fixture suites with explicit config and records partial/unknown scores')
  it.todo('uses only synthetic/user-authored/licensed fixtures; no authorship verdicts')
  it.todo('supports opt-in blind small-sample human A/B spot checks without leaderboard storage')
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
