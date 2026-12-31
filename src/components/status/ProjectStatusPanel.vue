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
import { projectStatusProvider } from '../../services/projectStatus'

const emit = defineEmits(['navigate'])
const projectStore = useProjectStore()
const projectId = computed(() => projectStore.currentProjectId)

const loading = ref(true)
const error = ref('')
const snapshot = ref(null)

const STATUS_META = {
  ok: { label: 'Ok', icon: 'circle-check', tone: 'text-success', color: 'success' },
  warn: { label: 'Warn', icon: 'alert-triangle', tone: 'text-warning', color: 'warning' },
  error: { label: 'Error', icon: 'alert-circle', tone: 'text-danger', color: 'danger' },
  unknown: { label: 'Unknown', icon: 'help-circle', tone: 'text-text-hint', color: 'neutral' },
  running: { label: 'Running', icon: 'loader', tone: 'text-accent', color: 'info' }
}

function meta(status) {
  return STATUS_META[status] || STATUS_META.unknown
}

const items = computed(() => snapshot.value?.items || [])

const metaText = computed(() => {
  if (loading.value) return ''
  if (!items.value.length) return ''
  return `${items.value.length} checks`
})

async function load() {
  loading.value = true
  error.value = ''
  try {
    if (projectId.value == null) {
      snapshot.value = { projectId: null, generatedAt: new Date().toISOString(), items: [] }
      return
    }
    snapshot.value = await projectStatusProvider.getStatus(projectId.value)
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

function openLink(item) {
  if (!item?.to) return
  emit('navigate', item.to)
}

watch(
  projectId,
  () => {
    load()
  },
  { immediate: true }
)
</script>

<template>
  <div class="h-full flex flex-col overflow-hidden" data-test="status-panel">
    <BasePanelHeader title="Status" icon="activity" :meta="metaText">
      <template #actions>
        <BaseButton
          variant="ghost"
          size="sm"
          icon="refresh-cw"
          :loading="loading"
          data-test="status-refresh"
          @click="load"
        >
          Refresh
        </BaseButton>
      </template>
    </BasePanelHeader>

    <div class="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
      <div v-if="loading" class="px-4 py-4" data-test="status-loading">
        <Skeleton variant="list" :count="4" />
      </div>

      <div v-else-if="error" class="p-4 space-y-3" data-test="status-error">
        <BaseAlert variant="danger" title="Could not load project status">
          {{ error }}
        </BaseAlert>
        <BaseButton
          variant="secondary"
          size="sm"
          icon="rotate-ccw"
          data-test="status-retry"
          @click="load"
        >
          Try again
        </BaseButton>
      </div>

      <EmptyState
        v-else-if="!items.length"
        icon="activity"
        title="No status checks yet"
        description="Status cards derive from the manuscript, runs, analysis queue, knowledge indexing, review items and budget pauses."
        action-label="Refresh status"
        action-icon="refresh-cw"
        data-test="status-empty"
        @action="load"
      />

      <BaseSection
        v-else
        first
        title="Checks"
        description="Read-only snapshot; changes happen in the owning panel."
        :meta="snapshot?.generatedAt ? new Date(snapshot.generatedAt).toLocaleTimeString() : ''"
      >
        <ul class="space-y-2" data-test="status-list">
          <li
            v-for="item in items"
            :key="item.id"
            class="rounded-sm border border-border-subtle p-3 space-y-1.5"
            :data-test="`status-item-${item.id}`"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="flex items-start gap-2 min-w-0">
                <BaseIcon
                  :name="meta(item.status).icon"
                  :size="14"
                  :class="['shrink-0 mt-0.5', meta(item.status).tone]"
                />
                <span class="font-ui text-xs text-text-primary truncate">{{ item.label }}</span>
              </div>
              <BaseChip :color="meta(item.status).color" size="sm">
                {{ meta(item.status).label }}
              </BaseChip>
            </div>
            <p v-if="item.detail" class="font-ui text-2xs text-text-secondary leading-4">
              {{ item.detail }}
            </p>
            <a
              v-if="item.to"
              :href="item.to"
              class="inline-flex items-center gap-1 font-ui text-2xs text-accent hover:underline"
              :data-test="`status-link-${item.id}`"
              @click.prevent="openLink(item)"
            >
              Open <BaseIcon name="corner-down-right" :size="12" />
            </a>
          </li>
        </ul>
      </BaseSection>
    </div>
  </div>
</template>
