import { db } from './db-core'
import type { WritingRule, WritingRulePack, VoiceExample } from '../types/writingQuality'

/**
 * Writing rule packs / rules / voice examples (local-only, schema v62).
 *
 * Normalized storage for P2 Writing Quality. Packs group rules and voice
 * examples; rules are deterministic/prompt/judge constraints; examples are
 * curated voice references. No sync (local-only).
 */

export type WritingRulePackRow = WritingRulePack & { id: number }
export type WritingRuleRow = WritingRule & { id: number }
export type VoiceExampleRow = VoiceExample & { id: number }

function nowIso(): string {
  return new Date().toISOString()
}

function asNumberId(id: number | string): number {
  const n = typeof id === 'number' ? id : Number(id)
  if (!Number.isFinite(n)) throw new Error(`Invalid id: ${String(id)}`)
  return n
}

// ---------- Packs ----------

export interface ListPacksFilter {
  projectId?: string | number | null
  scope?: WritingRulePack['scope']
  includeDisabled?: boolean
}

export async function createWritingRulePack(
  input: Omit<WritingRulePack, 'id' | 'createdAt' | 'updatedAt'> & {
    createdAt?: string
    updatedAt?: string
  }
): Promise<number> {
  const ts = nowIso()
  const row: Omit<WritingRulePack, 'id'> = {
    name: input.name,
    description: input.description ?? '',
    scope: input.scope,
    projectId: input.projectId ?? null,
    styleAssetId: input.styleAssetId ?? null,
    enabled: input.enabled !== false,
    precedence: typeof input.precedence === 'number' ? input.precedence : 0,
    version: typeof input.version === 'number' ? input.version : 1,
    provenance: input.provenance ?? null,
    createdAt: input.createdAt ?? ts,
    updatedAt: input.updatedAt ?? ts
  }
  return (await db.writingRulePacks.add(row)) as number
}

export async function listWritingRulePacks(
  filter: ListPacksFilter = {}
): Promise<WritingRulePackRow[]> {
  let rows: WritingRulePackRow[]
  if (filter.projectId != null) {
    const projectRows = (await db.writingRulePacks
      .where('projectId')
      .equals(filter.projectId)
      .toArray()) as WritingRulePackRow[]
    const globalRows = (await db.writingRulePacks
      .where('scope')
      .equals('global')
      .toArray()) as WritingRulePackRow[]
    const byId = new Map<number, WritingRulePackRow>()
    for (const r of [...globalRows, ...projectRows]) byId.set(r.id, r)
    rows = [...byId.values()]
  } else if (filter.scope) {
    rows = (await db.writingRulePacks
      .where('scope')
      .equals(filter.scope)
      .toArray()) as WritingRulePackRow[]
  } else {
    rows = (await db.writingRulePacks.toArray()) as WritingRulePackRow[]
  }

  if (filter.scope && filter.projectId != null) {
    rows = rows.filter((r) => r.scope === filter.scope || r.scope === 'global')
  }
  if (!filter.includeDisabled) rows = rows.filter((r) => r.enabled !== false)
  rows.sort((a, b) => (b.precedence ?? 0) - (a.precedence ?? 0) || a.name.localeCompare(b.name))
  return rows
}

export async function getWritingRulePack(
  id: number | string
): Promise<WritingRulePackRow | undefined> {
  return (await db.writingRulePacks.get(asNumberId(id))) as WritingRulePackRow | undefined
}

export async function updateWritingRulePack(
  id: number | string,
  patch: Partial<Omit<WritingRulePack, 'id' | 'createdAt'>>
): Promise<void> {
  await db.writingRulePacks.update(asNumberId(id), {
    ...patch,
    updatedAt: nowIso()
  })
}

export async function deleteWritingRulePack(id: number | string): Promise<void> {
  const packId = asNumberId(id)
  await db.transaction('rw', [db.writingRulePacks, db.writingRules, db.voiceExamples], async () => {
    await db.writingRules.where('packId').equals(packId).delete()
    await db.voiceExamples.where('packId').equals(packId).delete()
    await db.writingRulePacks.delete(packId)
  })
}

// ---------- Rules ----------

export interface ListRulesFilter {
  includeDisabled?: boolean
}

export async function createWritingRule(
  input: Omit<WritingRule, 'id' | 'createdAt' | 'updatedAt'> & {
    createdAt?: string
    updatedAt?: string
  }
): Promise<number> {
  const ts = nowIso()
  const row: Omit<WritingRule, 'id'> = {
    packId: asNumberId(input.packId),
    kind: input.kind,
    mode: input.mode,
    severity: input.severity,
    enabled: input.enabled !== false,
    key: input.key,
    label: input.label,
    rationale: input.rationale ?? '',
    instruction: input.instruction ?? '',
    examples: Array.isArray(input.examples) ? input.examples : [],
    checkConfig: input.checkConfig ?? {},
    provenance: input.provenance ?? null,
    createdAt: input.createdAt ?? ts,
    updatedAt: input.updatedAt ?? ts
  }
  return (await db.writingRules.add(row)) as number
}

export async function listWritingRulesByPack(
  packId: number | string,
  filter: ListRulesFilter = {}
): Promise<WritingRuleRow[]> {
  let rows = (await db.writingRules
    .where('packId')
    .equals(asNumberId(packId))
    .toArray()) as WritingRuleRow[]
  if (!filter.includeDisabled) rows = rows.filter((r) => r.enabled !== false)
  rows.sort((a, b) => a.key.localeCompare(b.key))
  return rows
}

export async function updateWritingRule(
  id: number | string,
  patch: Partial<Omit<WritingRule, 'id' | 'createdAt' | 'packId'>>
): Promise<void> {
  await db.writingRules.update(asNumberId(id), { ...patch, updatedAt: nowIso() })
}

export async function deleteWritingRule(id: number | string): Promise<void> {
  await db.writingRules.delete(asNumberId(id))
}

// ---------- Voice examples ----------

export interface ListVoiceExamplesFilter {
  projectId?: string | number | null
  packId?: number | string | null
  scope?: VoiceExample['scope']
  includeDisabled?: boolean
}

export async function createVoiceExample(
  input: Omit<VoiceExample, 'id' | 'createdAt' | 'updatedAt'> & {
    createdAt?: string
    updatedAt?: string
  }
): Promise<number> {
  const ts = nowIso()
  const row: Omit<VoiceExample, 'id'> = {
    packId: input.packId == null ? null : asNumberId(input.packId),
    projectId: input.projectId ?? null,
    styleAssetId: input.styleAssetId ?? null,
    scope: input.scope,
    label: input.label,
    text: input.text,
    rationale: input.rationale ?? '',
    enabled: input.enabled !== false,
    budgetTokens: typeof input.budgetTokens === 'number' ? input.budgetTokens : null,
    provenance: input.provenance ?? null,
    createdAt: input.createdAt ?? ts,
    updatedAt: input.updatedAt ?? ts
  }
  return (await db.voiceExamples.add(row)) as number
}

export async function listVoiceExamples(
  filter: ListVoiceExamplesFilter = {}
): Promise<VoiceExampleRow[]> {
  let rows: VoiceExampleRow[]
  if (filter.packId != null) {
    rows = (await db.voiceExamples
      .where('packId')
      .equals(asNumberId(filter.packId))
      .toArray()) as VoiceExampleRow[]
  } else if (filter.projectId != null) {
    const projectRows = (await db.voiceExamples
      .where('projectId')
      .equals(filter.projectId)
      .toArray()) as VoiceExampleRow[]
    const globalRows = (await db.voiceExamples
      .where('scope')
      .equals('global')
      .toArray()) as VoiceExampleRow[]
    const byId = new Map<number, VoiceExampleRow>()
    for (const r of [...globalRows, ...projectRows]) byId.set(r.id, r)
    rows = [...byId.values()]
  } else if (filter.scope) {
    rows = (await db.voiceExamples
      .where('scope')
      .equals(filter.scope)
      .toArray()) as VoiceExampleRow[]
  } else {
    rows = (await db.voiceExamples.toArray()) as VoiceExampleRow[]
  }

  if (filter.projectId != null && filter.packId == null) {
    rows = rows.filter((r) => r.projectId === filter.projectId || r.scope === 'global')
  }
  if (filter.scope) rows = rows.filter((r) => r.scope === filter.scope)
  if (!filter.includeDisabled) rows = rows.filter((r) => r.enabled !== false)
  rows.sort((a, b) => a.label.localeCompare(b.label))
  return rows
}

export async function updateVoiceExample(
  id: number | string,
  patch: Partial<Omit<VoiceExample, 'id' | 'createdAt'>>
): Promise<void> {
  await db.voiceExamples.update(asNumberId(id), { ...patch, updatedAt: nowIso() })
}

export async function deleteVoiceExample(id: number | string): Promise<void> {
  await db.voiceExamples.delete(asNumberId(id))
}
