import { describe, it, expect, vi } from 'vitest'

const { workerOptions } = vi.hoisted(() => ({ workerOptions: { workerSrc: '' } }))

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: workerOptions,
  getDocument: vi.fn()
}))

import '@/services/pdfExtractorService'

describe('pdfExtractorService offline worker', () => {
  it('uses a bundled local pdf.js worker instead of a CDN URL', () => {
    expect(workerOptions.workerSrc).toBeTruthy()
    expect(workerOptions.workerSrc).not.toMatch(/^https?:\/\//i)
    expect(workerOptions.workerSrc).toContain('pdf.worker')
  })
})
