import { db } from './db-core'
import type { VoiceEvalRunRecord } from './voiceEvalHarness'
import { validateVoiceEvalRecord } from './voiceEvalOperator'

export interface StoredVoiceEvalRecord extends VoiceEvalRunRecord {
  projectId?: string | number | null
  savedAt?: string
}

/**
 * Durable local voice-eval records (Dexie v63, local-only).
 *
 * Records are complete reproducible artifacts: fixtures, revisions,
 * model/settings, outputs, deterministic findings, unknowns and optional
 * de-identified human judgments. Unknown metadata stays null/explicit. The
 * record id is the table key and `.add` keeps records append-only by id.
 */
export async function saveVoiceEvalRecord(
  record: VoiceEvalRunRecord,
  projectId?: string | number | null
): Promise<string> {
  const valid = validateVoiceEvalRecord(record)
  const row = {
    ...valid,
    projectId: projectId ?? null,
    savedAt: new Date().toISOString()
  }
  await db.voiceEvalRecords.add(row)
  return valid.id
}

export async function getVoiceEvalRecord(id: string): Promise<StoredVoiceEvalRecord | undefined> {
  const row = await db.voiceEvalRecords.get(id)
  return row as StoredVoiceEvalRecord | undefined
}

export async function listVoiceEvalRecords(
  projectId?: string | number | null
): Promise<StoredVoiceEvalRecord[]> {
  const rows: StoredVoiceEvalRecord[] =
    projectId != null
      ? await db.voiceEvalRecords.where('projectId').equals(projectId).toArray()
      : await db.voiceEvalRecords.toArray()
  return rows.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
}
