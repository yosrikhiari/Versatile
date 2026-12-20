import { ref } from 'vue'
import type { WritingRule, WritingRulePack, VoiceExample } from '../types/writingQuality'
import {
  listWritingRulePacks,
  createWritingRulePack,
  updateWritingRulePack,
  deleteWritingRulePack,
  listWritingRulesByPack,
  createWritingRule,
  updateWritingRule,
  deleteWritingRule,
  listVoiceExamples,
  createVoiceExample,
  updateVoiceExample,
  deleteVoiceExample
} from '../services/db-writing-rules'

export function useWritingRulePacks() {
  const loading = ref(false)
  const error = ref<string | null>(null)
  const packs = ref<WritingRulePack[]>([])
  const rules = ref<WritingRule[]>([])
  const examples = ref<VoiceExample[]>([])
  const selectedPackId = ref<number | null>(null)

  /** Runs a mutation, translating any thrown error into `error` state. */
  async function withError<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
      error.value = null
      return await fn()
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Writing rules operation failed'
      return undefined
    }
  }

  async function load(projectId: string | number | null | undefined) {
    loading.value = true
    error.value = null
    try {
      packs.value = await listWritingRulePacks({
        projectId: projectId ?? null,
        includeDisabled: true
      })
      if (selectedPackId.value == null || !packs.value.some((p) => p.id === selectedPackId.value)) {
        selectedPackId.value = (packs.value[0]?.id as number | undefined) ?? null
      }
      await loadDetails(projectId)
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to load writing rules'
    } finally {
      loading.value = false
    }
  }

  async function loadDetails(projectId: string | number | null | undefined) {
    if (selectedPackId.value == null) {
      rules.value = []
      examples.value = await listVoiceExamples({
        projectId: projectId ?? null,
        includeDisabled: true
      })
      return
    }
    const [nextRules, nextExamples] = await Promise.all([
      listWritingRulesByPack(selectedPackId.value, { includeDisabled: true }),
      listVoiceExamples({ projectId: projectId ?? null, includeDisabled: true })
    ])
    rules.value = nextRules
    examples.value = nextExamples
  }

  async function selectPack(projectId: string | number | null | undefined, packId: number | null) {
    selectedPackId.value = packId
    await loadDetails(projectId)
  }

  async function createPack(
    projectId: string | number | null | undefined,
    input: { name: string; scope?: WritingRulePack['scope']; precedence?: number }
  ) {
    return withError(async () => {
      const id = await createWritingRulePack({
        name: input.name,
        description: '',
        scope: input.scope ?? 'project',
        projectId: projectId ?? null,
        styleAssetId: null,
        enabled: true,
        precedence: input.precedence ?? 0,
        version: 1,
        provenance: null
      })
      selectedPackId.value = id
      await load(projectId)
      return id
    })
  }

  async function togglePack(
    projectId: string | number | null | undefined,
    packId: number,
    enabled: boolean
  ) {
    return withError(async () => {
      await updateWritingRulePack(packId, { enabled })
      await load(projectId)
    })
  }

  async function removePack(projectId: string | number | null | undefined, packId: number) {
    return withError(async () => {
      await deleteWritingRulePack(packId)
      if (selectedPackId.value === packId) selectedPackId.value = null
      await load(projectId)
    })
  }

  async function createRule(
    projectId: string | number | null | undefined,
    input: Partial<WritingRule> & { key: string; label: string }
  ) {
    return withError(async () => {
      if (selectedPackId.value == null) throw new Error('Select a pack first')
      await createWritingRule({
        packId: selectedPackId.value,
        kind: input.kind ?? 'expression_constraint',
        mode: input.mode ?? 'deterministic',
        severity: input.severity ?? 'warn',
        enabled: input.enabled !== false,
        key: input.key,
        label: input.label,
        rationale: input.rationale ?? '',
        instruction: input.instruction ?? '',
        examples: input.examples ?? [],
        checkConfig: input.checkConfig ?? {},
        provenance: input.provenance ?? null
      })
      await loadDetails(projectId)
    })
  }

  async function toggleRule(ruleId: number, enabled: boolean, projectId?: string | number | null) {
    return withError(async () => {
      await updateWritingRule(ruleId, { enabled })
      await loadDetails(projectId)
    })
  }

  async function saveRule(
    ruleId: number,
    patch: Partial<Omit<WritingRule, 'id' | 'createdAt' | 'packId'>>,
    projectId?: string | number | null
  ) {
    return withError(async () => {
      await updateWritingRule(ruleId, patch)
      await loadDetails(projectId)
    })
  }

  async function removeRule(ruleId: number, projectId?: string | number | null) {
    return withError(async () => {
      await deleteWritingRule(ruleId)
      await loadDetails(projectId)
    })
  }

  async function createExample(
    projectId: string | number | null | undefined,
    input: { label: string; text: string; scope?: VoiceExample['scope'] }
  ) {
    return withError(async () => {
      await createVoiceExample({
        packId: selectedPackId.value,
        projectId: projectId ?? null,
        styleAssetId: null,
        scope: input.scope ?? 'project',
        label: input.label,
        text: input.text,
        rationale: '',
        enabled: true,
        budgetTokens: null,
        provenance: null
      })
      await loadDetails(projectId)
    })
  }

  async function toggleExample(
    exampleId: number,
    enabled: boolean,
    projectId?: string | number | null
  ) {
    return withError(async () => {
      await updateVoiceExample(exampleId, { enabled })
      await loadDetails(projectId)
    })
  }

  async function removeExample(exampleId: number, projectId?: string | number | null) {
    return withError(async () => {
      await deleteVoiceExample(exampleId)
      await loadDetails(projectId)
    })
  }

  return {
    loading,
    error,
    packs,
    rules,
    examples,
    selectedPackId,
    load,
    selectPack,
    createPack,
    togglePack,
    removePack,
    createRule,
    toggleRule,
    saveRule,
    removeRule,
    createExample,
    toggleExample,
    removeExample
  }
}
