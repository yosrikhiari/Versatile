<script setup>
import { computed, ref, watch } from 'vue'
import BasePanelHeader from '../ui/BasePanelHeader.vue'
import BaseSection from '../ui/BaseSection.vue'
import BaseButton from '../ui/BaseButton.vue'
import BaseChip from '../ui/BaseChip.vue'
import BaseAlert from '../ui/BaseAlert.vue'
import BaseField from '../ui/BaseField.vue'
import BaseSelect from '../ui/BaseSelect.vue'
import BaseSegmented from '../ui/BaseSegmented.vue'
import EmptyState from '../shared/EmptyState.vue'
import Skeleton from '../shared/Skeleton.vue'
import { useProjectStore } from '../../stores/projectStore'
import {
  archiveKnowledgeDocument,
  createKnowledgeJob,
  ingestKnowledgeSource,
  listKnowledgeDocuments,
  listKnowledgeJobs,
  recoverInterruptedKnowledgeJobs,
  restoreKnowledgeDocument,
  retryKnowledgeJob,
  runKnowledgeJob
} from '../../services/knowledgeBase'
import { citationsForTrace, createRetrievalInspector } from '../../services/retrievalInspector'
import { extractFileText } from '../../services/pdfExtractorService'

const projectStore = useProjectStore()
const projectId = computed(() => projectStore.currentProjectId)

const loading = ref(true)
const error = ref('')
const documents = ref([])
const jobs = ref([])
const archiveFilter = ref('active')
const registering = ref(false)
const actionError = ref('')
const actionMessage = ref('')
const layoutWarnings = ref([])
const parserPreset = ref('auto')
const busyId = ref(null)
const fileInput = ref(null)

const query = ref('')
const scopeDocId = ref(null)
const recallLoading = ref(false)
const recallError = ref('')
const trace = ref(null)
const citations = ref([])

const STATUS_META = {
  queued: { label: 'Queued', color: 'neutral', icon: 'clock' },
  indexing: { label: 'Indexing', color: 'info', icon: 'loader' },
  ready: { label: 'Ready', color: 'success', icon: 'circle-check' },
  failed: { label: 'Failed', color: 'danger', icon: 'alert-triangle' },
  archived: { label: 'Archived', color: 'neutral', icon: 'archive' }
}

const FILTERS = [
  { value: 'active', label: 'Active' },
  { value: 'archived', label: 'Archived' },
  { value: 'all', label: 'All' }
]

const PDF_PRESETS = [
  { value: 'auto', label: 'Auto' },
  { value: 'general', label: 'General' },
  { value: 'academic', label: 'Academic' },
  { value: 'plain', label: 'Plain' }
]

function setParserPreset(value) {
  parserPreset.value = value
}

function jobLayoutWarnings(job) {
  return Array.isArray(job?.meta?.layoutWarnings)
    ? job.meta.layoutWarnings.filter((warning) => typeof warning === 'string' && warning)
    : []
}

function meta(status) {
  return STATUS_META[status] || STATUS_META.queued
}

const filteredDocuments = computed(() => {
  if (archiveFilter.value === 'active')
    return documents.value.filter((d) => d.kbStatus !== 'archived')
  if (archiveFilter.value === 'archived')
    return documents.value.filter((d) => d.kbStatus === 'archived')
  return documents.value
})

const activeDocuments = computed(() => documents.value.filter((d) => d.kbStatus !== 'archived'))

const scopeOptions = computed(() =>
  activeDocuments.value.map((d) => ({
    value: d.id,
    label: d.title || d.fileName || 'Untitled source'
  }))
)

const latestJobByDoc = computed(() => {
  const map = new Map()
  for (const job of jobs.value) {
    const key = String(job.documentId)
    if (!map.has(key)) map.set(key, job)
  }
  return map
})

function latestJobFor(doc) {
  return latestJobByDoc.value.get(String(doc.id)) || null
}

function needsRetry(doc) {
  if (!doc) return false
  if (doc.kbStatus === 'failed' || doc.kbStatus === 'queued') return true
  if (doc.kbStatus !== 'indexing') return false
  const status = latestJobFor(doc)?.status
  return status !== 'running' && status !== 'queued'
}

function chunkProgressLabel(doc) {
  const total = Number(doc?.chunkCount) || 0
  const indexed = Number(doc?.indexedCount) || 0
  return `${indexed} / ${total} ${total === 1 ? 'chunk' : 'chunks'} indexed`
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    if (projectId.value == null) {
      documents.value = []
      jobs.value = []
      return
    }
    await recoverInterruptedKnowledgeJobs(projectId.value).catch(() => {})
    const [docs, jobRows] = await Promise.all([
      listKnowledgeDocuments(projectId.value, { includeArchived: true }),
      listKnowledgeJobs(projectId.value)
    ])
    documents.value = docs || []
    jobs.value = jobRows || []
    if (
      scopeDocId.value != null &&
      !activeDocuments.value.some((d) => String(d.id) === String(scopeDocId.value))
    ) {
      scopeDocId.value = null
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

function setArchiveFilter(value) {
  archiveFilter.value = value
}

function triggerFileInput() {
  actionError.value = ''
  actionMessage.value = ''
  fileInput.value?.click()
}

async function handleFileChange(event) {
  const files = event.target?.files
  if (!files?.length) return
  const file = files[0]
  actionError.value = ''
  actionMessage.value = ''
  layoutWarnings.value = []
  registering.value = true
  try {
    const extracted = await extractFileText(file, undefined, { preset: parserPreset.value })
    if (extracted?.isScanned) throw new Error('Scanned PDFs have no selectable text.')
    const rawText = String(extracted?.text || '')
    if (!rawText.trim()) throw new Error('This file contains no extractable text.')
    // Keep the exact extracted text when a layout is present so block offsets
    // and the stored text hash stay valid; plain files keep trimmed text.
    const text = extracted?.layout ? rawText : rawText.trim()
    const result = await ingestKnowledgeSource({
      projectId: projectId.value,
      fileName: extracted?.fileName || file.name,
      fileType: String(file.name.split('.').pop() || 'txt').toLowerCase(),
      title: String(file.name).replace(/\.[^.]+$/, ''),
      text,
      ...(extracted?.layout ? { layout: extracted.layout } : {})
    })
    layoutWarnings.value = jobLayoutWarnings(result?.job)
    if (result?.job?.status === 'failed') {
      actionError.value = result.job.error || result.document?.lastError || 'Ingestion failed.'
    } else {
      actionMessage.value = `Registered ${result?.document?.fileName || file.name}.`
    }
    await load()
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err)
  } finally {
    registering.value = false
    if (event.target) event.target.value = ''
  }
}

async function archiveDoc(doc) {
  if (!doc || busyId.value) return
  busyId.value = doc.id
  actionError.value = ''
  actionMessage.value = ''
  try {
    await archiveKnowledgeDocument(doc.id)
    actionMessage.value = `Archived ${doc.fileName}.`
    await load()
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err)
  } finally {
    busyId.value = null
  }
}

async function restoreDoc(doc) {
  if (!doc || busyId.value) return
  busyId.value = doc.id
  actionError.value = ''
  actionMessage.value = ''
  layoutWarnings.value = []
  try {
    const { job } = await restoreKnowledgeDocument(doc.id)
    layoutWarnings.value = jobLayoutWarnings(job)
    if (job?.status === 'failed') {
      actionError.value = job.error || 'Restore failed.'
    } else {
      actionMessage.value = `Restored ${doc.fileName} and queued re-indexing.`
    }
    await load()
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err)
  } finally {
    busyId.value = null
  }
}

async function retryDoc(doc) {
  if (!doc || busyId.value) return
  busyId.value = doc.id
  actionError.value = ''
  actionMessage.value = ''
  layoutWarnings.value = []
  try {
    const latest = latestJobFor(doc)
    let job
    if (latest?.id && (latest.status === 'failed' || latest.status === 'cancelled')) {
      job = await retryKnowledgeJob(latest.id)
    } else {
      const created = await createKnowledgeJob({
        projectId: projectId.value,
        documentId: doc.id,
        kind: 'index'
      })
      job = await runKnowledgeJob(created.id)
    }
    layoutWarnings.value = jobLayoutWarnings(job)
    if (job?.status === 'failed') {
      actionError.value = job.error || 'Indexing failed.'
    } else {
      actionMessage.value = `Re-indexed ${doc.fileName}.`
    }
    await load()
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err)
  } finally {
    busyId.value = null
  }
}

function scoreText(value) {
  return typeof value === 'number' ? value.toFixed(3) : 'Not measured'
}

async function runRecall() {
  const q = String(query.value || '').trim()
  if (!q || recallLoading.value || projectId.value == null) return
  recallLoading.value = true
  recallError.value = ''
  trace.value = null
  citations.value = []
  try {
    const scope = {
      projectId: projectId.value,
      persist: true,
      ...(scopeDocId.value != null ? { documentIds: [scopeDocId.value] } : {})
    }
    const result = await createRetrievalInspector().inspect(q, scope)
    trace.value = result
    citations.value = await citationsForTrace(result)
  } catch (err) {
    recallError.value = err instanceof Error ? err.message : String(err)
  } finally {
    recallLoading.value = false
  }
}

watch(
  projectId,
  () => {
    actionError.value = ''
    actionMessage.value = ''
    trace.value = null
    citations.value = []
    recallError.value = ''
    scopeDocId.value = null
    load()
  },
  { immediate: true }
)

const metaText = computed(() => {
  if (loading.value) return ''
  return documents.value.length
    ? `${documents.value.length} source${documents.value.length === 1 ? '' : 's'}`
    : ''
})
</script>

<template>
  <div class="h-full flex flex-col overflow-hidden" data-test="knowledge-panel">
    <BasePanelHeader title="Knowledge" icon="database" :meta="metaText">
      <template #actions>
        <BaseButton
          variant="ghost"
          size="sm"
          icon="refresh-cw"
          :loading="loading"
          data-test="knowledge-refresh"
          @click="load"
        >
          Refresh
        </BaseButton>
        <BaseButton
          variant="soft"
          size="sm"
          icon="upload"
          :loading="registering"
          data-test="knowledge-register"
          @click="triggerFileInput"
        >
          Register
        </BaseButton>
      </template>
    </BasePanelHeader>
    <input
      ref="fileInput"
      type="file"
      accept=".pdf,.txt,.md,.html,.htm"
      class="hidden"
      data-test="knowledge-file-input"
      @change="handleFileChange"
    />

    <div class="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
      <div v-if="loading" class="px-4 py-4" data-test="knowledge-loading">
        <Skeleton variant="list" :count="4" />
      </div>

      <div v-else-if="error" class="p-4" data-test="knowledge-error">
        <BaseAlert variant="danger" title="Could not load knowledge sources">
          {{ error }}
        </BaseAlert>
        <div class="mt-3">
          <BaseButton variant="secondary" size="sm" icon="rotate-ccw" @click="load">
            Try again
          </BaseButton>
        </div>
      </div>

      <template v-else>
        <div v-if="actionError" class="px-4 pt-4" data-test="knowledge-action-error">
          <BaseAlert variant="danger" title="Knowledge action failed">{{ actionError }}</BaseAlert>
        </div>
        <div v-if="actionMessage" class="px-4 pt-4" data-test="knowledge-action-message">
          <BaseAlert variant="info">{{ actionMessage }}</BaseAlert>
        </div>
        <div v-if="layoutWarnings.length" class="px-4 pt-4" data-test="knowledge-layout-warnings">
          <BaseAlert variant="warning" title="PDF layout notes">
            <ul role="list" class="space-y-1">
              <li v-for="(warning, index) in layoutWarnings" :key="index">{{ warning }}</li>
            </ul>
          </BaseAlert>
        </div>

        <BaseSection
          first
          title="Library"
          description="Imported sources keep explicit queued, indexing, ready, failed and archived states."
        >
          <div class="space-y-2">
            <div class="flex flex-wrap items-center gap-2">
              <BaseSegmented
                :model-value="parserPreset"
                :options="PDF_PRESETS"
                size="sm"
                aria-label="PDF parser preset"
                @update:model-value="setParserPreset"
              />
              <span class="font-ui text-2xs text-text-hint">
                PDF parser preset is heuristic: auto detects general or academic signals; low
                confidence falls back to plain text order.
              </span>
            </div>
            <div class="flex items-center justify-between gap-2">
              <BaseSegmented
                :model-value="archiveFilter"
                :options="FILTERS"
                size="sm"
                aria-label="Filter sources by archive state"
                @update:model-value="setArchiveFilter"
              />
            </div>
          </div>
        </BaseSection>

        <EmptyState
          v-if="!filteredDocuments.length"
          icon="database"
          :title="archiveFilter === 'archived' ? 'No archived sources' : 'No knowledge sources yet'"
          :description="
            archiveFilter === 'archived'
              ? 'Archive a source to see it here.'
              : 'Register a text, Markdown, HTML or PDF source to index it locally. Chunks stay in Dexie; originals prefer OPFS.'
          "
          action-label="Register a source"
          action-icon="upload"
          data-test="knowledge-empty"
          @action="triggerFileInput"
        />

        <ul v-else class="divide-y divide-border-subtle border-t border-border-subtle">
          <li
            v-for="doc in filteredDocuments"
            :key="doc.id"
            class="px-4 py-3 space-y-1.5"
            :data-test="`knowledge-doc-${doc.id}`"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="font-ui text-xs text-text-primary truncate">
                  {{ doc.title || doc.fileName }}
                </p>
                <p class="font-ui text-2xs text-text-hint">
                  {{ chunkProgressLabel(doc) }}
                  <template v-if="doc.storageBackend"> · {{ doc.storageBackend }}</template>
                  <template v-if="doc.failedCount"> · {{ doc.failedCount }} failed</template>
                </p>
              </div>
              <BaseChip :color="meta(doc.kbStatus).color" size="sm">
                {{ meta(doc.kbStatus).label }}
              </BaseChip>
            </div>
            <p
              v-if="doc.lastError"
              class="font-ui text-2xs text-danger leading-4"
              data-test="knowledge-doc-error"
            >
              {{ doc.lastError }}
            </p>
            <div class="flex items-center gap-1.5">
              <BaseButton
                v-if="doc.kbStatus === 'archived'"
                variant="secondary"
                size="sm"
                icon="archive-restore"
                :loading="busyId === doc.id"
                :data-test="`kb-restore-${doc.id}`"
                @click="restoreDoc(doc)"
              >
                Restore
              </BaseButton>
              <template v-else>
                <BaseButton
                  v-if="needsRetry(doc)"
                  variant="secondary"
                  size="sm"
                  icon="rotate-ccw"
                  :loading="busyId === doc.id"
                  :data-test="`kb-retry-${doc.id}`"
                  @click="retryDoc(doc)"
                >
                  Retry index
                </BaseButton>
                <BaseButton
                  variant="ghost"
                  size="sm"
                  icon="archive"
                  :loading="busyId === doc.id"
                  :data-test="`kb-archive-${doc.id}`"
                  @click="archiveDoc(doc)"
                >
                  Archive
                </BaseButton>
              </template>
            </div>
          </li>
        </ul>

        <BaseSection
          title="Recall test"
          description="Inspect what retrieval would select for a query. Explicit runs save the lightweight trace locally without chunk text."
        >
          <div class="space-y-3">
            <BaseField
              v-model="query"
              label="Query"
              placeholder="What should retrieval find?"
              data-test="recall-query"
            />
            <BaseSelect
              v-model="scopeDocId"
              label="Scope"
              :options="scopeOptions"
              placeholder="All sources"
              aria-label="Recall scope"
              data-test="recall-scope"
            />
            <div class="flex items-center gap-2">
              <BaseButton
                variant="primary"
                size="sm"
                icon="play"
                :loading="recallLoading"
                :disabled="!query.trim() || !activeDocuments.length"
                data-test="recall-run"
                @click="runRecall"
              >
                Run recall test
              </BaseButton>
              <span v-if="!activeDocuments.length" class="font-ui text-2xs text-text-hint">
                Register a source first to run a recall test.
              </span>
            </div>

            <div v-if="recallLoading" data-test="recall-loading">
              <Skeleton variant="text" :count="3" />
            </div>
            <BaseAlert v-else-if="recallError" variant="danger" data-test="recall-error">
              {{ recallError }}
            </BaseAlert>

            <div v-else-if="trace" class="space-y-3" data-test="recall-trace">
              <div class="flex flex-wrap items-center gap-2 font-ui text-2xs text-text-hint">
                <BaseChip color="neutral" size="sm">{{ trace.config.retriever }}</BaseChip>
                <span
                  >{{ trace.counts.selected }} selected /
                  {{ trace.counts.candidates }} candidates</span
                >
                <span>· {{ trace.durationMs }} ms</span>
                <span
                  >· tokens {{ trace.budget.usedTokens ?? 'unknown' }} /
                  {{ trace.budget.maxTokens ?? 'unknown' }}</span
                >
                <span v-if="trace.config.embeddingModel">· {{ trace.config.embeddingModel }}</span>
              </div>
              <p
                v-if="trace.persisted"
                class="font-ui text-2xs text-text-secondary"
                data-test="recall-persisted"
              >
                Trace saved locally #{{ trace.persistedTraceId ?? '?' }} (ids, scores and provenance
                only).
              </p>
              <p class="font-ui text-2xs text-warning" data-test="recall-unmeasured">
                Precision / recall: not measured — no human-labelled relevance judgements were
                supplied.
              </p>

              <div v-if="citations.length" data-test="recall-citations">
                <h4 class="label-micro text-text-hint mb-1">Selected sources</h4>
                <ul class="space-y-1.5">
                  <li
                    v-for="cit in citations"
                    :key="cit.chunkId"
                    class="rounded-sm border border-border-subtle p-2"
                  >
                    <p class="font-ui text-2xs text-text-secondary">
                      {{ cit.documentTitle }}<span v-if="cit.heading"> · {{ cit.heading }}</span>
                    </p>
                    <p class="font-ui text-2xs text-text-primary mt-0.5 leading-4">
                      {{ cit.snippet || 'No snippet available.' }}
                    </p>
                  </li>
                </ul>
              </div>

              <div>
                <h4 class="label-micro text-text-hint mb-1">Candidates</h4>
                <ul class="space-y-1.5">
                  <li
                    v-for="cand in trace.candidates"
                    :key="String(cand.chunkId)"
                    class="rounded-sm border border-border-subtle p-2 space-y-1"
                    :data-test="`recall-candidate-${cand.chunkId}`"
                  >
                    <div class="flex items-start justify-between gap-2">
                      <span class="font-ui text-2xs text-text-primary truncate">
                        {{ cand.documentTitle || cand.heading || cand.chunkId }}
                      </span>
                      <BaseChip :color="cand.selected ? 'success' : 'neutral'" size="sm">
                        {{ cand.selected ? 'Selected' : cand.exclusionReason || 'Excluded' }}
                      </BaseChip>
                    </div>
                    <p class="font-ui text-2xs text-text-hint leading-4">
                      lexical {{ scoreText(cand.lexicalScore) }} · semantic
                      {{ scoreText(cand.semanticScore) }} · rrf {{ scoreText(cand.rrfScore) }} ·
                      rerank {{ scoreText(cand.rerankScore) }} · final
                      {{ scoreText(cand.finalScore) }}
                    </p>
                    <p class="font-ui text-2xs text-text-hint">
                      {{ cand.provenance?.sourceKind || 'unknown' }} ·
                      {{ cand.provenance?.sourceId ?? 'unknown id' }}
                    </p>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </BaseSection>
      </template>
    </div>
  </div>
</template>
