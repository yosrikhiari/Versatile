<script setup>
import { computed, ref, watch } from 'vue'
import BasePanelHeader from '../ui/BasePanelHeader.vue'
import BaseSection from '../ui/BaseSection.vue'
import BaseButton from '../ui/BaseButton.vue'
import BaseChip from '../ui/BaseChip.vue'
import BaseAlert from '../ui/BaseAlert.vue'
import BaseIcon from '../shared/BaseIcon.vue'
import EmptyState from '../shared/EmptyState.vue'
import Skeleton from '../shared/Skeleton.vue'
import { useProjectStore } from '../../stores/projectStore'
import { bookAnalysisState } from '../../composables/useBookAnalysis'
import { listEvidenceFindings } from '../../services/analysisEvidence'
import {
  applyPromote,
  cancelPromoteDraft,
  listPromoteDrafts,
  previewPromote
} from '../../services/promoteActionService'

const emit = defineEmits(['navigate'])
const projectStore = useProjectStore()
const projectId = computed(() => projectStore.currentProjectId)

const loading = ref(true)
const error = ref('')
const findings = ref([])
const drafts = ref([])
const statusFilter = ref('all')
const selectedFindingId = ref(null)
const selectedDraftId = ref(null)
const busy = ref(false)
const draftMessage = ref('')

const STATUS_META = {
  resolved: { label: 'Resolved', icon: 'circle-check', tone: 'text-success', color: 'success' },
  inferred: { label: 'Inferred', icon: 'help-circle', tone: 'text-warning', color: 'warning' },
  unresolved: {
    label: 'Unresolved',
    icon: 'alert-triangle',
    tone: 'text-danger',
    color: 'danger'
  }
}

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'inferred', label: 'Inferred' },
  { value: 'unresolved', label: 'Unresolved' }
]

function meta(status) {
  return STATUS_META[status] || STATUS_META.unresolved
}

function countFor(status) {
  if (status === 'all') return findings.value.length
  return findings.value.filter((f) => f.evidenceStatus === status).length
}

const filtered = computed(() =>
  statusFilter.value === 'all'
    ? findings.value
    : findings.value.filter((f) => f.evidenceStatus === statusFilter.value)
)

const selectedFinding = computed(
  () => findings.value.find((f) => String(f.id) === String(selectedFindingId.value)) || null
)

function sourceRefFor(finding) {
  if (!finding) return null
  return (
    (finding.provenance || []).find(
      (ref) =>
        (ref.sourceKind === 'scene' || ref.sourceKind === 'subsection') && ref.sourceId != null
    ) || null
  )
}

function openSource(finding) {
  const ref = sourceRefFor(finding)
  if (!ref) return
  emit('navigate', { type: 'open-section', payload: { subsectionId: ref.sourceId } })
}

function draftPayloadFor(targetKind, finding) {
  if (targetKind === 'style_candidate') {
    return {
      label: finding.summary.slice(0, 80),
      text: finding.detail || finding.summary,
      rationale: finding.summary
    }
  }
  if (targetKind === 'kb_document') {
    return {
      title: finding.summary.slice(0, 80),
      text: `${finding.summary}\n\n${finding.detail || ''}`.trim()
    }
  }
  const entityType = finding.kind === 'book_analysis_place' ? 'location' : 'character'
  const name =
    finding.kind === 'book_analysis_character' || finding.kind === 'book_analysis_place'
      ? String(finding.summary || '').replace(/ appears in .*$/i, '')
      : String(finding.summary || '').slice(0, 60)
  return { entityType, name, description: finding.detail || '' }
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    if (projectId.value == null) {
      findings.value = []
      drafts.value = []
      return
    }
    const [rows, pending] = await Promise.all([
      listEvidenceFindings(projectId.value, { limit: 300 }),
      listPromoteDrafts(projectId.value)
    ])
    findings.value = rows
    drafts.value = pending
    if (
      selectedFindingId.value != null &&
      !rows.some((f) => String(f.id) === String(selectedFindingId.value))
    ) {
      selectedFindingId.value = null
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

async function createDraft(targetKind) {
  const finding = selectedFinding.value
  if (!finding || projectId.value == null || busy.value) return
  busy.value = true
  draftMessage.value = ''
  try {
    const draft = await previewPromote({
      projectId: projectId.value,
      sourceKind: 'analysis_finding',
      sourceId: finding.id ?? finding.summary,
      targetKind,
      payload: draftPayloadFor(targetKind, finding),
      provenance: finding.provenance || []
    })
    selectedDraftId.value = draft.id
    draftMessage.value =
      draft.status === 'conflict'
        ? draft.conflicts?.[0]?.reason || 'Draft has a target conflict.'
        : 'Draft created. Apply it explicitly when you are ready.'
    drafts.value = await listPromoteDrafts(projectId.value)
  } catch (err) {
    draftMessage.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

async function applyDraft(draft, reviewed = false) {
  if (!draft || busy.value) return
  busy.value = true
  draftMessage.value = ''
  try {
    const result = await applyPromote(draft, { reviewed })
    selectedDraftId.value = draft.id
    draftMessage.value =
      result.message ||
      (result.status === 'applied'
        ? `Applied as #${result.appliedId}.`
        : result.status === 'conflict'
          ? 'Apply needs review or hit a target conflict.'
          : result.status)
    if (projectId.value != null) drafts.value = await listPromoteDrafts(projectId.value)
  } catch (err) {
    draftMessage.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

async function cancelDraft(draft) {
  if (!draft || busy.value) return
  busy.value = true
  try {
    await cancelPromoteDraft(draft.id)
    draftMessage.value = 'Draft cancelled.'
    if (projectId.value != null) drafts.value = await listPromoteDrafts(projectId.value)
  } catch (err) {
    draftMessage.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

watch(
  projectId,
  () => {
    selectedFindingId.value = null
    selectedDraftId.value = null
    draftMessage.value = ''
    load()
  },
  { immediate: true }
)
watch(
  () => bookAnalysisState.phase,
  (phase, previous) => {
    if (
      phase === 'done' &&
      previous !== 'done' &&
      String(bookAnalysisState.projectId) === String(projectId.value)
    ) {
      load()
    }
  }
)

const metaText = computed(() => {
  if (loading.value) return ''
  if (!findings.value.length) return ''
  return `${findings.value.length} finding${findings.value.length === 1 ? '' : 's'}`
})
</script>

<template>
  <div class="h-full flex flex-col overflow-hidden" data-test="evidence-panel">
    <BasePanelHeader title="Evidence" icon="clipboard-list" :meta="metaText">
      <template #actions>
        <BaseButton variant="ghost" size="sm" icon="refresh-cw" :loading="loading" @click="load">
          Refresh
        </BaseButton>
      </template>
    </BasePanelHeader>

    <div class="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
      <div v-if="loading" class="px-4 py-4" data-test="evidence-loading">
        <Skeleton variant="list" :count="4" />
      </div>

      <div v-else-if="error" class="p-4" data-test="evidence-error">
        <BaseAlert variant="danger" title="Could not load evidence">
          {{ error }}
        </BaseAlert>
        <div class="mt-3">
          <BaseButton variant="secondary" size="sm" icon="rotate-ccw" @click="load">
            Try again
          </BaseButton>
        </div>
      </div>

      <EmptyState
        v-else-if="!findings.length"
        icon="clipboard-list"
        title="No evidence findings yet"
        description="Run Read the book to record findings with resolved, inferred or unresolved sources. Findings link back to the scene they came from."
        action-label="Refresh findings"
        action-icon="refresh-cw"
        data-test="evidence-empty"
        @action="load"
      />

      <template v-else>
        <BaseSection
          first
          title="Findings"
          description="Each finding keeps its provenance state explicit."
        >
          <div
            class="flex flex-wrap gap-1.5"
            role="group"
            aria-label="Filter findings by evidence state"
          >
            <BaseChip
              v-for="filter in FILTERS"
              :key="filter.value"
              variant="filter"
              size="sm"
              :active="statusFilter === filter.value"
              :data-test="`evidence-filter-${filter.value}`"
              @click="statusFilter = filter.value"
            >
              {{ filter.label }}
              <span class="tabular-nums">· {{ countFor(filter.value) }}</span>
            </BaseChip>
          </div>
          <p v-if="!filtered.length" class="mt-3 font-ui text-xs text-text-hint">
            No findings match this filter.
          </p>
        </BaseSection>

        <div
          v-if="filtered.length"
          class="grid grid-cols-1 border-t border-border-subtle xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
        >
          <ul class="divide-y divide-border-subtle xl:max-h-full overflow-y-auto scrollbar-thin">
            <li v-for="finding in filtered" :key="finding.id">
              <button
                type="button"
                class="w-full flex items-start gap-2.5 px-4 py-2.5 text-left hover:bg-surface-hover transition-colors duration-150 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
                :class="String(selectedFindingId) === String(finding.id) ? 'bg-surface-hover' : ''"
                :aria-current="
                  String(selectedFindingId) === String(finding.id) ? 'true' : undefined
                "
                :data-test="`evidence-finding-${finding.id}`"
                @click="selectedFindingId = finding.id"
              >
                <BaseIcon
                  :name="meta(finding.evidenceStatus).icon"
                  :size="14"
                  :class="['shrink-0 mt-0.5', meta(finding.evidenceStatus).tone]"
                />
                <span class="min-w-0 flex-1">
                  <span class="block font-ui text-xs text-text-primary leading-5 break-words">
                    {{ finding.summary }}
                  </span>
                  <span class="block font-ui text-2xs text-text-hint truncate">
                    {{ finding.kind }}
                  </span>
                </span>
                <BaseChip :color="meta(finding.evidenceStatus).color" size="sm">
                  {{ meta(finding.evidenceStatus).label }}
                </BaseChip>
              </button>
            </li>
          </ul>

          <aside
            class="border-t border-border-subtle xl:border-t-0 xl:border-l p-4 space-y-4"
            data-test="evidence-detail"
          >
            <template v-if="selectedFinding">
              <div class="space-y-1.5">
                <div class="flex items-start justify-between gap-2">
                  <h3 class="font-ui text-sm font-medium text-text-primary leading-5">
                    {{ selectedFinding.summary }}
                  </h3>
                  <BaseChip :color="meta(selectedFinding.evidenceStatus).color" size="sm">
                    {{ meta(selectedFinding.evidenceStatus).label }}
                  </BaseChip>
                </div>
                <p
                  v-if="selectedFinding.detail"
                  class="font-ui text-xs text-text-secondary leading-5"
                >
                  {{ selectedFinding.detail }}
                </p>
              </div>

              <div class="space-y-2">
                <h4 class="label-micro text-text-hint">Provenance</h4>
                <ul class="space-y-2">
                  <li
                    v-for="(prov, idx) in selectedFinding.provenance"
                    :key="idx"
                    class="rounded-sm border border-border-subtle p-2.5 space-y-1.5"
                  >
                    <div class="flex items-center justify-between gap-2">
                      <span class="font-ui text-2xs text-text-hint truncate">
                        {{ prov.sourceKind }} · {{ prov.sourceId ?? 'unknown id' }}
                      </span>
                      <BaseChip :color="meta(prov.evidenceStatus).color" size="sm">
                        {{ meta(prov.evidenceStatus).label }}
                      </BaseChip>
                    </div>
                    <p v-if="prov.locationLabel" class="font-ui text-2xs text-text-secondary">
                      {{ prov.locationLabel }}
                    </p>
                    <blockquote
                      v-if="prov.quote"
                      class="border-l-2 border-border-strong pl-2 font-ui text-2xs text-text-secondary italic"
                    >
                      “{{ prov.quote }}”
                    </blockquote>
                    <p v-if="prov.inferenceReason" class="font-ui text-2xs text-warning leading-4">
                      {{ prov.inferenceReason }}
                    </p>
                  </li>
                </ul>
                <BaseButton
                  v-if="sourceRefFor(selectedFinding)"
                  variant="secondary"
                  size="sm"
                  icon="corner-down-right"
                  data-test="evidence-source-jump"
                  @click="openSource(selectedFinding)"
                >
                  Open source scene
                </BaseButton>
              </div>

              <div class="space-y-2 border-t border-border-subtle pt-3">
                <h4 class="label-micro text-text-hint">Promote to…</h4>
                <div class="flex flex-wrap gap-2">
                  <BaseButton
                    variant="secondary"
                    size="sm"
                    icon="message-square"
                    :loading="busy"
                    data-test="promote-style"
                    @click="createDraft('style_candidate')"
                  >
                    Draft voice example
                  </BaseButton>
                  <BaseButton
                    variant="secondary"
                    size="sm"
                    icon="search"
                    :loading="busy"
                    data-test="promote-kb"
                    @click="createDraft('kb_document')"
                  >
                    Draft research note
                  </BaseButton>
                  <BaseButton
                    v-if="
                      selectedFinding.kind === 'book_analysis_character' ||
                      selectedFinding.kind === 'book_analysis_place'
                    "
                    variant="secondary"
                    size="sm"
                    icon="book-open"
                    :loading="busy"
                    data-test="promote-bible"
                    @click="createDraft('bible_candidate')"
                  >
                    Draft
                    {{ selectedFinding.kind === 'book_analysis_place' ? 'location' : 'character' }}
                  </BaseButton>
                </div>
                <BaseAlert v-if="draftMessage" variant="info" data-test="promote-message">
                  {{ draftMessage }}
                </BaseAlert>
              </div>
            </template>
            <p v-else class="font-ui text-xs text-text-hint leading-5">
              Select a finding to inspect its provenance and source.
            </p>
          </aside>
        </div>

        <BaseSection
          v-if="drafts.length"
          title="Promote drafts"
          description="Nothing is written to the story bible, style or research library until you apply a draft."
          :meta="`${drafts.length}`"
          data-test="promote-drafts"
        >
          <ul class="divide-y divide-border-subtle">
            <li
              v-for="draft in drafts"
              :key="draft.id"
              class="py-2.5 flex flex-wrap items-center gap-2 justify-between"
              :data-test="`promote-draft-${draft.id}`"
            >
              <div class="min-w-0 flex-1 basis-48">
                <p class="font-ui text-xs text-text-primary truncate">
                  {{
                    draft.payload?.label ||
                    draft.payload?.title ||
                    draft.payload?.name ||
                    draft.targetKind
                  }}
                </p>
                <p class="font-ui text-2xs text-text-hint">
                  {{ draft.targetKind }} · {{ draft.status }}
                  <template v-if="draft.evidenceStatus && draft.evidenceStatus !== 'resolved'">
                    · evidence {{ draft.evidenceStatus }}
                  </template>
                  <template v-if="draft.appliedId"> · applied #{{ draft.appliedId }} </template>
                </p>
                <p
                  v-if="draft.status === 'conflict' && draft.conflicts?.length"
                  class="font-ui text-2xs text-warning leading-4"
                >
                  {{ draft.conflicts[0].reason }}
                </p>
              </div>
              <div class="flex items-center gap-1.5">
                <template v-if="draft.status === 'draft'">
                  <BaseButton
                    variant="secondary"
                    size="sm"
                    data-test="apply-draft"
                    :loading="busy"
                    @click="applyDraft(draft)"
                  >
                    Apply
                  </BaseButton>
                  <BaseButton
                    v-if="draft.evidenceStatus && draft.evidenceStatus !== 'resolved'"
                    variant="ghost"
                    size="sm"
                    data-test="review-apply-draft"
                    :loading="busy"
                    @click="applyDraft(draft, true)"
                  >
                    Review &amp; apply
                  </BaseButton>
                  <BaseButton
                    variant="ghost"
                    size="sm"
                    data-test="cancel-draft"
                    :loading="busy"
                    @click="cancelDraft(draft)"
                  >
                    Cancel
                  </BaseButton>
                </template>
                <BaseButton
                  v-else-if="draft.status === 'conflict' || draft.status === 'cancelled'"
                  variant="ghost"
                  size="sm"
                  data-test="cancel-draft"
                  :loading="busy"
                  @click="cancelDraft(draft)"
                >
                  Dismiss
                </BaseButton>
              </div>
            </li>
          </ul>
        </BaseSection>
      </template>
    </div>
  </div>
</template>
