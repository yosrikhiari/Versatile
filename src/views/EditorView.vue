<script setup>
import { ref, provide, nextTick, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useFlowSession } from '../composables/useFlowSession'
import { useKeyboardShortcuts } from '../composables/useKeyboardShortcuts'
import { useAppInitialization } from '../composables/useAppInitialization'
import { useExportImport } from '../composables/useExportImport'
import AppShell from '../components/layout/AppShell.vue'
import SettingsModal from '../components/layout/SettingsModal.vue'
import TemplatePicker from '../components/editor/TemplatePicker.vue'
import NewProjectDialog from '../components/layout/NewProjectDialog.vue'
import FlowEditor from '../components/flow/FlowEditor.vue'
import PolishDrawer from '../components/polish/PolishDrawer.vue'
import StoryBiblePanel from '../components/storybible/StoryBiblePanel.vue'
import RevisePanel from '../components/revise/RevisePanel.vue'
import BaseIcon from '../components/shared/BaseIcon.vue'
import BaseAlert from '../components/ui/BaseAlert.vue'
import StoryCanvas from '../components/manuscript/StoryCanvas.vue'
import SubsectionOutline from '../components/manuscript/SubsectionOutline.vue'
import ChapterManager from '../components/manuscript/ChapterManager.vue'
import StoryNetwork from '../components/storybible/StoryNetwork.vue'
import TimelineView from '../components/manuscript/TimelineView.vue'
import SearchOverlay from '../components/manuscript/SearchOverlay.vue'
import ArchiveDrawer from '../components/layout/ArchiveDrawer.vue'
import ResearchPanel from '../components/research/ResearchPanel.vue'
import RelatedPanel from '../components/storybible/RelatedPanel.vue'
import StoryGeneratorPanel from '../components/story/StoryGeneratorPanel.vue'
import VoiceLabPanel from '../components/voice-lab/VoiceLabPanel.vue'
import WritingRulePreviewPanel from '../components/writing-rules/WritingRulePreviewPanel.vue'
import AnalysisEvidencePanel from '../components/analysis/AnalysisEvidencePanel.vue'
import KnowledgePanel from '../components/knowledge/KnowledgePanel.vue'
import ProjectStatusPanel from '../components/status/ProjectStatusPanel.vue'
import StoryShapePanel from '../components/storyshape/StoryShapePanel.vue'
import ConsistencyPanel from '../components/consistency/ConsistencyPanel.vue'
import OrchestrationPanel from '../components/orchestration/OrchestrationPanel.vue'
import BetaReaderPanel from '../components/betareader/BetaReaderPanel.vue'
import WhatIfPanel from '../components/whatif/WhatIfPanel.vue'
import CostDashboard from '../components/cost/CostDashboard.vue'
import ActivityToast from '../components/shared/ActivityToast.vue'
import ActivityDrawer from '../components/shared/ActivityDrawer.vue'
import AuthModal from '../components/auth/AuthModal.vue'
import CharacterBubble from '../components/editor/CharacterBubble.vue'
import CharacterChatSession from '../components/characterchat/CharacterChatSession.vue'
import Modal from '../components/shared/Modal.vue'
import { useBubbleStore } from '../stores/bubbleStore'
import { useProjectStore } from '../stores/projectStore'
import { useManuscriptStore } from '../stores/manuscriptStore'
import { useStoryBibleStore } from '../stores/storyBibleStore'
import { useCharacterChatStore } from '../stores/characterChatStore'

const route = useRoute()
const router = useRouter()
const timer = useFlowSession()

const showSettingsModal = ref(false)
const settingsInitialTab = ref('ai')
const showShortcutsModal = ref(false)
const showNewProject = ref(false)
const showAuthModal = ref(false)

function openSettings(tab = 'ai') {
  settingsInitialTab.value = tab
  showSettingsModal.value = true
}
const polishDrawerRef = ref(null)
const flowEditorRef = ref(null)
const appShell = ref(null)
const showSearchOverlay = ref(false)
const showTemplatePicker = ref(false)
const focusMode = ref(false)
const embeddingBannerDismissed = ref(false)
const consistencyNavigateTarget = ref(null)

function onOpenAuthFromSettings() {
  showSettingsModal.value = false
  showAuthModal.value = true
}

provide('insertAtCursor', (text) => {
  flowEditorRef.value?.insertAtCursor(text)
})

provide('consistencyNavigateTarget', consistencyNavigateTarget)

const bubbleStore = useBubbleStore()
const projectStore = useProjectStore()
const manuscriptStore = useManuscriptStore()
const storyBibleStore = useStoryBibleStore()
const characterChatStore = useCharacterChatStore()
const showCharacterChatModal = ref(false)
const chattingCharacterIds = ref([])
const editorWrapperRef = ref(null)

// Restore persisted chat sessions once the project is known, otherwise the
// in-memory store stays empty and every chat opens as a fresh duplicate
watch(
  () => projectStore.currentProjectId,
  (pid) => {
    if (pid) characterChatStore.loadSessions(pid)
  },
  { immediate: true }
)

watch(
  () => characterChatStore.activeSessionId,
  (newId) => {
    // Another surface may already own the visible chat (StoryBiblePanel
    // claims 'bible' when it opens its modal). Opening here as well produced
    // two live views of one session. Bubble chats arrive unclaimed and open.
    if (newId && characterChatStore.activeSession && characterChatStore.modalClaim !== 'bible') {
      characterChatStore.claimChatModal('editor')
      chattingCharacterIds.value = [...characterChatStore.activeSession.characterIds]
      showCharacterChatModal.value = true
    }
  }
)
const containerWidth = ref(0)
const containerHeight = ref(0)
let resizeObserver = null

async function onDrop(event) {
  const raw = event.dataTransfer.getData('application/json')
  if (!raw) return
  try {
    const entity = JSON.parse(raw)
    if (entity.type !== 'character') return
    const rect = editorWrapperRef.value.getBoundingClientRect()
    const character = storyBibleStore.characters.find((c) => c.id === entity.id)
    if (!character) return
    await bubbleStore.addBubbleFromCharacter(
      character,
      event.clientX - rect.left,
      event.clientY - rect.top,
      projectStore.currentProjectId
    )
  } catch (err) {
    console.warn('[EditorView] Failed to add character bubble:', err)
  }
}

const {
  ollamaAvailable,
  modelNotFound,
  showModelBanner,
  adoptedModel,
  embeddingModelMissing,
  initializeApp,
  checkModelAvailability
} = useAppInitialization()
const {
  importStatus,
  showImportModal,
  handleExport,
  handleExportPDF,
  handleExportRtf,
  handleImport
} = useExportImport()

useKeyboardShortcuts({
  onSearchClose: () => {
    showSearchOverlay.value = false
  },
  onToggleShortcuts: () => {
    showShortcutsModal.value = !showShortcutsModal.value
  },
  onExport: () => {
    showSearchOverlay.value = true
  },
  onImport: handleImport,
  onSave: handleExport,
  onToggleFocusMode: () => {
    focusMode.value = !focusMode.value
  },
  onToggleFlow: (running) => {
    running ? timer.startSession(20) : timer.endSession()
  },
  // Live ref (not `.value`): the shortcut reads it at keypress time so the
  // second `f` ends the session. A snapshot would always restart it.
  timerIsRunning: timer.isRunning,
  onToggleSpark: () => appShell.value?.toggleSpark(),
  onToggleStoryGenerator: () => appShell.value?.toggleStoryGenerator(),
  onTogglePolish: () => appShell.value?.togglePolish(),
  onToggleStoryBible: () => appShell.value?.toggleStoryBible(),
  onToggleRevise: () => appShell.value?.toggleRevise(),
  onToggleCanvas: () => appShell.value?.toggleCanvas(),
  onToggleOutline: () => appShell.value?.toggleOutline(),
  onToggleSections: () => appShell.value?.toggleSections(),
  onToggleNetwork: () => appShell.value?.toggleNetwork(),
  onToggleTimeline: () => appShell.value?.toggleTimeline(),
  onToggleArchive: () => appShell.value?.toggleArchive(),
  onCloseModal: () => {
    showShortcutsModal.value = false
  },
  appShell: appShell.value
})

onMounted(async () => {
  const projectId = Number(route.params.projectId)
  if (projectId) {
    await initializeApp(projectId)
  }
  const wrapper = editorWrapperRef.value
  if (wrapper) {
    containerWidth.value = wrapper.clientWidth
    containerHeight.value = wrapper.clientHeight
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        containerWidth.value = entry.contentRect.width
        containerHeight.value = entry.contentRect.height
      }
    })
    resizeObserver.observe(wrapper)
  }
  watch(
    () => manuscriptStore.storyElements.length,
    () => {
      bubbleStore.loadBubblesFromManuscript(manuscriptStore.storyElements)
    },
    { immediate: true }
  )
})

onBeforeUnmount(() => {
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
  timer.destroy()
})

function handleParagraphClick(text, index) {
  if (polishDrawerRef.value) {
    polishDrawerRef.value.handleParagraphClick(text, index)
  }
}

function handleStartFlow() {
  timer.startSession(20)
}

function handleEndFlow() {
  timer.endSession()
}

function handleOpenChapters() {
  appShell.value?.toggleSections()
}

/**
 * Findings navigate through one shared ref. It is cleared before it is set so
 * the same finding clicked twice (after the writer moved elsewhere) still fires
 * the panel watchers; a ref that does not change does not notify.
 */
function navigateFindingTo(open, payload) {
  open?.(true)
  consistencyNavigateTarget.value = null
  nextTick(() => {
    consistencyNavigateTarget.value = payload
  })
}

/** The Orchestration panel's empty state points at the generator. */
function handleOrchestrationNavigate(panel) {
  if (panel === 'story-generator') appShell.value?.toggleStoryGenerator()
}

function handleStatusNavigate(to) {
  if (typeof to !== 'string') return
  const panelMatch = /[?&]panel=([^&#]+)/.exec(to)
  if (panelMatch) {
    appShell.value?.openPanel(decodeURIComponent(panelMatch[1]))
  }
  if (to !== route.fullPath) router.push(to)
}

function handleConsistencyNavigate(action) {
  if (action.type === 'open-bible') {
    navigateFindingTo(appShell.value?.toggleStoryBible, action.payload)
  } else if (action.type === 'open-section') {
    navigateFindingTo(appShell.value?.toggleSections, action.payload)
  } else if (action.type === 'open-graph') {
    navigateFindingTo(appShell.value?.toggleNetwork, action.payload)
  }
}

/**
 * A Related / Lookup hit: a scene opens in the editor; an entity opens its
 * Story Bible card through the same target the consistency panels use.
 */
function handleStoryNavigate(hit) {
  if (!hit) return
  const id = hit.refId ?? hit.id
  if (hit.kind === 'subsection') {
    const sub = manuscriptStore.subsections.find((s) => String(s.id) === String(id))
    if (sub?.sectionId) manuscriptStore.setActiveSection(sub.sectionId)
    manuscriptStore.setActiveSubsection(sub?.id ?? id)
    return
  }
  if (hit.kind === 'section') {
    appShell.value?.toggleSections(true)
    nextTick(() => {
      consistencyNavigateTarget.value = String(id)
    })
    return
  }
  const prefix = hit.kind === 'character' ? 'char-' : hit.kind === 'location' ? 'loc-' : 'thread-'
  appShell.value?.toggleStoryBible(true)
  nextTick(() => {
    consistencyNavigateTarget.value = `${prefix}${id}`
  })
}

/** Which tab the generator opens on when a panel asks for it ('scene', 'chapter', 'arc'). */
const generatorTab = ref(null)
async function openGeneratorOn(tab) {
  // The Generator stays mounted once opened (#103): clear first so asking for
  // the same tab twice is still a change the panel sees.
  generatorTab.value = null
  await nextTick()
  generatorTab.value = tab || null
  appShell.value?.toggleStoryGenerator?.()
}

function handleBetaReaderNavigate(action) {
  handleConsistencyNavigate(action)
}

function onCharacterChatClose() {
  showCharacterChatModal.value = false
  if (characterChatStore.modalClaim === 'editor') characterChatStore.claimChatModal(null)
  characterChatStore.clearSession()
}
</script>

<template>
  <div class="h-dvh bg-manuscript relative">
    <BaseAlert v-if="!ollamaAvailable" variant="warning" flush>
      Ollama is not reachable at localhost:11434. AI features are disabled. Start your Ollama
      container to enable them.
    </BaseAlert>

    <!-- Two distinct situations, two tones. If the app adopted an installed
         model, that is information (it fixed itself); only when nothing usable
         exists is it a warning. Collapsing both into one alarming banner made
         the self-healing path look broken. -->
    <BaseAlert
      v-if="showModelBanner && modelNotFound && adoptedModel"
      variant="info"
      flush
      dismissible
      @dismiss="showModelBanner = false"
    >
      Default model isn't installed — using
      <span class="font-mono text-text-primary">{{ adoptedModel }}</span> instead. You can change
      this in Settings.
    </BaseAlert>
    <BaseAlert
      v-else-if="showModelBanner && modelNotFound"
      variant="warning"
      flush
      dismissible
      @dismiss="showModelBanner = false"
    >
      AI model not found. Responses may fail — check your Ollama setup in Settings.
    </BaseAlert>

    <!-- A missing embedding model fails silently: writing still works, but
         semantic retrieval returns nothing and scenes are written without their
         research context. The only symptom is worse prose, which the user would
         reasonably blame on the model. Say it out loud. -->
    <BaseAlert
      v-if="embeddingModelMissing && !embeddingBannerDismissed"
      variant="info"
      flush
      dismissible
      @dismiss="embeddingBannerDismissed = true"
    >
      Embedding model
      <span class="font-mono text-text-primary">{{ embeddingModelMissing }}</span> isn't installed —
      semantic search and research retrieval are off. Writing still works.
      <span class="font-mono text-text-hint">ollama pull {{ embeddingModelMissing }}</span>
    </BaseAlert>

    <AppShell
      ref="appShell"
      :focus-mode="focusMode"
      @story-navigate="handleStoryNavigate"
      @insert-template="showTemplatePicker = true"
      @start-flow="handleStartFlow"
      @end-flow="handleEndFlow"
      @export="handleExport"
      @export-pdf="handleExportPDF"
      @export-rtf="handleExportRtf"
      @import="handleImport"
      @open-settings="openSettings('ai')"
      @open-sync-settings="openSettings('sync')"
      @open-auth="showAuthModal = true"
      @create-project="showNewProject = true"
    >
      <template #editor>
        <div
          ref="editorWrapperRef"
          class="relative isolate w-full h-full"
          @dragover.prevent
          @drop.prevent="onDrop"
        >
          <FlowEditor
            ref="flowEditorRef"
            @paragraph-click="handleParagraphClick"
            @open-settings="openSettings('ai')"
            @open-generator="openGeneratorOn"
            @exit-flow="handleEndFlow"
          />
          <CharacterBubble
            v-for="bubble in bubbleStore.bubbles"
            :key="bubble.id"
            :bubble="bubble"
            :container-width="containerWidth"
            :container-height="containerHeight"
          />
        </div>
      </template>

      <template #story-generator>
        <StoryGeneratorPanel
          :initial-tab="generatorTab"
          @open-chapters="handleOpenChapters"
          @open-project-settings="appShell?.openProjectSettings?.()"
        />
      </template>

      <template #polish>
        <PolishDrawer v-if="ollamaAvailable" ref="polishDrawerRef" />
        <div v-else class="p-4 text-center text-text-secondary">
          AI features disabled — Ollama unavailable
        </div>
      </template>

      <template #story-bible>
        <StoryBiblePanel />
      </template>

      <template #revise>
        <RevisePanel />
      </template>

      <template #canvas>
        <StoryCanvas />
      </template>

      <template #outline>
        <SubsectionOutline />
      </template>

      <template #sections>
        <ChapterManager />
      </template>

      <template #network>
        <StoryNetwork />
      </template>

      <template #timeline>
        <!-- A timeline event knows the scene that established it, so clicking one
             opens that scene — the same navigation the consistency and beta-reader
             panels use for their findings. -->
        <TimelineView
          @open-scene="
            handleConsistencyNavigate({ type: 'open-section', payload: { subsectionId: $event } })
          "
        />
      </template>

      <template #archive>
        <ArchiveDrawer />
      </template>
      <template #research>
        <ResearchPanel />
      </template>
      <template #voice-lab>
        <VoiceLabPanel />
      </template>
      <template #writing-rules>
        <WritingRulePreviewPanel />
      </template>
      <template #evidence>
        <AnalysisEvidencePanel @navigate="handleConsistencyNavigate" />
      </template>
      <template #knowledge>
        <KnowledgePanel />
      </template>
      <template #status>
        <ProjectStatusPanel @navigate="handleStatusNavigate" />
      </template>
      <template #related>
        <RelatedPanel @navigate="handleStoryNavigate" />
      </template>
      <template #whatif>
        <WhatIfPanel />
      </template>
      <template #story-shape>
        <StoryShapePanel />
      </template>
      <template #consistency>
        <ConsistencyPanel @navigate="handleConsistencyNavigate" />
      </template>
      <template #beta-reader>
        <BetaReaderPanel v-if="ollamaAvailable" @navigate="handleBetaReaderNavigate" />
        <div v-else class="p-4 text-center text-text-secondary">
          AI features disabled — Ollama unavailable
        </div>
      </template>
      <template #cost-dashboard>
        <CostDashboard />
      </template>
      <template #orchestration>
        <OrchestrationPanel @navigate="handleOrchestrationNavigate" />
      </template>
    </AppShell>

    <NewProjectDialog :show="showNewProject" @close="showNewProject = false" />

    <Transition name="anim-scale">
      <div
        v-if="timer.showSessionEndModal.value"
        class="fixed inset-0 bg-black/40 flex items-center justify-center z-50"
      >
        <div
          class="bg-bg-secondary border border-border-subtle rounded-lg shadow-warm-lg p-8 max-w-md text-center"
        >
          <BaseIcon name="waves" :size="48" class="mb-4 mx-auto text-accent" />
          <h2 class="type-display text-base text-text-primary mb-2">Session complete</h2>
          <p class="text-text-secondary mb-6">
            You wrote {{ timer.sessionWordCountEnd.value }} words.
          </p>
          <div class="flex gap-3">
            <button
              class="flex-1 py-2 btn-primary rounded-lg focus:outline-hidden focus:ring-2 focus:ring-accent"
              @click="timer.startNewSession(20)"
            >
              Start new session
            </button>
            <button
              class="flex-1 py-2 bg-bg-secondary text-text-secondary rounded-lg font-medium hover:bg-surface-hover focus:outline-hidden focus:ring-2 focus:ring-accent"
              @click="timer.dismissModal()"
            >
              Keep writing (no timer)
            </button>
          </div>
        </div>
      </div>
    </Transition>

    <Transition name="anim-scale">
      <div
        v-if="showImportModal"
        class="fixed inset-0 bg-black/40 flex items-center justify-center z-50"
        @click.self="showImportModal = false"
      >
        <div
          class="bg-bg-secondary border border-border-subtle rounded-lg shadow-warm-lg p-8 max-w-md text-center relative"
        >
          <button
            class="absolute top-3 right-3 text-text-secondary hover:text-text-primary transition-colors"
            @click="showImportModal = false"
          >
            <BaseIcon name="x" :size="16" />
          </button>
          <p class="text-text-primary">{{ importStatus }}</p>
        </div>
      </div>
    </Transition>

    <Transition name="anim-scale">
      <div
        v-if="showShortcutsModal"
        class="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
        @click.self="showShortcutsModal = false"
      >
        <div
          class="bg-bg-secondary border border-border-subtle rounded-lg shadow-warm-lg p-6 max-w-lg w-full"
        >
          <div class="flex items-center justify-between mb-4">
            <h2 class="type-display text-sm text-text-primary">Keyboard Shortcuts</h2>
            <button
              class="text-text-secondary hover:text-text-primary text-xl focus:outline-hidden focus:ring-2 focus:ring-accent rounded"
              @click="showShortcutsModal = false"
            >
              &times;
            </button>
          </div>

          <div class="space-y-4">
            <div class="grid grid-cols-2 gap-4">
              <div>
                <h3 class="text-sm font-medium text-accent mb-2">Writing Tools</h3>
                <div class="space-y-2 text-sm">
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Spark (AI)</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">1</kbd>
                  </div>
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Polish</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">2</kbd>
                  </div>
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Story Bible</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">3</kbd>
                  </div>
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Revise</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">4</kbd>
                  </div>
                </div>
              </div>
              <div>
                <h3 class="text-sm font-medium text-accent mb-2">Planning Tools</h3>
                <div class="space-y-2 text-sm">
                  <div class="flex justify-between">
                    <span class="text-text-secondary"> Canvas</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">5</kbd>
                  </div>
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Outline</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">6</kbd>
                  </div>
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Chapters</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">7</kbd>
                  </div>
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Network</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">8</kbd>
                  </div>
                </div>
              </div>
            </div>

            <div class="grid grid-cols-2 gap-4 pt-2 border-t border-border-subtle">
              <div>
                <h3 class="text-sm font-medium text-accent mb-2">Actions</h3>
                <div class="space-y-2 text-sm">
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Story Generator</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">g</kbd>
                  </div>
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Start/Stop Flow</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">f</kbd>
                  </div>
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Export</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">Ctrl+S</kbd>
                  </div>
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Import</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">Ctrl+I</kbd>
                  </div>
                </div>
              </div>
              <div>
                <h3 class="text-sm font-medium text-accent mb-2">General</h3>
                <div class="space-y-2 text-sm">
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Show shortcuts</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">?</kbd>
                  </div>
                  <div class="flex justify-between">
                    <span class="text-text-secondary">Close modal/Escape</span
                    ><kbd class="px-2 py-0.5 bg-bg-secondary rounded text-xs">Esc</kbd>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <SearchOverlay
      v-if="showSearchOverlay"
      :editor="flowEditorRef?.editor"
      @close="showSearchOverlay = false"
    />

    <AuthModal :show="showAuthModal" @close="showAuthModal = false" />

    <SettingsModal
      :show="showSettingsModal"
      :initial-tab="settingsInitialTab"
      @close="showSettingsModal = false"
      @open-auth="onOpenAuthFromSettings"
      @model-changed="checkModelAvailability"
    />

    <TemplatePicker :show="showTemplatePicker" @close="showTemplatePicker = false" />

    <Modal :show="showCharacterChatModal" @close="onCharacterChatClose">
      <CharacterChatSession
        :character-ids="chattingCharacterIds"
        :project-id="projectStore.currentProjectId"
        @close="onCharacterChatClose"
      />
    </Modal>

    <!-- Toasts and confirms are hosted once, in App.vue. A second host here
         rendered every dialog twice (two "Discard" buttons on one question). -->

    <ActivityToast />
    <ActivityDrawer />
  </div>
</template>
