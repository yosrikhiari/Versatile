import { ref, computed } from 'vue'
import {
  listWritingRulePacks,
  listWritingRulesByPack,
  listVoiceExamples
} from '../services/db-writing-rules'
import {
  compileRuleSet,
  previewRuleSet,
  DEFAULT_MAX_VOICE_TOKENS
} from '../services/writingRuleCompiler'
import type { CompiledRuleSet, RulePreviewResult, WritingRule } from '../types/writingQuality'

export function useWritingRulePreview() {
  const loading = ref(false)
  const error = ref<string | null>(null)
  const preview = ref<RulePreviewResult | null>(null)
  const compiled = ref<CompiledRuleSet | null>(null)
  const lastRunAt = ref<string | null>(null)
  const sampleText = ref('')

  const hasRules = computed(() => (compiled.value?.rules.length ?? 0) > 0)
  const hasFindings = computed(
    () =>
      (preview.value?.deterministicFindings.length ?? 0) +
        (preview.value?.advisoryFindings.length ?? 0) +
        (preview.value?.unknownFindings.length ?? 0) >
      0
  )

  async function runPreview(projectId: string | number | null | undefined, text: string) {
    loading.value = true
    error.value = null
    try {
      const pid = projectId ?? null
      const [packs, examples] = await Promise.all([
        listWritingRulePacks({ projectId: pid }),
        listVoiceExamples({ projectId: pid })
      ])
      const ruleLists = await Promise.all(
        packs.map((p) => listWritingRulesByPack(p.id, { includeDisabled: false }))
      )
      const rules = ruleLists.flat() as WritingRule[]
      const nextCompiled = compileRuleSet({
        packs,
        rules,
        examples,
        maxVoiceTokens: DEFAULT_MAX_VOICE_TOKENS
      })
      compiled.value = nextCompiled
      preview.value = previewRuleSet(text || '', nextCompiled)
      lastRunAt.value = new Date().toISOString()
      sampleText.value = text || ''
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to preview writing rules'
      preview.value = null
      compiled.value = null
    } finally {
      loading.value = false
    }
  }

  function reset() {
    preview.value = null
    compiled.value = null
    error.value = null
    lastRunAt.value = null
    sampleText.value = ''
  }

  return {
    loading,
    error,
    preview,
    compiled,
    lastRunAt,
    sampleText,
    hasRules,
    hasFindings,
    runPreview,
    reset
  }
}
