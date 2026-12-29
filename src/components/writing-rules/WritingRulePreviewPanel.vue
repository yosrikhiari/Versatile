<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import BasePanelHeader from '../ui/BasePanelHeader.vue'
import BaseSection from '../ui/BaseSection.vue'
import BaseField from '../ui/BaseField.vue'
import BaseButton from '../ui/BaseButton.vue'
import BaseAlert from '../ui/BaseAlert.vue'
import BaseChip from '../ui/BaseChip.vue'
import BaseSpinner from '../ui/BaseSpinner.vue'
import BaseSwitch from '../ui/BaseSwitch.vue'
import BaseSelect from '../ui/BaseSelect.vue'
import EmptyState from '../shared/EmptyState.vue'
import { useProjectStore } from '../../stores/projectStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useWritingRulePreview } from '../../composables/useWritingRulePreview'
import { useWritingRulePacks } from '../../composables/useWritingRulePacks'
import type {
  RuleScope,
  VoiceExample,
  WritingRule,
  WritingRulePack
} from '../../types/writingQuality'

defineEmits(['close'])

const projectStore = useProjectStore()
const settingsStore = useSettingsStore()
const projectId = computed(() => projectStore.currentProjectId)
const writingRulesEnabled = computed({
  get: () => settingsStore.writingRulesEnabled,
  set: (v: boolean) => settingsStore.setWritingRulesEnabled(v)
})

const sampleText = ref(
  'Somehow everything worked out. In other words, what this means is that the problem was solved.'
)
const { loading, error, preview, compiled, lastRunAt, hasRules, hasFindings, runPreview, reset } =
  useWritingRulePreview()

const packsMgr = useWritingRulePacks()
const newPackName = ref('')
const newPackScope = ref<RuleScope>('project')
const newRuleKey = ref('')
const newRuleLabel = ref('')
const newRuleInstruction = ref('')
const newRulePattern = ref('')
const newRuleMode = ref<'deterministic' | 'llm_judge'>('deterministic')
const newRuleSeverity = ref<'info' | 'warn'>('warn')
const newExampleLabel = ref('')
const newExampleText = ref('')
const editingRuleId = ref<number | null>(null)
const editRuleLabel = ref('')
const editRuleInstruction = ref('')
const editRulePattern = ref('')
const newRuleFormEl = ref<HTMLElement | null>(null)
const newExampleFormEl = ref<HTMLElement | null>(null)

const scopeOptions = [
  { value: 'project', label: 'Project' },
  { value: 'style_asset', label: 'Style asset' },
  { value: 'global', label: 'Global' }
]
const modeOptions = [
  { value: 'deterministic', label: 'Deterministic' },
  { value: 'llm_judge', label: 'LLM judge (advisory)' }
]
const severityOptions = [
  { value: 'info', label: 'Info' },
  { value: 'warn', label: 'Warn' }
]

watch(
  projectId,
  async (id) => {
    reset()
    if (id != null) await packsMgr.load(id)
    else {
      packsMgr.packs.value = []
      packsMgr.rules.value = []
      packsMgr.examples.value = []
      packsMgr.selectedPackId.value = null
    }
  },
  { immediate: true }
)

const selectedPack = computed(
  () => packsMgr.packs.value.find((p) => p.id === packsMgr.selectedPackId.value) ?? null
)

function scopeLabel(scope: string): string {
  if (scope === 'style_asset') return 'style asset'
  return scope
}

async function onPreview() {
  await runPreview(projectId.value, sampleText.value)
}

async function onCreatePack() {
  if (!projectId.value || !newPackName.value.trim()) return
  await packsMgr.createPack(projectId.value, {
    name: newPackName.value.trim(),
    scope: newPackScope.value
  })
  newPackName.value = ''
}

async function onSelectPack(id: number) {
  await packsMgr.selectPack(projectId.value, id)
}

async function onTogglePack(pack: WritingRulePack) {
  if (pack.id == null) return
  await packsMgr.togglePack(projectId.value, pack.id, !pack.enabled)
}

async function onDeletePack(pack: WritingRulePack) {
  if (pack.id == null) return
  if (!confirm(`Delete rule pack "${pack.name}"?`)) return
  await packsMgr.removePack(projectId.value, pack.id)
}

async function onCreateRule() {
  if (!projectId.value || !newRuleKey.value.trim() || !newRuleLabel.value.trim()) return
  await packsMgr.createRule(projectId.value, {
    key: newRuleKey.value.trim(),
    label: newRuleLabel.value.trim(),
    instruction: newRuleInstruction.value.trim(),
    kind: 'expression_constraint',
    mode: newRuleMode.value,
    severity: newRuleSeverity.value,
    checkConfig: newRulePattern.value.trim()
      ? { pattern: newRulePattern.value.trim(), flags: 'i' }
      : {}
  })
  newRuleKey.value = ''
  newRuleLabel.value = ''
  newRuleInstruction.value = ''
  newRulePattern.value = ''
}

async function onToggleRule(rule: WritingRule) {
  if (rule.id == null) return
  await packsMgr.toggleRule(rule.id, !rule.enabled, projectId.value)
}

async function onDeleteRule(rule: WritingRule) {
  if (rule.id == null) return
  if (!confirm(`Delete rule "${rule.label || rule.key}"?`)) return
  await packsMgr.removeRule(rule.id, projectId.value)
}

function startEditRule(rule: WritingRule) {
  editingRuleId.value = rule.id ?? null
  editRuleLabel.value = rule.label || ''
  editRuleInstruction.value = rule.instruction || ''
  editRulePattern.value = rule.checkConfig?.pattern || ''
}

async function saveEditRule(rule: WritingRule) {
  if (rule.id == null) return
  const pattern = editRulePattern.value.trim()
  const nextConfig: Record<string, unknown> = { ...(rule.checkConfig || {}) }
  if (pattern) {
    nextConfig.pattern = pattern
    if (!nextConfig.flags) nextConfig.flags = 'i'
  } else {
    delete nextConfig.pattern
    delete nextConfig.flags
  }
  await packsMgr.saveRule(
    rule.id,
    {
      label: editRuleLabel.value.trim() || rule.label,
      instruction: editRuleInstruction.value.trim(),
      checkConfig: nextConfig
    },
    projectId.value
  )
  editingRuleId.value = null
}

async function onCreateExample() {
  if (!projectId.value || !newExampleLabel.value.trim() || !newExampleText.value.trim()) return
  await packsMgr.createExample(projectId.value, {
    label: newExampleLabel.value.trim(),
    text: newExampleText.value.trim(),
    scope: 'project'
  })
  newExampleLabel.value = ''
  newExampleText.value = ''
}

async function onToggleExample(ex: VoiceExample) {
  if (ex.id == null) return
  await packsMgr.toggleExample(ex.id, !ex.enabled, projectId.value)
}

async function onDeleteExample(ex: VoiceExample) {
  if (ex.id == null) return
  if (!confirm(`Delete voice example "${ex.label}"?`)) return
  await packsMgr.removeExample(ex.id, projectId.value)
}

function focusNewRuleForm() {
  newRuleFormEl.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

function focusNewExampleForm() {
  newExampleFormEl.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

function severityTone(severity: string): 'danger' | 'warning' | 'info' {
  if (severity === 'block') return 'danger'
  if (severity === 'warn') return 'warning'
  return 'info'
}
</script>

<template>
  <div class="flex min-h-full flex-col bg-bg-primary">
    <BasePanelHeader title="Writing rules" @close="$emit('close')">
      <template #description>
        Manage rule packs and preview checks. No manuscript writes.
      </template>
    </BasePanelHeader>

    <div class="flex-1 overflow-y-auto scrollbar-thin">
      <BaseSection
        first
        title="Generation setting"
        description="Warn-first. When off, generation ignores rule packs."
      >
        <BaseSwitch
          v-model="writingRulesEnabled"
          label="Enable writing rules in generation"
          description="When on, compiled rule constraints are injected into writer/critic prompts (warn-first). Preview works either way."
        />
      </BaseSection>

      <BaseSection
        title="Rule packs"
        description="Select active packs for this project. Enable or disable packs without deleting them."
      >
        <div class="flex flex-col gap-3">
          <div v-if="!projectId">
            <EmptyState
              icon="file-text"
              title="No project selected"
              description="Open a project to manage writing rule packs."
            />
          </div>
          <div
            v-else-if="packsMgr.loading.value"
            class="flex items-center gap-2 py-2 text-text-secondary"
          >
            <BaseSpinner size="sm" />
            <span class="font-ui text-xs">Loading rule packs...</span>
          </div>
          <BaseAlert v-else-if="packsMgr.error.value" variant="danger">
            {{ packsMgr.error.value }}
          </BaseAlert>
          <template v-else>
            <div v-if="packsMgr.packs.value.length === 0" class="py-1">
              <EmptyState
                icon="file-text"
                title="No rule packs"
                description="Create a pack to define project writing constraints and voice examples."
              />
            </div>
            <div v-else class="flex flex-col">
              <div
                v-for="pack in packsMgr.packs.value"
                :key="pack.id"
                class="flex items-center gap-2 border-t border-border-subtle py-2"
              >
                <button
                  type="button"
                  class="min-w-0 flex-1 text-left"
                  :aria-pressed="pack.id === packsMgr.selectedPackId.value ? 'true' : 'false'"
                  @click="pack.id != null && onSelectPack(pack.id)"
                >
                  <span
                    class="font-ui text-xs"
                    :class="
                      pack.id === packsMgr.selectedPackId.value
                        ? 'text-text-primary'
                        : 'text-text-secondary'
                    "
                  >
                    {{ pack.name }}
                  </span>
                  <span class="ml-2 font-ui text-2xs text-text-hint">{{
                    scopeLabel(pack.scope)
                  }}</span>
                </button>
                <BaseChip size="sm" :color="pack.enabled ? 'success' : 'neutral'">
                  {{ pack.enabled ? 'enabled' : 'disabled' }}
                </BaseChip>
                <BaseButton size="sm" variant="ghost" @click="onTogglePack(pack)">
                  {{ pack.enabled ? 'Disable' : 'Enable' }}
                </BaseButton>
                <BaseButton size="sm" variant="ghost" @click="onDeletePack(pack)"
                  >Delete</BaseButton
                >
              </div>
            </div>

            <div
              class="grid gap-2 border-t border-border-subtle pt-3 sm:grid-cols-[1fr_10rem_auto]"
            >
              <BaseField
                v-model="newPackName"
                label="New pack name"
                placeholder="Project style rules"
              />
              <BaseSelect v-model="newPackScope" :options="scopeOptions" label="Scope" />
              <div class="flex items-end">
                <BaseButton
                  size="sm"
                  variant="primary"
                  :disabled="!newPackName.trim()"
                  @click="onCreatePack"
                >
                  Add pack
                </BaseButton>
              </div>
            </div>
          </template>
        </div>
      </BaseSection>

      <BaseSection
        title="Rules in selected pack"
        :description="
          selectedPack ? `Editing: ${selectedPack.name}` : 'Select a pack to manage rules.'
        "
      >
        <div class="flex flex-col gap-3">
          <div v-if="!selectedPack">
            <EmptyState
              icon="sliders"
              title="No pack selected"
              description="Select or create a pack to add deterministic or advisory rules."
            />
          </div>
          <template v-else>
            <div v-if="packsMgr.rules.value.length === 0" class="py-1">
              <EmptyState
                icon="sliders"
                title="No rules in this pack yet"
                description="Add a deterministic or advisory rule to constrain generated prose."
                action-label="Add a rule"
                @action="focusNewRuleForm"
              />
            </div>
            <div v-else class="flex flex-col">
              <div
                v-for="rule in packsMgr.rules.value"
                :key="rule.id"
                class="border-t border-border-subtle py-2"
              >
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-ui text-xs text-text-primary">{{
                    rule.label || rule.key
                  }}</span>
                  <BaseChip size="sm" color="neutral">{{ rule.mode }}</BaseChip>
                  <BaseChip size="sm" :color="severityTone(rule.severity)">{{
                    rule.severity
                  }}</BaseChip>
                  <BaseChip size="sm" :color="rule.enabled ? 'success' : 'neutral'">
                    {{ rule.enabled ? 'enabled' : 'disabled' }}
                  </BaseChip>
                  <div class="ml-auto flex gap-1">
                    <BaseButton size="sm" variant="ghost" @click="startEditRule(rule)">
                      {{ editingRuleId === rule.id ? 'Editing' : 'Edit' }}
                    </BaseButton>
                    <BaseButton size="sm" variant="ghost" @click="onToggleRule(rule)">
                      {{ rule.enabled ? 'Disable' : 'Enable' }}
                    </BaseButton>
                    <BaseButton size="sm" variant="ghost" @click="onDeleteRule(rule)"
                      >Delete</BaseButton
                    >
                  </div>
                </div>
                <p class="mt-1 font-ui text-2xs text-text-hint">Key: {{ rule.key }}</p>
                <p v-if="rule.instruction" class="mt-1 font-ui text-xs text-text-secondary">
                  {{ rule.instruction }}
                </p>
                <p v-if="rule.checkConfig?.pattern" class="mt-1 font-ui text-2xs text-text-hint">
                  Pattern: {{ rule.checkConfig.pattern }}
                </p>
                <div
                  v-if="editingRuleId === rule.id"
                  class="mt-3 flex flex-col gap-2 border-t border-border-subtle pt-3"
                >
                  <BaseField v-model="editRuleLabel" label="Label" />
                  <BaseField v-model="editRuleInstruction" label="Instruction" :rows="2" />
                  <BaseField
                    v-model="editRulePattern"
                    label="Deterministic pattern (regex)"
                    placeholder="\\bsomehow\\b"
                  />
                  <div class="flex gap-2">
                    <BaseButton size="sm" variant="primary" @click="saveEditRule(rule)">
                      Save rule
                    </BaseButton>
                    <BaseButton size="sm" variant="ghost" @click="editingRuleId = null"
                      >Cancel</BaseButton
                    >
                  </div>
                </div>
              </div>
            </div>

            <div ref="newRuleFormEl" class="flex flex-col gap-2 border-t border-border-subtle pt-3">
              <p class="font-ui text-xs text-text-primary">Add rule</p>
              <div class="grid gap-2 sm:grid-cols-2">
                <BaseField v-model="newRuleKey" label="Key" placeholder="no_vague_summary" />
                <BaseField v-model="newRuleLabel" label="Label" placeholder="No vague summary" />
              </div>
              <BaseField
                v-model="newRuleInstruction"
                label="Instruction"
                :rows="2"
                placeholder="Avoid vague summary phrasing; show concrete action."
              />
              <div class="grid gap-2 sm:grid-cols-3">
                <BaseSelect v-model="newRuleMode" :options="modeOptions" label="Mode" />
                <BaseSelect v-model="newRuleSeverity" :options="severityOptions" label="Severity" />
                <BaseField
                  v-model="newRulePattern"
                  label="Regex pattern (optional)"
                  placeholder="\\bsomehow\\b"
                />
              </div>
              <BaseButton
                size="sm"
                variant="primary"
                :disabled="!newRuleKey.trim() || !newRuleLabel.trim()"
                @click="onCreateRule"
              >
                Add rule
              </BaseButton>
            </div>
          </template>
        </div>
      </BaseSection>

      <BaseSection
        title="Voice examples"
        description="Curated examples for this project/pack. Used by compiler context; not manuscript text."
      >
        <div class="flex flex-col gap-3">
          <div v-if="!projectId">
            <EmptyState
              icon="file-text"
              title="No project selected"
              description="Open a project to manage voice examples."
            />
          </div>
          <template v-else>
            <div v-if="packsMgr.examples.value.length === 0" class="py-1">
              <EmptyState
                icon="mic"
                title="No voice examples yet"
                description="Add short voice samples the compiler can use as style references."
                action-label="Add an example"
                @action="focusNewExampleForm"
              />
            </div>
            <div v-else class="flex flex-col">
              <div
                v-for="ex in packsMgr.examples.value"
                :key="ex.id"
                class="border-t border-border-subtle py-2"
              >
                <div class="flex items-center gap-2">
                  <span class="font-ui text-xs text-text-primary">{{ ex.label }}</span>
                  <BaseChip size="sm" :color="ex.enabled ? 'success' : 'neutral'">
                    {{ ex.enabled ? 'enabled' : 'disabled' }}
                  </BaseChip>
                  <div class="ml-auto flex gap-1">
                    <BaseButton size="sm" variant="ghost" @click="onToggleExample(ex)">
                      {{ ex.enabled ? 'Disable' : 'Enable' }}
                    </BaseButton>
                    <BaseButton size="sm" variant="ghost" @click="onDeleteExample(ex)"
                      >Delete</BaseButton
                    >
                  </div>
                </div>
                <p class="mt-1 whitespace-pre-wrap font-ui text-2xs text-text-secondary">
                  {{ ex.text }}
                </p>
              </div>
            </div>
            <div
              ref="newExampleFormEl"
              class="flex flex-col gap-2 border-t border-border-subtle pt-3"
            >
              <BaseField
                v-model="newExampleLabel"
                label="Example label"
                placeholder="Tense dialogue"
              />
              <BaseField
                v-model="newExampleText"
                label="Example text"
                :rows="3"
                placeholder="Short voice sample..."
              />
              <BaseButton
                size="sm"
                variant="primary"
                :disabled="!newExampleLabel.trim() || !newExampleText.trim()"
                @click="onCreateExample"
              >
                Add example
              </BaseButton>
            </div>
          </template>
        </div>
      </BaseSection>

      <BaseSection
        title="Preview sandbox"
        description="Run compiled rules against sample text. Deterministic checks run locally; LLM judge rules are shown as not run."
      >
        <div class="flex flex-col gap-3">
          <BaseAlert variant="info">
            Preview only. This does not save manuscript content or apply edits.
          </BaseAlert>

          <BaseField
            v-model="sampleText"
            label="Sample text"
            :rows="6"
            placeholder="Paste a paragraph to preview rule findings"
          />

          <div class="flex items-center gap-2">
            <BaseButton
              :disabled="loading || !sampleText.trim()"
              variant="primary"
              size="sm"
              @click="onPreview"
            >
              {{ loading ? 'Running preview...' : 'Run preview' }}
            </BaseButton>
            <span v-if="lastRunAt" class="font-ui text-2xs text-text-hint">
              Last run {{ new Date(lastRunAt).toLocaleTimeString() }}
            </span>
          </div>

          <div v-if="loading" class="flex items-center gap-2 py-2 text-text-secondary">
            <BaseSpinner size="sm" />
            <span class="font-ui text-xs">Compiling rules and checking sample text...</span>
          </div>

          <BaseAlert v-else-if="error" variant="danger">
            {{ error }}
          </BaseAlert>

          <div v-else-if="!preview" class="py-2">
            <EmptyState
              icon="shield-check"
              title="No preview yet"
              description="Run a preview to see deterministic findings and rule constraints."
            />
          </div>

          <div v-else class="flex flex-col gap-4">
            <div class="flex flex-wrap gap-2">
              <BaseChip size="sm">{{ compiled?.packIds.length ?? 0 }} active packs</BaseChip>
              <BaseChip size="sm">{{ compiled?.rules.length ?? 0 }} rules</BaseChip>
              <BaseChip size="sm"
                >{{ compiled?.deterministicRuleKeys.length ?? 0 }} deterministic</BaseChip
              >
              <BaseChip size="sm">{{ compiled?.llmJudgeRuleKeys.length ?? 0 }} LLM judge</BaseChip>
              <BaseChip size="sm"
                >{{ compiled?.voiceExamples.length ?? 0 }} voice examples</BaseChip
              >
            </div>

            <div v-if="!hasRules">
              <EmptyState
                icon="file-text"
                title="No active rules"
                description="Create or enable rule packs to compile project-specific constraints."
              />
            </div>

            <BaseSection
              title="Compiled prompt constraints"
              description="What the rule compiler would inject when enabled (after compilation)."
              dense
            >
              <div v-if="compiled?.promptConstraints.length" class="flex flex-col">
                <div
                  v-for="(c, i) in compiled.promptConstraints"
                  :key="i"
                  class="border-t border-border-subtle py-2 font-ui text-xs text-text-secondary"
                >
                  {{ c }}
                </div>
              </div>
              <p v-else class="font-ui text-xs text-text-hint">No prompt constraints compiled.</p>
            </BaseSection>

            <BaseSection
              title="Findings"
              :description="
                hasFindings
                  ? 'Deterministic findings run now. LLM judge findings are advisory and not run in preview.'
                  : 'No findings for this sample.'
              "
              dense
            >
              <div v-if="!hasFindings" class="font-ui text-xs text-text-hint">
                No rule findings. This does not score authorship and does not change manuscript
                text.
              </div>
              <div v-else class="flex flex-col">
                <div
                  v-for="(f, idx) in preview.deterministicFindings"
                  :key="`d-${idx}-${f.key}`"
                  class="border-t border-border-subtle py-2"
                >
                  <div class="flex items-center gap-2">
                    <BaseChip size="sm" color="neutral">deterministic</BaseChip>
                    <BaseChip size="sm" :color="severityTone(f.severity)">{{
                      f.severity
                    }}</BaseChip>
                    <span class="font-ui text-xs text-text-primary">{{ f.message }}</span>
                  </div>
                  <p v-if="f.detail" class="mt-1 font-ui text-2xs text-text-hint">{{ f.detail }}</p>
                  <p class="mt-1 font-ui text-2xs text-text-hint">Rule: {{ f.key }}</p>
                </div>
                <div
                  v-for="(f, idx) in preview.advisoryFindings"
                  :key="`a-${idx}-${f.key}`"
                  class="border-t border-border-subtle py-2"
                >
                  <div class="flex items-center gap-2">
                    <BaseChip size="sm" color="warning">advisory</BaseChip>
                    <BaseChip size="sm" color="neutral">{{ f.mode }}</BaseChip>
                    <span class="font-ui text-xs text-text-primary">{{ f.message }}</span>
                  </div>
                  <p v-if="f.detail" class="mt-1 font-ui text-2xs text-text-hint">{{ f.detail }}</p>
                </div>
                <div
                  v-for="(f, idx) in preview.unknownFindings"
                  :key="`u-${idx}-${f.key}`"
                  class="border-t border-border-subtle py-2"
                >
                  <div class="flex items-center gap-2">
                    <BaseChip size="sm" color="neutral">not run</BaseChip>
                    <BaseChip size="sm" color="neutral">{{ f.mode }}</BaseChip>
                    <span class="font-ui text-xs text-text-primary">{{ f.message }}</span>
                  </div>
                  <p v-if="f.detail" class="mt-1 font-ui text-2xs text-text-hint">{{ f.detail }}</p>
                  <p class="mt-1 font-ui text-2xs text-text-hint">Rule: {{ f.key }}</p>
                </div>
              </div>
            </BaseSection>

            <BaseSection
              title="Sample (before)"
              description="The input text used for this preview. Preview does not modify it."
              dense
            >
              <pre
                class="whitespace-pre-wrap border-t border-border-subtle py-2 font-ui text-xs text-text-secondary"
                >{{ sampleText }}</pre>
            </BaseSection>

            <BaseSection
              v-if="compiled?.conflicts.length"
              title="Precedence conflicts"
              description="Higher scope/precedence wins; conflicts are shown for review."
              dense
            >
              <div class="flex flex-col">
                <div
                  v-for="c in compiled.conflicts"
                  :key="c.key"
                  class="border-t border-border-subtle py-2 font-ui text-xs text-text-secondary"
                >
                  <span class="text-text-primary">{{ c.key }}</span
                  >: {{ c.reason }}
                </div>
              </div>
            </BaseSection>
          </div>
        </div>
      </BaseSection>
    </div>
  </div>
</template>
