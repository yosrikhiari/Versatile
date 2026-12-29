<script setup>
import { computed, onMounted, ref } from 'vue'
import BasePanelHeader from '../ui/BasePanelHeader.vue'
import BaseSection from '../ui/BaseSection.vue'
import BaseButton from '../ui/BaseButton.vue'
import BaseSelect from '../ui/BaseSelect.vue'
import BaseAlert from '../ui/BaseAlert.vue'
import EmptyState from '../shared/EmptyState.vue'
import Skeleton from '../shared/Skeleton.vue'
import { useCostTrackingStore } from '../../stores/costTrackingStore'
import { useProjectStore } from '../../stores/projectStore'

const store = useCostTrackingStore()
const projectStore = useProjectStore()

const loading = ref(false)
const loadError = ref('')

const filterProvider = ref('')
const filterModel = ref('')
const filterStatus = ref('')
const filterStep = ref('')
const filterRun = ref('')
const filterChapter = ref('')
const filterScene = ref('')

onMounted(async () => {
  loading.value = true
  loadError.value = ''
  try {
    if (projectStore.currentProjectId) {
      await store.hydrateFromLedger(projectStore.currentProjectId)
    }
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : 'Failed to load cost data.'
  } finally {
    loading.value = false
  }
})

const entries = computed(() => store.sessionLog)

const filtered = computed(() =>
  entries.value.filter((e) => {
    if (filterProvider.value && (e.provider || '') !== filterProvider.value) return false
    if (filterModel.value && (e.model || '') !== filterModel.value) return false
    if (filterStatus.value && (e.status || '') !== filterStatus.value) return false
    if (filterStep.value && (e.step || '') !== filterStep.value) return false
    if (filterRun.value && (e.runId || '') !== filterRun.value) return false
    if (filterChapter.value && String(e.chapterId ?? '') !== filterChapter.value) return false
    if (filterScene.value && String(e.sceneId ?? '') !== filterScene.value) return false
    return true
  })
)

function optionsFor(key, labelFallback = 'Unknown') {
  const vals = [...new Set(entries.value.map((e) => e[key]).filter(Boolean))]
  return vals.map((v) => ({ value: String(v), label: String(v || labelFallback) }))
}

const providerOptions = computed(() => optionsFor('provider'))
const modelOptions = computed(() => optionsFor('model'))
const statusOptions = computed(() => optionsFor('status'))
const stepOptions = computed(() => optionsFor('step'))
const runOptions = computed(() => optionsFor('runId'))
const chapterOptions = computed(() => optionsFor('chapterId'))
const sceneOptions = computed(() => optionsFor('sceneId'))

const sessionTotal = computed(() => filtered.value.reduce((s, e) => s + (Number(e.cost) || 0), 0))
const totalTokens = computed(() =>
  filtered.value.reduce((s, e) => s + (Number(e.totalTokens) || 0), 0)
)
const totalPromptTokens = computed(() =>
  filtered.value.reduce((s, e) => s + (Number(e.promptTokens) || 0), 0)
)
const totalCompletionTokens = computed(() =>
  filtered.value.reduce((s, e) => s + (Number(e.completionTokens) || 0), 0)
)
const totalCalls = computed(() => filtered.value.length)
const unknownTokenCalls = computed(
  () => filtered.value.filter((e) => e.tokensState === 'unknown').length
)
const unknownCostCalls = computed(
  () => filtered.value.filter((e) => e.costState === 'unknown').length
)
const unknownCacheCalls = computed(
  () => filtered.value.filter((e) => e.cacheState === 'unknown').length
)

function breakdown(mapKey) {
  const map = {}
  for (const e of filtered.value) {
    const k = e[mapKey] || 'unknown'
    if (!map[k]) map[k] = { count: 0, totalCost: 0, totalTokens: 0 }
    map[k].count++
    map[k].totalCost += Number(e.cost) || 0
    map[k].totalTokens += Number(e.totalTokens) || 0
  }
  const entriesArr = Object.entries(map)
  const max = entriesArr.length ? Math.max(...entriesArr.map(([, d]) => d.totalCost)) : 1
  return entriesArr.map(([name, data]) => {
    const pct = max > 0 ? (data.totalCost / max) * 100 : 0
    const barClass = pct >= 80 ? 'bg-danger' : pct >= 50 ? 'bg-warning' : 'bg-accent'
    return { name, ...data, barWidth: pct, barClass }
  })
}
const modelBreakdown = computed(() => breakdown('model'))
const providerBreakdown = computed(() => breakdown('provider'))

const recentLog = computed(() => [...filtered.value].reverse().slice(0, 50))

function formatTime(ts) {
  if (!ts) return '—'
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function researchCitations(entry) {
  const list = entry?.meta?.researchCitations
  return Array.isArray(list) ? list : []
}

function citationLabel(cit) {
  const source = cit?.locationLabel || cit?.sourceId || 'unknown source'
  const state = cit?.inferred ? 'inferred' : cit?.evidenceStatus || 'resolved'
  return `${source} (${state})`
}

function money(v, state) {
  if (state === 'unknown') return 'Unknown'
  const n = Number(v) || 0
  if (n === 0) return '$0.00'
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`
}

function tokens(v, state) {
  if (state === 'unknown') return 'Unknown'
  const n = Number(v) || 0
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  return n.toLocaleString()
}

function clearFilters() {
  filterProvider.value = ''
  filterModel.value = ''
  filterStatus.value = ''
  filterStep.value = ''
  filterRun.value = ''
  filterChapter.value = ''
  filterScene.value = ''
}
</script>

<template>
  <div class="h-full flex flex-col overflow-hidden">
    <BasePanelHeader
      title="Costs"
      icon="dollar-sign"
      :meta="totalCalls ? `${totalCalls} calls` : ''"
    />

    <div class="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
      <BaseSection
        first
        title="This session"
        description="What the AI has spent since the app opened. Local models cost nothing; cloud calls are priced per token."
      >
        <div v-if="loading" class="py-2">
          <Skeleton variant="text" :count="3" />
        </div>

        <BaseAlert v-else-if="loadError" variant="danger" title="Could not load cost data">
          {{ loadError }}
        </BaseAlert>

        <template v-else>
          <p v-if="store.dataSource === 'compat'" class="mb-3 font-ui text-2xs text-text-hint">
            Showing current session entries plus legacy local cost logs (read-only). New calls are
            recorded in the generation call ledger.
          </p>

          <div v-if="entries.length === 0" class="py-2">
            <EmptyState
              icon="dollar-sign"
              title="No cost data yet"
              description="Generation calls will appear here as they run. Token/cost/cache values show Unknown when a provider does not report them."
            />
          </div>

          <template v-else>
            <dl class="grid grid-cols-3 gap-x-4">
              <div>
                <dt class="label-micro text-text-hint mb-1">Cost</dt>
                <dd class="font-ui text-xl tabular-nums text-text-primary">
                  {{ money(sessionTotal) }}
                </dd>
                <p v-if="unknownCostCalls" class="font-ui text-2xs text-text-hint mt-1">
                  {{ unknownCostCalls }} unknown
                </p>
              </div>
              <div>
                <dt class="label-micro text-text-hint mb-1">Tokens</dt>
                <dd class="font-ui text-xl tabular-nums text-text-primary">
                  {{ tokens(totalTokens) }}
                </dd>
                <p class="font-ui text-2xs text-text-hint mt-1">
                  in {{ tokens(totalPromptTokens) }} / out {{ tokens(totalCompletionTokens) }}
                </p>
                <p v-if="unknownTokenCalls" class="font-ui text-2xs text-text-hint">
                  {{ unknownTokenCalls }} unknown
                </p>
              </div>
              <div>
                <dt class="label-micro text-text-hint mb-1">Calls</dt>
                <dd class="font-ui text-xl tabular-nums text-text-primary">{{ totalCalls }}</dd>
                <p v-if="unknownCacheCalls" class="font-ui text-2xs text-text-hint mt-1">
                  {{ unknownCacheCalls }} cache unknown
                </p>
              </div>
            </dl>

            <div class="mt-4 grid grid-cols-2 gap-2">
              <BaseSelect
                v-if="providerOptions.length"
                v-model="filterProvider"
                :options="providerOptions"
                placeholder="All providers"
                size="sm"
                aria-label="Filter by provider"
              />
              <BaseSelect
                v-if="modelOptions.length"
                v-model="filterModel"
                :options="modelOptions"
                placeholder="All models"
                size="sm"
                aria-label="Filter by model"
              />
              <BaseSelect
                v-if="statusOptions.length"
                v-model="filterStatus"
                :options="statusOptions"
                placeholder="All statuses"
                size="sm"
                aria-label="Filter by status"
              />
              <BaseSelect
                v-if="stepOptions.length"
                v-model="filterStep"
                :options="stepOptions"
                placeholder="All steps"
                size="sm"
                aria-label="Filter by step"
              />
              <BaseSelect
                v-if="runOptions.length"
                v-model="filterRun"
                :options="runOptions"
                placeholder="All runs"
                size="sm"
                aria-label="Filter by run"
              />
              <BaseSelect
                v-if="chapterOptions.length"
                v-model="filterChapter"
                :options="chapterOptions"
                placeholder="All chapters"
                size="sm"
                aria-label="Filter by chapter"
              />
              <BaseSelect
                v-if="sceneOptions.length"
                v-model="filterScene"
                :options="sceneOptions"
                placeholder="All scenes"
                size="sm"
                aria-label="Filter by scene"
              />
              <div
                v-if="
                  filterProvider ||
                  filterModel ||
                  filterStatus ||
                  filterStep ||
                  filterRun ||
                  filterChapter ||
                  filterScene
                "
                class="flex items-center"
              >
                <BaseButton variant="ghost" size="sm" icon="x" @click="clearFilters"
                  >Clear filters</BaseButton
                >
              </div>
            </div>
          </template>
        </template>
      </BaseSection>

      <BaseSection
        v-if="!loading && !loadError && modelBreakdown.length > 0"
        title="By model"
        dense
      >
        <div class="space-y-2">
          <div v-for="m in modelBreakdown" :key="m.name" class="flex items-center gap-2 text-xs">
            <span class="font-ui text-text-primary w-28 truncate shrink-0" :title="m.name">{{
              m.name
            }}</span>
            <div class="flex-1 h-1.5 rounded-sm bg-bg-tertiary overflow-hidden">
              <div
                class="h-full rounded-sm transition-all duration-300"
                :class="m.barClass"
                :style="{ width: m.barWidth + '%' }"
              ></div>
            </div>
            <span class="font-ui text-text-hint w-16 text-right shrink-0 tabular-nums">{{
              money(m.totalCost)
            }}</span>
            <span class="font-ui text-text-hint w-10 text-right shrink-0 tabular-nums">{{
              m.count
            }}</span>
          </div>
        </div>
      </BaseSection>

      <BaseSection
        v-if="!loading && !loadError && providerBreakdown.length > 0"
        title="By provider"
        dense
      >
        <div class="space-y-2">
          <div v-for="p in providerBreakdown" :key="p.name" class="flex items-center gap-2 text-xs">
            <span class="font-ui text-text-primary w-28 truncate shrink-0">{{ p.name }}</span>
            <div class="flex-1 h-1.5 rounded-sm bg-bg-tertiary overflow-hidden">
              <div
                class="h-full rounded-sm transition-all duration-300"
                :class="p.barClass"
                :style="{ width: p.barWidth + '%' }"
              ></div>
            </div>
            <span class="font-ui text-text-hint w-16 text-right shrink-0 tabular-nums">{{
              money(p.totalCost)
            }}</span>
            <span class="font-ui text-text-hint w-10 text-right shrink-0 tabular-nums">{{
              p.count
            }}</span>
          </div>
        </div>
      </BaseSection>

      <BaseSection v-if="!loading && !loadError && recentLog.length > 0" title="Recent calls" dense>
        <template #actions>
          <BaseButton variant="ghost" size="sm" icon="trash-2" @click="store.clearSession()"
            >Clear</BaseButton
          >
        </template>
        <div
          class="max-h-[240px] overflow-y-auto scrollbar-thin -mx-1 divide-y divide-border-subtle"
        >
          <div v-for="entry in recentLog" :key="entry.id" class="py-1.5 px-1">
            <div class="flex items-center gap-2 text-2xs font-ui">
              <span class="text-text-hint w-14 shrink-0 tabular-nums">{{
                formatTime(entry.timestamp)
              }}</span>
              <span
                class="text-text-primary w-24 truncate shrink-0"
                :title="entry.model || 'Unknown'"
                >{{ entry.model || 'Unknown' }}</span
              >
              <span class="text-text-hint w-14 truncate shrink-0">{{
                entry.provider || 'Unknown'
              }}</span>
              <span class="text-text-secondary flex-1 truncate">{{
                entry.step || entry.feature || ''
              }}</span>
              <span class="text-text-primary tabular-nums shrink-0">{{
                money(entry.cost, entry.costState)
              }}</span>
              <span class="text-text-hint tabular-nums shrink-0 w-14 text-right">{{
                tokens(entry.totalTokens, entry.tokensState)
              }}</span>
            </div>
            <div
              v-if="researchCitations(entry).length"
              class="mt-0.5 pl-16 font-ui text-2xs text-text-hint truncate"
              data-test="research-citations"
            >
              Sources:
              <span
                v-for="(cit, idx) in researchCitations(entry)"
                :key="idx"
                class="text-text-secondary"
              >
                {{ citationLabel(cit)
                }}<span v-if="idx < researchCitations(entry).length - 1"> · </span>
              </span>
            </div>
          </div>
        </div>
      </BaseSection>
    </div>
  </div>
</template>
