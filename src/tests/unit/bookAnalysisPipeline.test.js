import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockAiGenerateJson = vi.fn()
const mockAiChoice = vi.fn(async () => null)

vi.mock('@/composables/useAiService', () => ({
  aiGenerateJson: (...args) => mockAiGenerateJson(...args),
  aiChoiceProbabilities: (...args) => mockAiChoice(...args)
}))
vi.mock('@/config/ai', () => ({
  FEATURES: { WORLDBUILDING: 'worldbuilding', STORY_GENERATION: 'story_generation' }
}))
vi.mock('@/services/providerGate', () => ({
  awaitForegroundIdle: vi.fn(async () => {})
}))
vi.mock('@/services/db-projects', () => ({
  getProject: vi.fn(async () => ({ name: 'Test Book', description: 'A test.' })),
  updateProject: vi.fn(async () => {})
}))
vi.mock('@/stores/manuscriptStore', () => ({
  useManuscriptStore: () => ({
    sortedSections: [{ id: 's1', title: 'Chapter 1', volumeId: null }],
    subsectionsBySection: {
      s1: [{ id: 'sub1', title: 'The Barn', content: '<p>Ethan searched the barn.</p>' }]
    },
    getFullText: () => 'Ethan searched the barn.'
  })
}))
vi.mock('@/stores/storyBibleStore', () => ({
  useStoryBibleStore: () => ({
    characters: [],
    locations: [],
    plotThreads: [],
    loadAll: vi.fn(async () => {}),
    updateCharacterData: vi.fn(async () => {}),
    setVoiceProfile: vi.fn(async () => {})
  })
}))
vi.mock('@/composables/generation/writing/bibleSync', () => ({
  syncChapterToBible: vi.fn(async () => ({ edgesWritten: 0, entitiesCreated: 0 }))
}))
vi.mock('@/composables/useChapterGenerationSync', () => ({
  useChapterGenerationSync: () => ({})
}))
vi.mock('@/services/generation/sceneAnalysis', () => ({
  writeSceneAnalysis: vi.fn(async () => ({ errors: [] }))
}))
vi.mock('@/services/generation/digestContext', () => ({
  rollupProjectDigests: vi.fn(async () => {})
}))
vi.mock('@/services/generation/voiceAnalyzer', () => ({
  analyzeVoiceProfile: vi.fn(() => null)
}))
vi.mock('@/services/storyVectorIndex', () => ({
  indexProject: vi.fn(async () => {})
}))

const { db } = await import('@/services/db-core')
const { useBookAnalysis } = await import('@/composables/useBookAnalysis')

describe('useBookAnalysis evidence pipeline (P3.2)', () => {
  beforeEach(async () => {
    await db.open()
    await Promise.all([
      db.analysisQueue.clear(),
      db.analysisRuns.clear(),
      db.analysisFindings.clear(),
      db.sections.clear(),
      db.subsections.clear()
    ])
    const now = new Date().toISOString()
    await db.sections.add({
      id: 's1',
      projectId: 'p1',
      title: 'Chapter 1',
      order: 0,
      createdAt: now,
      updatedAt: now
    })
    await db.subsections.add({
      id: 'sub1',
      projectId: 'p1',
      sectionId: 's1',
      title: 'The Barn',
      order: 0,
      content: '<p>Ethan searched the barn.</p>',
      createdAt: now,
      updatedAt: now
    })
    mockAiGenerateJson.mockReset()
    mockAiChoice.mockReset()
    mockAiChoice.mockResolvedValue(null)
    mockAiGenerateJson.mockImplementation(async (_prompt, _system, opts = {}) => {
      if (opts.schemaName === 'scene_reading') {
        return {
          summary: 'Ethan searches the barn.',
          pov: 'Ethan',
          location: 'Barn',
          characters: [{ name: 'Ethan', role: 'protagonist', description: 'searching' }],
          places: [{ name: 'Barn', type: 'building', description: 'cold' }],
          keyFacts: ['The map is cold.'],
          relationships: []
        }
      }
      if (opts.schemaName === 'story_profile') {
        return {
          premise: 'A search.',
          genre: 'Mystery',
          tone: 'Tense',
          centralConflict: 'The map',
          themes: ['search']
        }
      }
      return {}
    })
  })

  it('keeps existing analysis outputs and records evidence findings + run artifacts', async () => {
    const result = await useBookAnalysis().run('p1')
    expect(result).toMatchObject({
      scenes: 1,
      characters: 0,
      locations: 0,
      edges: 0
    })
    expect(result.findings).toBeGreaterThanOrEqual(3)

    const runs = await db.analysisRuns.where('projectId').equals('p1').toArray()
    expect(runs).toHaveLength(1)
    expect(runs[0].kind).toBe('book_analysis')
    expect(runs[0].status).toBe('completed')
    expect(runs[0].summary?.findings).toBe(result.findings)

    const findings = await db.analysisFindings.where('projectId').equals('p1').toArray()
    expect(findings.length).toBe(result.findings)
    const where = (kind) => findings.filter((f) => f.kind === kind)
    expect(where('book_analysis_character')[0].evidenceStatus).toBe('resolved')
    expect(where('book_analysis_place')[0].evidenceStatus).toBe('resolved')
    expect(where('book_analysis_key_fact')[0].evidenceStatus).toBe('inferred')
    expect(findings.every((f) => f.runId === runs[0].runId)).toBe(true)
  })
})
