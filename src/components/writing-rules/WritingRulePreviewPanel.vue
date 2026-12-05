<script setup lang="ts">
import { ref, computed } from 'vue'
import BasePanelHeader from '../ui/BasePanelHeader.vue'
import BaseSection from '../ui/BaseSection.vue'
import BaseField from '../ui/BaseField.vue'
import BaseButton from '../ui/BaseButton.vue'
import BaseAlert from '../ui/BaseAlert.vue'
import BaseChip from '../ui/BaseChip.vue'
import BaseSpinner from '../ui/BaseSpinner.vue'
import EmptyState from '../shared/EmptyState.vue'
import { useProjectStore } from '../../stores/projectStore'
import { useWritingRulePreview } from '../../composables/useWritingRulePreview'

defineEmits(['close'])

const projectStore = useProjectStore()
const projectId = computed(() => projectStore.currentProjectId)

const sampleText = ref(
  'Somehow everything worked out. In other words, what this means is that the problem was solved.'
)
const { loading, error, preview, compiled, lastRunAt, hasRules, hasFindings, runPreview } =
  useWritingRulePreview()

async function onPreview() {
  await runPreview(projectId.value, sampleText.value)
}

function severityTone(severity: string): 'error' | 'warning' | 'info' | 'success' {
  if (severity === 'block') return 'error'
  if (severity === 'warn') return 'warning'
  return 'info'
}
</script>

<template>
  <div class="flex min-h-full flex-col bg-bg-primary">
    <BasePanelHeader title="Writing rules" @close="$emit('close')">
      <template #description>
        Preview rule packs against sample text. No manuscript writes.
      </template>
    </BasePanelHeader>

    <div class="flex-1 overflow-y-auto scrollbar-thin">
      <BaseSection
        first
        title="Preview sandbox"
        description="Run compiled rules against sample text. Deterministic checks run locally; LLM judge rules are shown as not run."
      >
        <div class="space-y-3">
          <BaseAlert tone="info">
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

          <BaseAlert v-else-if="error" tone="error">
            {{ error }}
          </BaseAlert>

          <div v-else-if="!preview" class="py-2">
            <EmptyState
              icon="shield-check"
              title="No preview yet"
              description="Run a preview to see deterministic findings and rule constraints."
            />
          </div>

          <div v-else class="space-y-4">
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
                description="Built-in preview rules are not loaded from packs yet. Create or enable rule packs to compile project-specific constraints."
              />
            </div>

            <BaseSection
              title="Compiled prompt constraints"
              description="What the rule compiler would inject when enabled (after compilation)."
              dense
            >
              <div v-if="compiled?.promptConstraints.length" class="space-y-2">
                <div
                  v-for="(c, i) in compiled.promptConstraints"
                  :key="i"
                  class="rounded-md border border-border-subtle bg-bg-secondary px-3 py-2 font-ui text-xs text-text-secondary"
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

              <div v-else class="space-y-2">
                <div
                  v-for="(f, idx) in preview.deterministicFindings"
                  :key="`d-${idx}-${f.key}`"
                  class="rounded-md border border-border-subtle bg-bg-secondary px-3 py-2"
                >
                  <div class="flex items-center gap-2">
                    <BaseChip size="sm" :tone="severityTone(f.severity)">deterministic</BaseChip>
                    <BaseChip size="sm" tone="neutral">{{ f.severity }}</BaseChip>
                    <span class="font-ui text-xs text-text-primary">{{ f.message }}</span>
                  </div>
                  <p v-if="f.detail" class="mt-1 font-ui text-2xs text-text-hint">{{ f.detail }}</p>
                  <p class="mt-1 font-ui text-2xs text-text-hint">Rule: {{ f.key }}</p>
                </div>

                <div
                  v-for="(f, idx) in preview.advisoryFindings"
                  :key="`a-${idx}-${f.key}`"
                  class="rounded-md border border-border-subtle bg-bg-secondary px-3 py-2"
                >
                  <div class="flex items-center gap-2">
                    <BaseChip size="sm" tone="warning">advisory</BaseChip>
                    <BaseChip size="sm" tone="neutral">{{ f.mode }}</BaseChip>
                    <span class="font-ui text-xs text-text-primary">{{ f.message }}</span>
                  </div>
                  <p v-if="f.detail" class="mt-1 font-ui text-2xs text-text-hint">{{ f.detail }}</p>
                </div>

                <div
                  v-for="(f, idx) in preview.unknownFindings"
                  :key="`u-${idx}-${f.key}`"
                  class="rounded-md border border-border-subtle bg-bg-secondary px-3 py-2"
                >
                  <div class="flex items-center gap-2">
                    <BaseChip size="sm" tone="neutral">not run</BaseChip>
                    <BaseChip size="sm" tone="neutral">{{ f.mode }}</BaseChip>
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
                class="whitespace-pre-wrap rounded-md border border-border-subtle bg-bg-secondary px-3 py-2 font-ui text-xs text-text-secondary"
                >{{ sampleText }}</pre>
            </BaseSection>

            <BaseSection
              v-if="compiled?.conflicts.length"
              title="Precedence conflicts"
              description="Higher-precedence pack wins; conflicts are shown for review."
              dense
            >
              <div class="space-y-2">
                <div
                  v-for="c in compiled.conflicts"
                  :key="c.key"
                  class="rounded-md border border-border-subtle bg-bg-secondary px-3 py-2 font-ui text-xs text-text-secondary"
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
