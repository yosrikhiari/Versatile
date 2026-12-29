import { db } from './db-core'
import { hashContent } from './generation/sceneDigest'

/**
 * KB source storage adapter (P4.1/P4.2).
 *
 * Original source blobs prefer OPFS when the browser exposes
 * `navigator.storage.getDirectory()`, and fall back to an IDB Blob on the
 * document row. Chunk text and embeddings stay in Dexie, so no indexed column
 * carries a large binary.
 */

export type KnowledgeStorageBackend = 'opfs' | 'idb' | 'external-ref'

export interface KnowledgeSourceDocument {
  id?: string | number
  projectId?: string | number
  storageBackend?: string
  text?: string
  sourceBlob?: Blob
  sourceText?: string
  [key: string]: unknown
}

export interface StoredKnowledgeSource {
  storageBackend: KnowledgeStorageBackend
  blobSize: number
  checksum: string
}

export interface KnowledgeStorageDiagnostics {
  opfsAvailable: boolean
  quota?: number
  usage?: number
}

interface OpfsWritableLike {
  write(data: string): Promise<void>
  close(): Promise<void>
}

interface OpfsFileHandleLike {
  createWritable?: () => Promise<OpfsWritableLike>
  getFile?: () => Promise<Blob>
}

interface OpfsDirectoryHandleLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandleLike>
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>
  removeEntry(name: string): Promise<void>
}

interface StorageLike {
  getDirectory?: () => Promise<OpfsDirectoryHandleLike>
  estimate?: () => Promise<{ quota?: number; usage?: number }>
}

const ROOT_DIR = 'versatile-kb'

function navigatorStorage(): StorageLike | null {
  if (typeof navigator === 'undefined') return null
  const nav = navigator as unknown as { storage?: StorageLike }
  return nav?.storage ?? null
}

export function isQuotaError(err: unknown): boolean {
  const e = err as { name?: string; message?: string; code?: number } | null
  if (!e) return false
  return (
    e.name === 'QuotaExceededError' ||
    e.code === 22 ||
    /quota|storage full|disk full/i.test(String(e.message || ''))
  )
}

export function quotaActionMessage(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err || 'unknown error')
  return (
    `Storage quota exceeded while saving this source (${detail}). ` +
    'Remove or archive documents, or free browser storage space, then retry.'
  )
}

async function opfsRoot(): Promise<OpfsDirectoryHandleLike | null> {
  try {
    const storage = navigatorStorage()
    if (!storage || typeof storage.getDirectory !== 'function') return null
    const root = await storage.getDirectory()
    if (!root || typeof root.getDirectoryHandle !== 'function') return null
    return root
  } catch {
    return null
  }
}

async function opfsFileHandle(
  projectId: string | number,
  documentId: string | number,
  create: boolean
): Promise<OpfsFileHandleLike | null> {
  const root = await opfsRoot()
  if (!root) return null
  try {
    const kbDir = await root.getDirectoryHandle(ROOT_DIR, { create })
    const projectDir = await kbDir.getDirectoryHandle(String(projectId), { create })
    return await projectDir.getFileHandle(`${String(documentId)}.txt`, { create })
  } catch {
    return null
  }
}

export async function storeKnowledgeSource({
  projectId,
  documentId,
  text
}: {
  projectId: string | number
  documentId: string | number
  text: string
}): Promise<StoredKnowledgeSource> {
  const blobSize = new Blob([text]).size
  const checksum = hashContent(text)

  const handle = await opfsFileHandle(projectId, documentId, true)
  if (handle && typeof handle.createWritable === 'function') {
    try {
      const writable = await handle.createWritable()
      await writable.write(text)
      await writable.close()
      return { storageBackend: 'opfs', blobSize, checksum }
    } catch {
      // Fall through to the IDB blob fallback below.
    }
  }

  try {
    await db.researchDocuments.update(documentId, {
      sourceBlob: new Blob([text]),
      sourceText: text
    })
  } catch (err) {
    if (isQuotaError(err)) throw new Error(quotaActionMessage(err))
    throw err
  }
  return { storageBackend: 'idb', blobSize, checksum }
}

export async function readKnowledgeSource(document: KnowledgeSourceDocument): Promise<string> {
  if (!document) return ''
  if (document.storageBackend === 'opfs' && document.id != null) {
    const handle = await opfsFileHandle(document.projectId ?? '', document.id, false)
    if (handle && typeof handle.getFile === 'function') {
      try {
        const file = await handle.getFile()
        const text = await file.text()
        if (typeof text === 'string') return text
      } catch {
        // Fall through to text / blob fallback.
      }
    }
  }
  if (typeof document.text === 'string' && document.text) return document.text
  const blob = document.sourceBlob
  if (blob && typeof blob.text === 'function') {
    try {
      const text = await blob.text()
      if (typeof text === 'string' && text) return text
    } catch {
      // Fall through to the compatibility text copy.
    }
  }
  if (typeof document.sourceText === 'string' && document.sourceText) return document.sourceText
  return ''
}

export async function removeKnowledgeSource(document: KnowledgeSourceDocument): Promise<void> {
  if (document?.storageBackend === 'opfs' && document.id != null) {
    try {
      const root = await opfsRoot()
      if (root) {
        const kbDir = await root.getDirectoryHandle(ROOT_DIR, { create: false })
        const projectDir = await kbDir.getDirectoryHandle(String(document.projectId ?? ''), {
          create: false
        })
        if (typeof projectDir.removeEntry === 'function') {
          await projectDir.removeEntry(`${String(document.id)}.txt`)
        }
      }
    } catch {
      // Best-effort cleanup.
    }
  }
}

export async function storageDiagnostics(): Promise<KnowledgeStorageDiagnostics> {
  const opfsAvailable = (await opfsRoot()) != null
  let quota: number | undefined
  let usage: number | undefined
  try {
    const storage = navigatorStorage()
    if (storage && typeof storage.estimate === 'function') {
      const estimate = await storage.estimate()
      quota = typeof estimate?.quota === 'number' ? estimate.quota : undefined
      usage = typeof estimate?.usage === 'number' ? estimate.usage : undefined
    }
  } catch {
    // Estimate is advisory only.
  }
  return { opfsAvailable, quota, usage }
}
