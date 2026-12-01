<script setup>
import { computed } from 'vue'
import BaseIcon from '../shared/BaseIcon.vue'
import BaseSection from '../ui/BaseSection.vue'
import BaseButton from '../ui/BaseButton.vue'
import BaseSwitch from '../ui/BaseSwitch.vue'
import BaseCheckbox from '../ui/BaseCheckbox.vue'
import BaseAlert from '../ui/BaseAlert.vue'
import { getPauseReasonCard } from '../../services/generation/pauseReason'

/**
 * Everything around the settings form that an idle pipeline shows: the
 * unfinished-run card, the research sources, the Spark badge, the run
 * options and the action row. Shared by the chapter and arc tabs; the form
 * itself is passed in through the default slot, anything tab-specific (the
 * continuation card) through `before`.
 */
const props = defineProps({
  /** { written, total } for an interrupted run, or null. */
  resumable: { type: Object, default: null },
  resumeError: { type: String, default: '' },
  /** Research library state, or null when the project has no documents. */
  research: { type: Object, default: null },
  sparkContext: { type: String, default: '' },
  sparkContextLabel: { type: String, default: '' },
  generateLabel: { type: String, default: 'Generate' },
  disabled: Boolean,
  /** Line under the action row: what the run will cost. */
  footnote: { type: String, default: '' },
  testPrefix: { type: String, default: '' },
  /** Only pipelines with continuity fix rounds offer the switch. */
  showContinuityFixes: Boolean
})

const autoRun = defineModel('autoRun', { type: Boolean, default: false })
const sceneReview = defineModel('sceneReview', { type: Boolean, default: false })
const inlineEval = defineModel('inlineEval', { type: Boolean, default: false })
const continuityFixes = defineModel('continuityFixes', { type: Boolean, default: false })

const emit = defineEmits([
  'resume',
  'discard-resume',
  'clear-spark',
  'generate',
  'toggle-research',
  'select-all-research',
  'select-no-research',
  'toggle-doc',
  'open-panel'
])

const resumableCard = computed(() => {
  const r = props.resumable
  if (!r) return null
  return r.pauseCard ?? getPauseReasonCard(r.pauseReason, r.pauseDetail)
})

function openResumableDeepLink() {
  const target = resumableCard.value?.deepLink
  if (!target) return
  if (target.panel) emit('open-panel', target.panel)
  if (target.href) window.open(target.href, '_blank', 'noopener')
}
</script>

<template>
  <div>
    <div v-if="resumeError" class="px-4 pt-4">
      <BaseAlert variant="warning">{{ resumeError }}</BaseAlert>
    </div>
    <!-- Unfinished run -->
    <div
      v-if="resumable"
      :data-test="testPrefix ? `${testPrefix}-resume-card` : undefined"
      class="mx-4 mt-4 rounded-lg border border-accent/40 bg-accent/5 px-3 py-3 space-y-2.5"
    >
      <div class="flex items-start gap-3">
        <BaseIcon name="history" :size="16" class="text-accent shrink-0 mt-0.5" />
        <div class="flex-1 min-w-0">
          <p class="font-ui text-xs text-text-primary font-medium">
            {{ resumableCard?.title || 'Unfinished draft' }}
          </p>
          <p class="font-ui text-xs text-text-secondary mt-0.5 leading-5">
            {{ resumable.written }} of {{ resumable.total }} scenes written.
            {{ resumableCard?.detail }}
          </p>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <BaseButton variant="ghost" size="sm" @click="emit('discard-resume')">Discard</BaseButton>
          <BaseButton
            variant="primary"
            size="sm"
            :data-test="testPrefix ? `${testPrefix}-resume-btn` : undefined"
            @click="emit('resume')"
          >
            Resume
          </BaseButton>
        </div>
      </div>
      <div class="grid gap-2 sm:grid-cols-2 pl-7">
        <div>
          <p class="font-ui text-[11px] text-text-hint uppercase tracking-wide">Impact</p>
          <p class="font-ui text-xs text-text-secondary leading-5 mt-0.5">
            {{ resumableCard?.impact }}
          </p>
        </div>
        <div>
          <p class="font-ui text-[11px] text-text-hint uppercase tracking-wide">Next action</p>
          <p class="font-ui text-xs text-text-secondary leading-5 mt-0.5">
            {{ resumableCard?.nextAction }}
          </p>
        </div>
      </div>
      <div v-if="resumableCard?.deepLink" class="pl-7">
        <BaseButton variant="ghost" size="sm" @click="openResumableDeepLink">
          {{ resumableCard.deepLink.label }}
        </BaseButton>
      </div>
    </div>

    <slot name="before" />

    <!-- The settings form: Brief / Style / Length -->
    <slot />

    <!-- Sources -->
    <BaseSection
      v-if="research"
      title="Sources"
      description="Imported research the planner and writer may quote from."
      :meta="research.use ? `${research.selectedCount} of ${research.docs.length}` : ''"
    >
      <template #actions>
        <BaseSwitch
          :model-value="research.use"
          size="sm"
          label="Use research"
          @update:model-value="emit('toggle-research', $event)"
        />
      </template>
      <div v-if="research.use" class="space-y-2">
        <div class="flex items-center gap-3">
          <button
            type="button"
            class="font-ui text-xs text-text-hint hover:text-text-primary focus:outline-hidden focus-visible:ring-2 focus-visible:ring-accent rounded"
            @click="emit('select-all-research')"
          >
            All
          </button>
          <button
            type="button"
            class="font-ui text-xs text-text-hint hover:text-text-primary focus:outline-hidden focus-visible:ring-2 focus-visible:ring-accent rounded"
            @click="emit('select-no-research')"
          >
            None
          </button>
        </div>
        <ul
          class="max-h-40 overflow-y-auto divide-y divide-border-subtle -mx-1 pr-1 scrollbar-thin"
        >
          <li v-for="doc in research.docs" :key="doc.id" class="px-1 py-1.5">
            <BaseCheckbox
              :model-value="research.selectedIds.has(doc.id)"
              :label="doc.fileName"
              @update:model-value="emit('toggle-doc', doc.id)"
            />
          </li>
        </ul>
        <p v-if="research.selectedCount === 0" class="font-ui text-xs text-text-hint">
          No sources selected — the run proceeds without research.
        </p>
      </div>
    </BaseSection>

    <!-- How it runs -->
    <BaseSection title="How it runs" description="Stops, reviews and checks along the way.">
      <div class="space-y-3">
        <BaseSwitch
          v-model="autoRun"
          size="sm"
          label="One click"
          description="Write everything with no stops"
        />
        <BaseSwitch
          v-model="sceneReview"
          size="sm"
          label="Pause per scene"
          description="Approve, reject or redirect each scene as it lands"
          :disabled="autoRun"
        />
        <BaseSwitch
          v-model="inlineEval"
          size="sm"
          label="Critique each scene"
          description="Run the critic inline and show its verdict"
        />
        <BaseSwitch
          v-if="showContinuityFixes"
          v-model="continuityFixes"
          size="sm"
          label="Fix continuity issues"
          :description="
            autoRun
              ? 'Rewrite the scenes the final audit flags. Slower: each fix rewrites a whole scene'
              : 'One click only. Otherwise the audit lists issues and the prose stands'
          "
          :disabled="!autoRun"
        />
      </div>
    </BaseSection>

    <!-- Action row -->
    <div class="px-4 py-4 border-t border-border-subtle space-y-3">
      <div
        v-if="sparkContext"
        class="flex items-center gap-2 rounded-md bg-accent/5 border border-accent/20 px-2.5 py-1.5"
      >
        <BaseIcon name="sparkles" :size="13" class="text-accent shrink-0" />
        <p
          class="flex-1 min-w-0 font-ui text-xs text-text-secondary truncate"
          :title="sparkContext"
        >
          Spark context · {{ sparkContextLabel }}
        </p>
        <button
          type="button"
          class="text-text-hint hover:text-text-primary rounded focus:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
          title="Remove Spark context"
          @click="emit('clear-spark')"
        >
          <BaseIcon name="x" :size="13" />
        </button>
      </div>

      <div class="flex items-center justify-between gap-3">
        <p class="font-ui text-xs text-text-hint leading-5 min-w-0">{{ footnote }}</p>
        <BaseButton
          variant="primary"
          size="md"
          icon="wand-2"
          :disabled="disabled"
          :data-test="testPrefix ? `generate-${testPrefix}-btn` : undefined"
          custom-class="shrink-0"
          @click="emit('generate')"
        >
          {{ generateLabel }}
        </BaseButton>
      </div>
    </div>
  </div>
</template>
