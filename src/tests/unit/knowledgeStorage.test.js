import 'fake-indexeddb/auto'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { db } from '@/services/db-core'
import {
  readKnowledgeSource,
  removeKnowledgeSource,
  storageDiagnostics,
  storeKnowledgeSource
} from '@/services/knowledgeStorage'

function fakeOpfs() {
  const files = new Map()
  const dir = (prefix) => ({
    async getDirectoryHandle(name) {
      return dir(`${prefix}${name}/`)
    },
    async getFileHandle(name) {
      const key = `${prefix}${name}`
      return {
        async createWritable() {
          let content = ''
          return {
            async write(data) {
              content += String(data)
            },
            async close() {
              files.set(key, content)
            }
          }
        },
        async getFile() {
          const text = files.get(key) ?? ''
          return {
            async text() {
              return text
            }
          }
        }
      }
    },
    async removeEntry(name) {
      files.delete(`${prefix}${name}`)
    }
  })
  return { root: dir(''), files }
}

const originalStorage = Object.getOwnPropertyDescriptor(navigator, 'storage')

afterEach(() => {
  vi.restoreAllMocks()
  if (originalStorage) Object.defineProperty(navigator, 'storage', originalStorage)
  else {
    try {
      delete navigator.storage
    } catch {
      /* ignore */
    }
  }
})

describe('knowledgeStorage adapter (P4.1/P4.2)', () => {
  it('stores and reads source text through OPFS when available', async () => {
    const opfs = fakeOpfs()
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        async getDirectory() {
          return opfs.root
        },
        async estimate() {
          return { quota: 1000000, usage: 1234 }
        }
      }
    })
    const stored = await storeKnowledgeSource({
      projectId: 'p1',
      documentId: 7,
      text: 'Harbour tariffs were paid in salt.'
    })
    expect(stored.storageBackend).toBe('opfs')
    expect(stored.blobSize).toBeGreaterThan(0)
    expect(stored.checksum).toBeTruthy()
    expect(opfs.files.get('versatile-kb/p1/7.txt')).toContain('Harbour tariffs')
    const text = await readKnowledgeSource({
      id: 7,
      projectId: 'p1',
      storageBackend: 'opfs'
    })
    expect(text).toBe('Harbour tariffs were paid in salt.')
    const diag = await storageDiagnostics()
    expect(diag).toMatchObject({ opfsAvailable: true, quota: 1000000, usage: 1234 })

    await removeKnowledgeSource({ id: 7, projectId: 'p1', storageBackend: 'opfs' })
    expect(opfs.files.has('versatile-kb/p1/7.txt')).toBe(false)
  })

  it('falls back to an IDB Blob when OPFS is unavailable', async () => {
    Object.defineProperty(navigator, 'storage', { configurable: true, value: undefined })
    await db.open()
    await db.researchDocuments.clear()
    const id = await db.researchDocuments.add({
      projectId: 'p1',
      fileName: 'notes.txt',
      fileType: 'txt',
      text: ''
    })
    const stored = await storeKnowledgeSource({
      projectId: 'p1',
      documentId: id,
      text: 'Fallback source text.'
    })
    expect(stored.storageBackend).toBe('idb')
    const doc = await db.researchDocuments.get(id)
    expect(doc.text).toBe('')
    expect(doc.sourceBlob).toBeTruthy()
    expect(await readKnowledgeSource(doc)).toBe('Fallback source text.')
  })

  it('surfaces quota errors with an actionable message', async () => {
    Object.defineProperty(navigator, 'storage', { configurable: true, value: undefined })
    await db.open()
    const spy = vi
      .spyOn(db.researchDocuments, 'update')
      .mockRejectedValueOnce(new DOMException('quota exceeded', 'QuotaExceededError'))
    await expect(
      storeKnowledgeSource({ projectId: 'p1', documentId: 1, text: 'too big' })
    ).rejects.toThrow(/quota.*remove or archive|remove or archive/i)
    spy.mockRestore()
  })
})
