import { db } from './db-core'
import { hashContent } from './generation/sceneDigest'
import { createVoiceExample } from './db-writing-rules'
import { addCharacter, addLocation, addPlotThread } from './db-entities'
import { addResearchDocument } from './researchDb'
import { deriveEvidenceStatus, resolveProvenance } from './analysisEvidence'
import type {
  EvidenceStatus,
  PromoteApplyResult,
  PromoteDraft,
  PromoteTargetKind
} from '../types/writingQuality'

/**
 * P3 promote actions: preview a draft without touching canonical targets, then
 * apply explicitly with idempotent applyKey. Unresolved/inferred evidence (and
 * target conflicts) require explicit review before anything is written.
 */

export type PromotePreviewInput = Omit<
  PromoteDraft,
  'id' | 'status' | 'createdAt' | 'updatedAt' | 'applyKey'
> & { applyKey?: string }

export type PromoteDraftRow = PromoteDraft & { draftId: string }

const TARGETS = new Set<PromoteTargetKind>(['style_candidate', 'kb_document', 'bible_candidate'])

const nowIso = () => new Date().toISOString()

function tidy(value: unknown): string {
  return String(value ?? '').trim()
}

async function findBibleConflict(
  projectId: string | number,
  entityType: string,
  name: string
): Promise<number | string | null> {
  if (!name) return null
  const lower = name.toLowerCase()
  const table =
    entityType === 'location'
      ? db.locations
      : entityType === 'plotThread'
        ? db.plotThreads
        : db.characters
  const rows = (await table
    .where('projectId')
    .equals(projectId as never)
    .toArray()) as Array<Record<string, unknown>>
  const hit = rows.find((row) =>
    entityType === 'plotThread'
      ? String(row.title || '')
          .trim()
          .toLowerCase() === lower
      : String(row.name || '')
          .trim()
          .toLowerCase() === lower
  )
  return hit ? ((hit.id as number | string) ?? null) : null
}

async function detectConflicts(
  projectId: string | number,
  targetKind: PromoteTargetKind,
  payload: Record<string, unknown>
): Promise<Array<{ reason: string; existingId?: string | number }>> {
  const conflicts: Array<{ reason: string; existingId?: string | number }> = []
  if (payload.existingId != null) {
    if (targetKind === 'style_candidate') {
      const existing = await db.voiceExamples.get(payload.existingId as never)
      if (existing)
        conflicts.push({
          reason: 'A voice example already exists at this target.',
          existingId: payload.existingId as string | number
        })
    } else if (targetKind === 'kb_document') {
      const existing = await db.researchDocuments.get(payload.existingId as never)
      if (existing)
        conflicts.push({
          reason: 'A research document already exists at this target.',
          existingId: payload.existingId as string | number
        })
    } else {
      const entityType = tidy(payload.entityType) || 'character'
      const table =
        entityType === 'location'
          ? db.locations
          : entityType === 'plotThread'
            ? db.plotThreads
            : db.characters
      const existing = await table.get(payload.existingId as never)
      if (existing)
        conflicts.push({
          reason: 'A story-bible entity already exists at this target.',
          existingId: payload.existingId as string | number
        })
    }
  }
  if (targetKind === 'bible_candidate') {
    const entityType = tidy(payload.entityType) || 'character'
    const name =
      entityType === 'plotThread' ? tidy(payload.title || payload.name) : tidy(payload.name)
    const existingId = await findBibleConflict(projectId, entityType, name)
    if (existingId != null && existingId !== payload.existingId) {
      conflicts.push({
        reason: `A ${entityType} named "${name}" already exists in this project.`,
        existingId
      })
    }
  }
  return conflicts
}

function mapDraft(row: PromoteDraftRow): PromoteDraft {
  return { ...row, id: row.draftId }
}

export async function previewPromote(input: PromotePreviewInput): Promise<PromoteDraft> {
  if (!input || input.projectId == null) throw new Error('previewPromote requires a projectId.')
  if (!TARGETS.has(input.targetKind)) {
    throw new Error(`Unsupported promote target: ${String(input.targetKind)}`)
  }
  const payload = input.payload && typeof input.payload === 'object' ? { ...input.payload } : {}
  const provenance = await Promise.all(
    (Array.isArray(input.provenance) ? input.provenance : []).map((ref) => resolveProvenance(ref))
  )
  const evidenceStatus: EvidenceStatus = deriveEvidenceStatus(provenance)
  const conflicts = await detectConflicts(input.projectId, input.targetKind, payload)
  const ts = nowIso()
  const applyKey =
    tidy(input.applyKey) ||
    `promote:${input.projectId}:${input.sourceKind}:${input.sourceId}:${input.targetKind}:${hashContent(JSON.stringify(payload))}`
  const draft: PromoteDraft = {
    id: `promote-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    projectId: input.projectId,
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
    targetKind: input.targetKind,
    status: conflicts.length ? 'conflict' : 'draft',
    applyKey,
    payload,
    provenance,
    conflicts: conflicts.length ? conflicts : undefined,
    evidenceStatus,
    appliedId: null,
    createdAt: ts,
    updatedAt: ts
  }
  await db.promoteDrafts.add({ ...draft, draftId: draft.id })
  return draft
}

export async function getPromoteDraft(draftId: string): Promise<PromoteDraft | undefined> {
  const row = (await db.promoteDrafts.get(draftId)) as PromoteDraftRow | undefined
  return row ? mapDraft(row) : undefined
}

export async function listPromoteDrafts(projectId: string | number): Promise<PromoteDraft[]> {
  const rows = (await db.promoteDrafts
    .where('projectId')
    .equals(projectId as never)
    .toArray()) as PromoteDraftRow[]
  return rows
    .map(mapDraft)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
}

export async function cancelPromoteDraft(draftId: string): Promise<PromoteDraft | undefined> {
  const row = (await db.promoteDrafts.get(draftId)) as PromoteDraftRow | undefined
  if (!row) return undefined
  if (row.status === 'applied') return mapDraft(row)
  const updated = { ...row, status: 'cancelled' as const, updatedAt: nowIso() }
  await db.promoteDrafts.put(updated)
  return mapDraft(updated)
}

async function applyTarget(
  draft: PromoteDraft
): Promise<
  | { appliedId: string | number }
  | { conflict: Array<{ reason: string; existingId?: string | number }> }
> {
  const payload = draft.payload || {}
  if (draft.targetKind === 'style_candidate') {
    const label = tidy(payload.label || payload.title)
    const text = tidy(payload.text)
    if (!label || !text) throw new Error('style_candidate payload requires label and text.')
    const scope =
      payload.scope === 'global' || payload.scope === 'style_asset' ? payload.scope : 'project'
    const id = await createVoiceExample({
      packId: payload.packId != null ? Number(payload.packId) : null,
      projectId: draft.projectId,
      styleAssetId: payload.styleAssetId != null ? (payload.styleAssetId as string | number) : null,
      scope,
      label,
      text,
      rationale: tidy(payload.rationale),
      enabled: true,
      budgetTokens: typeof payload.budgetTokens === 'number' ? payload.budgetTokens : null,
      provenance: draft.provenance[0] ?? null
    })
    return { appliedId: id }
  }
  if (draft.targetKind === 'kb_document') {
    const title = tidy(payload.title || payload.fileName)
    const text = tidy(payload.text || payload.content)
    if (!title || !text) throw new Error('kb_document payload requires title and text.')
    const now = nowIso()
    const id = await addResearchDocument({
      projectId: draft.projectId,
      fileName: title,
      fileType: tidy(payload.fileType) || 'text/plain',
      importedAt: now,
      title,
      content: text,
      provenance: draft.provenance,
      source: draft.sourceKind
    })
    return { appliedId: id }
  }
  const entityType = tidy(payload.entityType) || 'character'
  const name =
    entityType === 'plotThread' ? tidy(payload.title || payload.name) : tidy(payload.name)
  if (!name) throw new Error('bible_candidate payload requires name.')
  const existingId = await findBibleConflict(draft.projectId, entityType, name)
  if (existingId != null) {
    return {
      conflict: [
        { reason: `A ${entityType} named "${name}" already exists in this project.`, existingId }
      ]
    }
  }
  if (entityType === 'location') {
    const id = await addLocation(draft.projectId, {
      name,
      description: tidy(payload.description),
      notes: tidy(payload.notes),
      traits: Array.isArray(payload.traits) ? payload.traits : []
    })
    return { appliedId: id }
  }
  if (entityType === 'plotThread') {
    const id = await addPlotThread(draft.projectId, {
      title: name,
      description: tidy(payload.description),
      notes: tidy(payload.notes),
      status: tidy(payload.status) || 'open',
      traits: Array.isArray(payload.traits) ? payload.traits : []
    })
    return { appliedId: id }
  }
  const id = await addCharacter(draft.projectId, {
    name,
    role: tidy(payload.role),
    description: tidy(payload.description),
    goal: tidy(payload.goal),
    voice: tidy(payload.voice),
    notes: tidy(payload.notes),
    traits: Array.isArray(payload.traits) ? payload.traits : []
  })
  return { appliedId: id }
}

export async function applyPromote(
  draft: PromoteDraft,
  options: { reviewed?: boolean } = {}
): Promise<PromoteApplyResult> {
  if (!draft?.id) throw new Error('applyPromote requires a saved draft id.')
  const stored = await getPromoteDraft(draft.id)
  if (!stored) throw new Error(`Promote draft "${draft.id}" was not found.`)
  if (stored.status === 'applied') {
    return {
      draftId: stored.id!,
      status: 'applied',
      appliedId: stored.appliedId ?? undefined,
      message: 'Already applied.'
    }
  }
  if (stored.status === 'cancelled') {
    return { draftId: stored.id!, status: 'cancelled', message: 'Draft was cancelled.' }
  }
  if (stored.status === 'conflict') {
    return {
      draftId: stored.id!,
      status: 'conflict',
      message: stored.conflicts?.[0]?.reason || 'Draft has unresolved conflicts.'
    }
  }
  // Idempotent by applyKey: a prior applied draft wins over a duplicate.
  const sameKey = (await db.promoteDrafts
    .where('projectId')
    .equals(stored.projectId as never)
    .toArray()) as PromoteDraftRow[]
  const applied = sameKey.find(
    (row) => row.applyKey === stored.applyKey && row.status === 'applied'
  )
  if (applied) {
    return {
      draftId: stored.id!,
      status: 'applied',
      appliedId: applied.appliedId ?? undefined,
      message: 'Already applied with the same apply key.'
    }
  }
  if (stored.evidenceStatus && stored.evidenceStatus !== 'resolved' && options.reviewed !== true) {
    return {
      draftId: stored.id!,
      status: 'conflict',
      message: `Evidence is ${stored.evidenceStatus}; explicit review is required before applying.`
    }
  }
  const outcome = await applyTarget(stored)
  if ('conflict' in outcome) {
    const updated: PromoteDraftRow = {
      ...stored,
      draftId: stored.id!,
      status: 'conflict',
      conflicts: outcome.conflict,
      updatedAt: nowIso()
    }
    await db.promoteDrafts.put(updated)
    return {
      draftId: stored.id!,
      status: 'conflict',
      message: outcome.conflict[0]?.reason || 'Target conflict.'
    }
  }
  const updated: PromoteDraftRow = {
    ...stored,
    draftId: stored.id!,
    status: 'applied',
    appliedId: outcome.appliedId,
    updatedAt: nowIso()
  }
  await db.promoteDrafts.put(updated)
  return { draftId: stored.id!, status: 'applied', appliedId: outcome.appliedId }
}

export function createPromoteActionService() {
  return {
    previewPromote,
    applyPromote
  }
}
