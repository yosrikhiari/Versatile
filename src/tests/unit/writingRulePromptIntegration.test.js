import { describe, it, expect, vi, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

/**
 * P2.5 wiring: the writer and critic forward the `writingRulesEnabled` flag to
 * `loadCompiledWritingRules` and inject the returned prompt block. The service
 * itself (block built when enabled, empty when disabled) is covered by
 * `writingRuleContext.test.js`; these tests pin the injection point.
 */

const PROMPT_BLOCK = 'WRITING RULES (warn-first):\n1. Avoid vague summary phrasing.'

const mockAiGenerate = vi.fn()
const mockAiStream = vi.fn()
const mockAiGenerateJson = vi.fn()

vi.mock('@/composables/useAiService', () => ({
  aiGenerate: (...a) => mockAiGenerate(...a),
  aiStream: (...a) => mockAiStream(...a),
  aiGenerateJson: (...a) => mockAiGenerateJson(...a)
}))

vi.mock('@/config/ai', () => ({
  FEATURES: { STORY_GENERATION: 'story_generation' },
  PROVIDERS: { OLLAMA: 'ollama' },
  PROVIDER_DEFAULT: 'ollama',
  FEATURE_DEFAULTS: {},
  EMBEDDING_DEFAULTS: { provider: 'ollama', model: 'nomic-embed-text', threshold: 0.7 }
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: () => ({
    activeWorkspaceType: 'creative',
    currentProjectId: 'p1',
    getActivePrompts: vi.fn(() => ({ writer: 'You are a writer.', critic: 'You are a critic.' })),
    promptOverrides: { writer: '', critic: '', revisor: '', director: '' }
  })
}))

vi.mock('@/config/documentPrompts', () => ({
  DOCUMENT_PROMPTS: {
    creative: { writer: 'You are a writer.' },
    academic: { writer: 'You are an academic writer.' }
  }
}))

vi.mock('@/services/writingRuleContext', () => ({
  loadCompiledWritingRules: vi.fn(),
  buildWritingRulePromptBlock: vi.fn()
}))

import { loadCompiledWritingRules } from '@/services/writingRuleContext'
import { useSettingsStore } from '@/stores/settingsStore'

const baseSceneBrief = {
  sceneNumber: 1,
  title: 'The Beginning',
  emotionalGoal: 'Hope',
  whatChanges: 'Hero starts journey',
  charactersPresent: ['John'],
  characterWants: { John: 'Find purpose' },
  setup: 'Establishes world',
  payoff: 'none',
  sensoryAnchor: 'Dawn light',
  tension: 'medium',
  pacing: 'slow',
  estimatedWords: 500
}
const defaultArc = {
  premise: 'Test story',
  genre: 'Fantasy',
  tone: 'Dark',
  centralConflict: 'Good vs Evil'
}
const metadata = {
  summary: 'John reaches the forest.',
  usedEntities: { characterNames: ['John'], locationNames: ['Forest'], plotThreadTitles: [] },
  newEntities: { characters: [], locations: [], plotThreads: [] },
  networkEvents: [],
  keyFacts: []
}
const longEnoughProse = Array.from({ length: 520 }, (_, i) => `word${i}`).join(' ')

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  mockAiGenerate.mockResolvedValue(longEnoughProse)
  mockAiGenerateJson.mockResolvedValue({ ...metadata })
  useSettingsStore().setWritingRulesEnabled(false)
  loadCompiledWritingRules.mockImplementation(async ({ enabled }) => ({
    enabled,
    compiled: {},
    promptBlock: enabled ? PROMPT_BLOCK : ''
  }))
})

describe('writer writing-rule block injection (P2.5)', () => {
  it('forwards the flag and injects the block when enabled', async () => {
    useSettingsStore().setWritingRulesEnabled(true)
    const { useStoryWriter } = await import('@/composables/useStoryWriter')
    const { writeSceneStructured } = useStoryWriter()

    await writeSceneStructured({ sceneBrief: baseSceneBrief, storyArc: defaultArc })

    expect(loadCompiledWritingRules).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p1', enabled: true })
    )
    // writeSceneStructured calls aiGenerate(userPrompt, systemPrompt, opts).
    const systemPrompt = mockAiGenerate.mock.calls[0][1]
    expect(systemPrompt).toContain(PROMPT_BLOCK)
  })

  it('omits the block when disabled', async () => {
    useSettingsStore().setWritingRulesEnabled(false)
    const { useStoryWriter } = await import('@/composables/useStoryWriter')
    const { writeSceneStructured } = useStoryWriter()

    await writeSceneStructured({ sceneBrief: baseSceneBrief, storyArc: defaultArc })

    expect(loadCompiledWritingRules).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false })
    )
    const systemPrompt = mockAiGenerate.mock.calls[0][1]
    expect(systemPrompt).not.toContain('WRITING RULES')
  })
})

describe('critic writing-rule block injection (P2.5)', () => {
  beforeEach(() => {
    localStorage.setItem('versatile_critic_focused', 'false')
    // Combined critic shape: a single structured call, no dimensionScores needed.
    mockAiGenerateJson.mockResolvedValue({ score: 8, issues: [], strengths: [] })
  })

  async function evaluate() {
    const { useStoryCritic } = await import('@/composables/useStoryCritic')
    const critic = useStoryCritic()
    await critic.evaluateScene({
      draft: 'Scene text.',
      sceneBrief: {
        title: 'T',
        emotionalGoal: 'G',
        charactersPresent: ['A'],
        payoff: 'P',
        tension: 'm'
      },
      storyBible: 'Bible',
      chapterLog: ''
    })
    // The combined critic issues one structured call; its prompt is arg[0].
    return mockAiGenerateJson.mock.calls[0][0]
  }

  it('injects the block when enabled', async () => {
    useSettingsStore().setWritingRulesEnabled(true)
    const prompt = await evaluate()
    expect(loadCompiledWritingRules).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true })
    )
    expect(prompt).toContain(PROMPT_BLOCK)
  })

  it('omits the block when disabled', async () => {
    useSettingsStore().setWritingRulesEnabled(false)
    const prompt = await evaluate()
    expect(loadCompiledWritingRules).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false })
    )
    expect(prompt).not.toContain('WRITING RULES')
  })
})
