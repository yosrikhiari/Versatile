/**
 * Domain contracts for the Writing Quality, Provenance, and Inspectability plan.
 *
 * These types define the seams between rule compilation, retrieval inspection,
 * evidence/provenance, promote actions, generation call ledger, and status
 * providers. They are intentionally small, serializable, and free of runtime
 * dependencies to avoid import cycles.
 *
 * Original plan: planning/Done/PLAN-WRITING-QUALITY-PROVENANCE-INSPECTABILITY-2026-11-29.md
 */

// ---------------------------------------------------------------------------
// Shared provenance / evidence
// ---------------------------------------------------------------------------

export type ProvenanceSourceKind =
  | 'scene'
  | 'subsection'
  | 'chapter'
  | 'book'
  | 'research_chunk'
  | 'research_document'
  | 'analysis_finding'
  | 'style_asset'
  | 'rule_pack'
  | 'voice_example'
  | 'unknown'

export interface ProvenanceRef {
  /** Stable source kind; unknown must be explicit, never omitted. */
  sourceKind: ProvenanceSourceKind
  /** Source record id (scene id, subsection id, chunk id, document id, etc.). */
  sourceId?: string | number | null
  /** Project scope for the source, when known. */
  projectId?: string | number | null
  /** Human-readable location: chapter/scene title, heading, page, etc. */
  locationLabel?: string
  /** Research document id for retrieval/provenance traces. */
  documentId?: string | number | null
  /** Chunk id for retrieval/provenance traces. */
  chunkId?: string | number | null
  /** Character/token/paragraph offsets when available. */
  offsets?: { start: number; end: number } | null
  /** Hash of the source text/span for dedupe and staleness checks. */
  sourceHash?: string | null
  /** Short quoted excerpt supporting the claim; empty when unavailable. */
  quote?: string
  /** True when the reference was inferred rather than directly grounded. */
  inferred?: boolean
  /** Why the reference is inferred/unresolved. */
  inferenceReason?: string
  /** Resolution state returned by resolveProvenance; never omitted when resolved. */
  evidenceStatus?: EvidenceStatus
}

export type EvidenceStatus = 'resolved' | 'inferred' | 'unresolved'

export interface EvidenceFinding {
  id?: number
  projectId: string | number
  runId?: string | null
  kind: string
  summary: string
  detail?: string
  confidence?: number | null
  evidenceStatus: EvidenceStatus
  provenance: ProvenanceRef[]
  createdAt: string
  updatedAt: string
}

// ---------------------------------------------------------------------------
// Writing rule packs / voice examples
// ---------------------------------------------------------------------------

export type RuleScope = 'global' | 'project' | 'style_asset'
export type RuleKind = 'expression_constraint' | 'style' | 'voice_hint'
export type RuleMode = 'prompt_only' | 'deterministic' | 'llm_judge'
export type RuleSeverity = 'info' | 'warn' | 'block'

export interface WritingRulePack {
  id?: number
  name: string
  description?: string
  scope: RuleScope
  projectId?: string | number | null
  styleAssetId?: string | number | null
  enabled: boolean
  /** Higher precedence wins after scope resolution. */
  precedence: number
  version: number
  provenance?: ProvenanceRef | null
  createdAt: string
  updatedAt: string
}

export interface WritingRule {
  id?: number
  packId: number
  kind: RuleKind
  mode: RuleMode
  severity: RuleSeverity
  enabled: boolean
  /** Stable rule key for tests and deterministic reporting. */
  key: string
  label: string
  rationale?: string
  /** Prompt/compiler instruction; deterministic checks may also use checkConfig. */
  instruction?: string
  examples?: string[]
  checkConfig?: Record<string, unknown>
  provenance?: ProvenanceRef | null
  createdAt: string
  updatedAt: string
}

export interface VoiceExample {
  id?: number
  packId?: number | null
  projectId?: string | number | null
  styleAssetId?: string | number | null
  scope: RuleScope
  label: string
  text: string
  /** Optional notes on why this example matters. */
  rationale?: string
  enabled: boolean
  /** Approximate token/cost budget hint for compiler selection. */
  budgetTokens?: number | null
  provenance?: ProvenanceRef | null
  createdAt: string
  updatedAt: string
}

export interface CompiledRuleSet {
  packIds: number[]
  rules: WritingRule[]
  voiceExamples: VoiceExample[]
  promptConstraints: string[]
  deterministicRuleKeys: string[]
  llmJudgeRuleKeys: string[]
  conflicts: Array<{ key: string; winnerRuleId?: number; loserRuleIds: number[]; reason: string }>
}

export interface RulePreviewFinding {
  ruleId?: number
  key: string
  mode: RuleMode
  severity: RuleSeverity
  message: string
  detail?: string
  provenance?: ProvenanceRef | null
}

export interface RulePreviewResult {
  deterministicFindings: RulePreviewFinding[]
  advisoryFindings: RulePreviewFinding[]
  unknownFindings: RulePreviewFinding[]
  compiled: CompiledRuleSet
}

// ---------------------------------------------------------------------------
// Retrieval trace
// ---------------------------------------------------------------------------

export interface RetrievalTraceCandidate {
  chunkId: string | number
  documentId?: string | number
  documentTitle?: string
  heading?: string
  lexicalScore?: number | null
  semanticScore?: number | null
  rrfScore?: number | null
  rerankScore?: number | null
  finalScore?: number | null
  rank?: number | null
  selected: boolean
  exclusionReason?: string | null
  provenance?: ProvenanceRef | null
}

export interface RetrievalTrace {
  query: string
  projectId?: string | number | null
  scope: Record<string, unknown>
  startedAt: string
  durationMs?: number
  config: {
    retriever: string
    indexConfigVersion?: string | null
    embeddingModel?: string | null
    lexicalEnabled?: boolean
    semanticEnabled?: boolean
    rerankEnabled?: boolean
  }
  counts: {
    candidates: number
    selected: number
    lexicalCandidates?: number
    semanticCandidates?: number
  }
  budget: {
    maxTokens?: number | null
    usedTokens?: number | null
  }
  candidates: RetrievalTraceCandidate[]
  selectedChunkIds: Array<string | number>
  /** True when trace was persisted for inspect/debug/eval; false for in-memory-only. */
  persisted: boolean
  /** Row id when persisted in the local retrievalTraces table. */
  persistedTraceId?: number | null
}

// ---------------------------------------------------------------------------
// Promote actions
// ---------------------------------------------------------------------------

export type PromoteTargetKind = 'style_candidate' | 'kb_document' | 'bible_candidate'
export type PromoteStatus = 'draft' | 'applied' | 'conflict' | 'cancelled'

export interface PromoteDraft {
  id?: string
  projectId: string | number
  sourceKind: string
  sourceId: string | number
  targetKind: PromoteTargetKind
  status: PromoteStatus
  /** Idempotency key for applyPromote. */
  applyKey: string
  payload: Record<string, unknown>
  provenance: ProvenanceRef[]
  conflicts?: Array<{ reason: string; existingId?: string | number }>
  /** Overall evidence state; unresolved/inferred requires explicit review before apply. */
  evidenceStatus?: EvidenceStatus
  /** Target row created/applied by applyPromote, for idempotent read-back. */
  appliedId?: string | number | null
  createdAt: string
  updatedAt: string
}

export interface PromoteApplyResult {
  draftId: string
  status: PromoteStatus
  appliedId?: string | number
  message?: string
}

// ---------------------------------------------------------------------------
// Generation call ledger
// ---------------------------------------------------------------------------

export type GenerationCallStatus =
  'started' | 'succeeded' | 'failed' | 'cancelled' | 'paused' | 'resumed'

export type PauseReason =
  | 'user_pause'
  | 'budget_limit'
  | 'provider_error'
  | 'rate_limit'
  | 'context_limit'
  | 'guardrail_block'
  | 'unknown'

export type LedgerValueState = 'known' | 'unknown' | 'not_applicable'

export interface GenerationCallRecord {
  id?: number
  projectId?: string | number | null
  /** Stable run identity; resume preserves it. */
  runId?: string | null
  /** Checkpoint/thread identity for LangGraph/resumable runs. */
  checkpointId?: string | null
  chapterId?: string | number | null
  sceneId?: string | number | null
  /** Pipeline step/phase name (planner, writer, critic, metadata, sync, etc.). */
  step?: string | null
  provider?: string | null
  model?: string | null
  /** Product feature (FEATURES.* / feature key). */
  feature?: string | null
  /** Run phase (story-generation, polish-analysis, etc.). */
  phase?: string | null
  promptTokens?: number | null
  completionTokens?: number | null
  totalTokens?: number | null
  tokensState: LedgerValueState
  cost?: number | null
  costState: LedgerValueState
  cacheHit?: boolean | null
  cacheState: LedgerValueState
  status: GenerationCallStatus
  /** Milliseconds, when known. */
  durationMs?: number | null
  error?: string | null
  pauseReason?: PauseReason | null
  /** Extra structured metadata; keep small and serializable. */
  meta?: Record<string, unknown>
  timestamp: number
}

// ---------------------------------------------------------------------------
// Status / eval
// ---------------------------------------------------------------------------

export interface StatusSnapshotItem {
  id: string
  kind: string
  label: string
  status: 'ok' | 'warn' | 'error' | 'unknown' | 'running'
  detail?: string
  /** Deep link target in app. */
  to?: string
  /** Source of truth reference. */
  sourceRef?: ProvenanceRef | null
  updatedAt?: string
}

export interface ProjectStatusSnapshot {
  projectId: string | number
  generatedAt: string
  items: StatusSnapshotItem[]
}

export interface EvalRun {
  id?: string
  suite: string
  config: Record<string, unknown>
  startedAt: string
  finishedAt?: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  summary?: Record<string, unknown>
  /** Scores may be partial/unknown; never treat as authorship proof. */
  scores?: Record<string, number | null>
  notes?: string
}

// ---------------------------------------------------------------------------
// Deep module interfaces (P0.4 stubs)
// ---------------------------------------------------------------------------

export interface RulePackCompiler {
  compile(context: Record<string, unknown>): Promise<CompiledRuleSet> | CompiledRuleSet
  preview(
    text: string,
    context: Record<string, unknown>
  ): Promise<RulePreviewResult> | RulePreviewResult
}

export interface RetrievalInspector {
  inspect(query: string, scope: Record<string, unknown>): Promise<RetrievalTrace>
}

export interface EvidenceLedger {
  recordFinding(finding: EvidenceFinding): Promise<EvidenceFinding>
  listFindings(projectId: string | number): Promise<EvidenceFinding[]>
  resolveProvenance(ref: ProvenanceRef): Promise<ProvenanceRef>
}

export interface PromoteActionService {
  previewPromote(
    input: Omit<PromoteDraft, 'id' | 'status' | 'createdAt' | 'updatedAt'>
  ): Promise<PromoteDraft>
  applyPromote(draft: PromoteDraft): Promise<PromoteApplyResult>
}

export interface GenerationCallLedger {
  append(record: Omit<GenerationCallRecord, 'id'>): Promise<number>
  summarize(filter: Record<string, unknown>): Promise<Record<string, unknown>>
  getRun(runId: string): Promise<GenerationCallRecord[]>
}

export interface ProjectStatusProvider {
  getStatus(projectId: string | number): Promise<ProjectStatusSnapshot>
}

export interface VoiceEvalHarness {
  runEval(suite: string, config: Record<string, unknown>): Promise<EvalRun>
}
