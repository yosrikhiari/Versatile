<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useProjectStore } from '../../stores/projectStore'
import { useManuscriptStore } from '../../stores/manuscriptStore'
import { getAllProjects } from '../../services/dbService'
import SidebarNav from './SidebarNav.vue'
import EditorBreadcrumb from './EditorBreadcrumb.vue'
import CommandPalette from './CommandPalette.vue'
import BaseIcon from '../shared/BaseIcon.vue'
import GoalProgressBar from '../shared/GoalProgressBar.vue'
import ProjectSettingsModal from './ProjectSettingsModal.vue'
import BranchManagerModal from './BranchManagerModal.vue'
import ImportNovelModal from '../import/ImportNovelModal.vue'
import StoryLookupModal from '../storybible/StoryLookupModal.vue'
import CompileManuscript from '../export/CompileManuscript.vue'
import StoryAssistantChat from '../assistant/StoryAssistantChat.vue'
import RecapBanner from './RecapBanner.vue'
import BookAnalysisBanner from '../import/BookAnalysisBanner.vue'
import ContextStatusIndicator from './ContextStatusIndicator.vue'
import GuardrailIndicator from '../../guardrails/reporting/components/GuardrailIndicator.vue'
import NetworkStatusBadge from '../shared/NetworkStatusBadge.vue'
import BranchSwitcher from '../workspace/BranchSwitcher.vue'
import { STORAGE_KEYS } from '../../config/storageKeys'
import { NAV_GROUPS, SYSTEM_ITEMS } from '../../constants/navigation'
import { useLocalStorage } from '../../utils/useLocalStorage'
import { useAuthStore } from '../../stores/authStore'
import { useBranchStore } from '../../stores/branchStore'
import { useTheme } from '../../composables/useTheme'

const projectStore = useProjectStore()

const activePanelName = ref(null)
const flowMode = ref(false)

/**
 * The Generator panel stays mounted once it has been opened (#103). The dock
 * shows one panel at a time, and the panel owns its runs: unmounting it to
 * show Chapters or the Story Bible stopped a Chapter run (its unmount calls
 * `destroy()`) and orphaned an Arc run, which kept writing with no panel able
 * to see or stop it. Hidden, it keeps the run, its options and its stream;
 * leaving the editor still unmounts it and stops whatever is running.
 */
const generatorMounted = ref(false)
watch(activePanelName, (name) => {
  if (name === 'story-generator') generatorMounted.value = true
})
const sidebarOpen = ref(false)
const mainContentRef = ref(null)

// Skip-to-content: move keyboard focus into the editor region, bypassing nav.
function focusMain() {
  mainContentRef.value?.focus()
}
const showProjectSettings = ref(false)
const showStoryLookup = ref(false)
const showCompile = ref(false)
const showImportNovel = ref(false)
const showStoryAssistant = ref(false)
const showBranchManager = ref(false)
const showProjectDropdown = ref(false)
const projects = ref([])

const showCoreLoop = ref(true)
const coreLoopSeen = useLocalStorage(STORAGE_KEYS.CORE_LOOP_SEEN, {
  write: false,
  analyze: false,
  build: false
})

const props = defineProps({
  focusMode: {
    type: Boolean,
    default: false
  }
})

const emit = defineEmits([
  'start-flow',
  'end-flow',
  'export',
  'import',
  'export-pdf',
  'export-rtf',
  'open-settings',
  'open-sync-settings',
  'open-auth',
  'complete-onboarding',
  'create-project',
  'story-navigate',
  'insert-template'
])

const authStore = useAuthStore()
const branchStore = useBranchStore()
const router = useRouter()
const route = useRoute()

const wordCount = computed(() => projectStore.manuscriptWordCount)
const projectName = computed(() => projectStore.currentProjectName)
const projectContextTitle = computed(() => {
  const name = projectStore.currentProjectName || 'Untitled Project'
  const author = projectStore.currentAuthorName
  return author ? `${name} — ${author}` : name
})
const authTitle = computed(() => {
  if (authStore.localUser) {
    const name = authStore.localUser.displayName || authStore.localUser.username
    return authStore.user
      ? `${name} (local) · Server account connected`
      : `${name} · Local account (Settings → Sync for cross-browser)`
  }
  if (authStore.user || authStore.isAuthenticated) {
    return `Signed in as ${authStore.user?.username || 'user'} · Server account`
  }
  return 'Sign in to server account (sync across browsers)'
})

const { isDark: isThemeDark, initTheme, toggleTheme } = useTheme()

// ── Command palette ────────────────────────────────────────────────────────
const showCommandPalette = ref(false)

/**
 * Global actions the palette offers alongside the panels. Panels come from the
 * shared nav definition; these are the things that have no sidebar entry.
 */
const paletteActions = computed(() => [
  {
    id: 'toggle-theme',
    label: isThemeDark.value ? 'Switch to light mode' : 'Switch to dark mode',
    icon: isThemeDark.value ? 'sun' : 'moon'
  },
  { id: 'export', label: 'Export project', icon: 'upload', hint: 'Ctrl+S' },
  {
    id: 'compile-manuscript',
    label: 'Compile manuscript',
    icon: 'layers',
    keywords: ['export', 'docx', 'word', 'epub', 'markdown', 'compile', 'longform']
  },
  { id: 'export-pdf', label: 'Export outline and story bible (PDF)', icon: 'file-text' },
  {
    id: 'export-rtf',
    label: 'Export manuscript (RTF)',
    icon: 'file-text',
    keywords: ['word', 'docx', 'scrivener', 'manuscript']
  },
  { id: 'import', label: 'Import project backup (.json)', icon: 'download', hint: 'Ctrl+I' },
  {
    id: 'read-book',
    label: 'Understand this book',
    icon: 'book-open',
    keywords: ['analyse', 'analyze', 'story bible', 'characters', 'network', 'summaries', 'import']
  },
  {
    id: 'import-novel',
    label: 'Import a novel',
    icon: 'book-open',
    keywords: ['manuscript', 'docx', 'epub', 'txt', 'markdown', 'word', 'upload']
  },
  {
    id: 'insert-template',
    label: 'Insert a template',
    icon: 'layout-template',
    keywords: ['scene', 'chapter', 'opener', 'climax', 'templater', 'pov']
  },
  {
    id: 'story-assistant',
    label: 'Ask your story',
    icon: 'message-circle-question',
    keywords: ['chat', 'question', 'rag', 'assistant', 'answer']
  },
  {
    id: 'story-lookup',
    label: 'Ask the story',
    icon: 'search',
    keywords: ['lookup', 'semantic', 'find', 'search', 'question']
  },
  { id: 'project-settings', label: 'Project settings', icon: 'settings' },
  { id: 'all-projects', label: 'All projects', icon: 'layout-grid', keywords: ['workspace'] }
])

const PALETTE_ACTIONS = {
  'toggle-theme': () => toggleTheme(),
  export: () => emit('export'),
  'export-pdf': () => emit('export-pdf'),
  'export-rtf': () => emit('export-rtf'),
  import: () => emit('import'),
  'read-book': async () => {
    const { useBookAnalysis } = await import('../../composables/useBookAnalysis')
    if (projectStore.currentProjectId) {
      useBookAnalysis()
        .run(projectStore.currentProjectId)
        .catch(() => {})
    }
  },
  'import-novel': () => {
    showImportNovel.value = true
  },
  'project-settings': () => {
    showProjectSettings.value = true
  },
  'story-lookup': () => {
    showStoryLookup.value = true
  },
  'insert-template': () => emit('insert-template'),
  'story-assistant': () => {
    showStoryAssistant.value = true
  },
  'compile-manuscript': () => {
    showCompile.value = true
  },
  'all-projects': () => router.push('/workspace')
}

function runPaletteAction(id) {
  PALETTE_ACTIONS[id]?.()
}

function onGlobalKeydown(event) {
  // Ctrl/⌘-K anywhere, including from inside the manuscript.
  if (event.key?.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    showCommandPalette.value = !showCommandPalette.value
  }
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown)
  initTheme()
  if (coreLoopSeen.value.write && coreLoopSeen.value.analyze && coreLoopSeen.value.build) {
    showCoreLoop.value = false
  }
})

function markCoreLoop(mode) {
  if (!coreLoopSeen.value[mode]) {
    // Re-assign object to trigger customRef setter properly
    coreLoopSeen.value = {
      ...coreLoopSeen.value,
      [mode]: true
    }

    if (coreLoopSeen.value.write && coreLoopSeen.value.analyze && coreLoopSeen.value.build) {
      showCoreLoop.value = false
    }
  }
}

async function loadProjects() {
  projects.value = await getAllProjects(authStore.localUser?.id || null)
}

/**
 * Re-reads the project list every time the menu opens.
 *
 * `loadProjects()` otherwise runs only in `onMounted`, so a project created
 * after this shell mounted — from onboarding, or from the workspace in the same
 * session — never appeared in the switcher until a full reload.
 */
function goToWorkspace() {
  showProjectDropdown.value = false
  router.push('/workspace')
}

async function toggleProjectDropdown() {
  const opening = !showProjectDropdown.value
  showProjectDropdown.value = opening
  if (opening) await loadProjects()
}

function handleAuthClick() {
  if (authStore.localUser) {
    authStore.logout()
    router.push('/login')
  } else if (authStore.user) {
    authStore.logout()
  } else {
    emit('open-auth')
  }
}

async function switchProject(projectId) {
  showProjectDropdown.value = false
  if (projectId === projectStore.currentProjectId) return

  // Navigate rather than loading in place. This used to swap the store's
  // project while leaving the URL on the previous one, so a refresh silently
  // took the writer back to the project they had just left. The route change
  // remounts EditorView, whose `onMounted` does the loading.
  await router.push(`/editor/${projectId}`)
}

function handleCreateProjectClick() {
  showProjectDropdown.value = false
  emit('create-project')
}

function handleBranchSwitch() {
  const mn = useManuscriptStore()
  mn.loadManuscript(projectStore.currentProjectId)
}

function closeAllPanels() {
  activePanelName.value = null
}

function toggleStoryGenerator() {
  activePanelName.value = activePanelName.value === 'story-generator' ? null : 'story-generator'
}

function togglePolish() {
  if (activePanelName.value !== 'polish') {
    activePanelName.value = 'polish'
    markCoreLoop('analyze')
  } else {
    activePanelName.value = null
  }
}

function toggleStoryBible(force) {
  if (force || activePanelName.value !== 'story-bible') {
    activePanelName.value = 'story-bible'
    if (!force) markCoreLoop('build')
  } else {
    activePanelName.value = null
  }
}

function toggleCanvas() {
  activePanelName.value = activePanelName.value === 'canvas' ? null : 'canvas'
}

function toggleOutline() {
  activePanelName.value = activePanelName.value === 'outline' ? null : 'outline'
}

function toggleSections(force) {
  if (force || activePanelName.value !== 'sections') {
    activePanelName.value = 'sections'
  } else {
    activePanelName.value = null
  }
}

function toggleNetwork(force) {
  if (force || activePanelName.value !== 'network') {
    activePanelName.value = 'network'
  } else {
    activePanelName.value = null
  }
}

function toggleTimeline() {
  activePanelName.value = activePanelName.value === 'timeline' ? null : 'timeline'
}

function toggleArchive() {
  activePanelName.value = activePanelName.value === 'archive' ? null : 'archive'
}

function toggleResearch() {
  activePanelName.value = activePanelName.value === 'research' ? null : 'research'
}

function toggleVoiceLab() {
  activePanelName.value = activePanelName.value === 'voice-lab' ? null : 'voice-lab'
}

function toggleWritingRules() {
  activePanelName.value = activePanelName.value === 'writing-rules' ? null : 'writing-rules'
}

function toggleEvidence() {
  activePanelName.value = activePanelName.value === 'evidence' ? null : 'evidence'
}

function toggleKnowledge() {
  activePanelName.value = activePanelName.value === 'knowledge' ? null : 'knowledge'
}

function toggleStatus() {
  activePanelName.value = activePanelName.value === 'status' ? null : 'status'
}

function toggleStoryShape() {
  activePanelName.value = activePanelName.value === 'story-shape' ? null : 'story-shape'
}

function toggleConsistency() {
  activePanelName.value = activePanelName.value === 'consistency' ? null : 'consistency'
}

function toggleBetaReader() {
  activePanelName.value = activePanelName.value === 'beta-reader' ? null : 'beta-reader'
}

function toggleCostDashboard() {
  activePanelName.value = activePanelName.value === 'cost-dashboard' ? null : 'cost-dashboard'
}

function toggleOrchestration() {
  activePanelName.value = activePanelName.value === 'orchestration' ? null : 'orchestration'
}

function toggleSpark() {
  toggleStoryGenerator()
}

function toggleWhatIf() {
  activePanelName.value = activePanelName.value === 'whatif' ? null : 'whatif'
}

function toggleRelated() {
  activePanelName.value = activePanelName.value === 'related' ? null : 'related'
}

function toggleRevise() {
  activePanelName.value = activePanelName.value === 'revise' ? null : 'revise'
}

function toggleFlow() {
  markCoreLoop('write')
  if (flowMode.value) {
    emit('end-flow')
  } else {
    emit('start-flow')
  }
  flowMode.value = !flowMode.value
}

function closeProjectDropdownAndOpen(target) {
  showProjectDropdown.value = false
  if (target === 'settings') showProjectSettings.value = true
}

function handleSidebarNav(name) {
  if (name === 'settings') {
    showProjectSettings.value = true
    return
  }
  if (name === 'human-review') {
    flowMode.value = false
    router.push('/study')
    return
  }
  flowMode.value = false
  const map = {
    'story-generator': toggleStoryGenerator,
    polish: togglePolish,
    'story-bible': toggleStoryBible,
    canvas: toggleCanvas,
    // 'outline' is kept for deep links and the palette: it opens the structure panel.
    outline: toggleSections,
    sections: toggleSections,
    network: toggleNetwork,
    timeline: toggleTimeline,
    archive: toggleArchive,
    research: toggleResearch,
    'voice-lab': toggleVoiceLab,
    'writing-rules': toggleWritingRules,
    evidence: toggleEvidence,
    knowledge: toggleKnowledge,
    status: toggleStatus,
    'story-shape': toggleStoryShape,
    consistency: toggleConsistency,
    'beta-reader': toggleBetaReader,
    whatif: toggleWhatIf,
    related: toggleRelated,
    'cost-dashboard': toggleCostDashboard,
    orchestration: toggleOrchestration
  }
  map[name]?.()
}

function openProjectSettings() {
  showProjectSettings.value = true
}

/** Open a panel for a deep link (`?panel=...`) or status-hub link. */
function openPanel(name) {
  const panel = Array.isArray(name) ? name[0] : name
  if (!panel) return
  const allowed = new Set([
    ...NAV_GROUPS.flatMap((g) => g.items.map((i) => i.panel)),
    ...SYSTEM_ITEMS.map((i) => i.panel),
    'revise'
  ])
  if (!allowed.has(panel)) return
  if (panel === 'settings') {
    showProjectSettings.value = true
    return
  }
  if (panel === 'human-review') {
    router.push('/study')
    return
  }
  flowMode.value = false
  activePanelName.value = panel
}

function openPanelFromQuery(value) {
  const panel = Array.isArray(value) ? value[0] : value
  if (!panel) return
  openPanel(panel)
}

defineExpose({
  openProjectSettings,
  toggleSpark,
  toggleWhatIf,
  toggleRevise,
  toggleStoryGenerator,
  togglePolish,
  toggleStoryBible,
  toggleCanvas,
  toggleOutline,
  toggleSections,
  toggleNetwork,
  toggleResearch,
  toggleVoiceLab,
  toggleWritingRules,
  toggleEvidence,
  toggleKnowledge,
  toggleStatus,
  openPanel,
  toggleStoryShape,
  toggleConsistency,
  toggleBetaReader,
  toggleRelated,
  toggleCostDashboard
})

onMounted(async () => {
  await loadProjects()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
})

watch(
  () => projectStore.currentProjectId,
  (pid) => {
    if (pid) branchStore.initForProject(pid)
  }
)

watch(
  () => route.query.panel,
  (panel) => openPanelFromQuery(panel),
  { immediate: true }
)
</script>

<template>
  <div class="h-full flex flex-col overflow-hidden">
    <a href="#main-content" class="skip-to-content" @click.prevent="focusMain"> Skip to content </a>
    <header
      class="h-12 glass flex items-center justify-between gap-2 px-3 shrink-0 z-10 whitespace-nowrap"
    >
      <div class="flex items-center gap-2">
        <button
          class="md:hidden grid place-items-center w-9 h-9 -ml-1 rounded-lg text-text-hint hover:text-text-primary focus:outline-hidden focus:ring-2 focus:ring-accent transition-colors duration-150"
          title="Open menu"
          @click="sidebarOpen = true"
        >
          <BaseIcon name="menu" :size="18" />
        </button>
        <span
          v-if="flowMode"
          class="flex items-center gap-1.5 px-2.5 py-1 rounded-sm text-2xs font-semibold text-accent cursor-pointer transition-all duration-150"
          style="background: rgb(var(--vers-accent-primary-rgb) / 0.12)"
          @click="toggleFlow"
        >
          <BaseIcon name="play" :size="10" />
          Flow
        </span>

        <div class="relative">
          <button
            class="hover:text-accent focus:outline-hidden focus:ring-2 focus:ring-accent rounded-lg px-2 py-1 text-sm flex items-center gap-1.5 transition-all duration-150 btn-ghost max-w-[44vw] sm:max-w-[16rem]"
            :title="`Switch project: ${projectContextTitle}`"
            @click="toggleProjectDropdown"
          >
            <span class="truncate">{{ projectName || 'Untitled Project' }}</span>
            <BaseIcon name="chevron-down" :size="14" class="opacity-60 shrink-0" />
          </button>
          <Transition name="anim-scale">
            <div
              v-if="showProjectDropdown"
              class="absolute left-0 top-full mt-1 bg-bg-secondary border border-border-subtle rounded-lg shadow-warm-md py-1 z-50 min-w-[220px]"
              @click.stop
            >
              <button
                class="w-full text-left px-3 py-2 text-sm text-accent hover:bg-surface-hover flex items-center gap-2 transition-colors duration-150"
                @click="handleCreateProjectClick"
              >
                <BaseIcon name="plus" :size="14" />
                Create new project
              </button>
              <button
                class="w-full text-left px-3 py-2 text-sm text-text-secondary hover:bg-surface-hover flex items-center gap-2 transition-colors duration-150"
                data-test="import-novel-menu"
                @click="
                  () => {
                    showProjectDropdown = false
                    showImportNovel = true
                  }
                "
              >
                <BaseIcon name="book-open" :size="14" />
                Import a novel
              </button>
              <button
                v-for="project in projects"
                :key="project.id"
                :class="[
                  'w-full text-left px-3 py-2 text-sm hover:bg-surface-hover transition-colors duration-150',
                  project.id === projectStore.currentProjectId
                    ? 'text-accent font-medium'
                    : 'text-text-secondary'
                ]"
                @click="switchProject(project.id)"
              >
                {{ project.name }}
              </button>
              <hr class="my-1 border-border-subtle mx-2" />
              <!--
                The only route back to the project index used to be buried in
                the account popover at the bottom of the sidebar. This menu is
                where someone already goes when they want a different project,
                so the way out belongs here.
              -->
              <button
                class="w-full text-left px-3 py-2 text-sm text-text-secondary hover:bg-surface-hover flex items-center gap-2 transition-colors duration-150"
                @click="goToWorkspace"
              >
                <BaseIcon name="layout-grid" :size="14" />
                All projects
              </button>
              <!-- prettier-ignore -->
              <button
                class="w-full text-left px-3 py-2 text-sm text-text-hint hover:bg-surface-hover flex items-center gap-2 transition-colors duration-150"
                @click="closeProjectDropdownAndOpen('settings')"
              >
                <BaseIcon name="settings" :size="14" />
                Project Settings
              </button>
            </div>
          </Transition>
        </div>

        <!-- The switcher above names the project; this continues the trail into
             the chapter and scene actually being edited. -->
        <EditorBreadcrumb :include-project="false" class="hidden lg:flex" />

        <div class="hidden sm:flex items-center gap-3 text-2xs text-text-hint whitespace-nowrap">
          <span class="tabular-nums font-ui">{{ wordCount.toLocaleString() }} words</span>
          <span v-if="projectStore.displayStreak > 0" class="text-warning flex items-center gap-1">
            <BaseIcon name="flame" :size="11" class="text-warning" />
            {{ projectStore.displayStreak }}
          </span>
        </div>

        <BranchSwitcher
          v-if="projectStore.currentProjectId"
          class="ml-2 hidden sm:flex"
          @switch="handleBranchSwitch"
          @open-manager="showBranchManager = true"
        />
      </div>

      <div class="flex items-center gap-1.5">
        <!-- The shortcut only helps if something tells you it exists. -->
        <button
          class="hidden md:flex items-center gap-1.5 rounded-lg border border-border-subtle px-2 py-1 text-text-hint transition-colors duration-150 hover:border-border-strong hover:text-text-secondary"
          title="Search panels and actions (Ctrl+K)"
          @click="showCommandPalette = true"
        >
          <BaseIcon name="search" :size="13" />
          <kbd class="font-ui text-xs">Ctrl K</kbd>
        </button>
        <NetworkStatusBadge @activate="emit('open-sync-settings')" />
        <!-- Diagnostics and secondary exports leave the 48px row on phones;
             every one of them is still reachable from the palette or Settings. -->
        <ContextStatusIndicator class="hidden sm:flex" />
        <GuardrailIndicator class="hidden sm:flex" />
        <button
          class="hover:text-accent focus:outline-hidden focus:ring-2 focus:ring-accent rounded-lg p-1.5 btn-ghost transition-all duration-150 active:scale-[0.97]"
          :title="isThemeDark ? 'Switch to light mode' : 'Switch to dark mode'"
          @click="toggleTheme"
        >
          <BaseIcon :name="isThemeDark ? 'sun' : 'moon'" :size="16" />
        </button>
        <span
          v-if="projectStore.lastSaved"
          class="text-2xs text-text-hint flex items-center gap-1 mr-1"
        >
          <BaseIcon name="check" :size="9" class="text-success" />
          Saved
        </span>
        <GoalProgressBar
          :current-words="projectStore.dailyWordCount"
          :goal-words="projectStore.dailyGoal"
          @open-settings="showProjectSettings = true"
        />
        <button
          class="hover:text-accent focus:outline-hidden focus:ring-2 focus:ring-accent rounded-lg p-1.5 btn-ghost transition-all duration-150 active:scale-[0.97]"
          title="Export project (Ctrl+S)"
          @click="emit('export')"
          @keydown.enter="emit('export')"
        >
          <BaseIcon name="upload" :size="16" />
        </button>
        <!-- One door to the manuscript. The two buttons this replaces exported
             an outline PDF (no prose) and an RTF of the root document only —
             for a book written in scenes, a title page. -->
        <button
          class="hidden sm:inline-flex hover:text-accent focus:outline-hidden focus:ring-2 focus:ring-accent rounded-lg p-1.5 btn-ghost transition-all duration-150 active:scale-[0.97]"
          title="Compile manuscript (Word, EPUB, PDF, RTF, Markdown)"
          @click="showCompile = true"
        >
          <BaseIcon name="book-open" :size="16" />
        </button>
        <button
          class="hidden sm:inline-flex hover:text-accent focus:outline-hidden focus:ring-2 focus:ring-accent rounded-lg p-1.5 btn-ghost transition-all duration-150 active:scale-[0.97]"
          title="Import project (Ctrl+I)"
          @click="emit('import')"
          @keydown.enter="emit('import')"
        >
          <BaseIcon name="download" :size="16" />
        </button>
        <button
          class="hidden sm:inline-flex hover:text-accent focus:outline-hidden focus:ring-2 focus:ring-accent rounded-lg p-1.5 btn-ghost transition-all duration-150 active:scale-[0.97]"
          :title="authTitle"
          @click="handleAuthClick()"
        >
          <BaseIcon :name="authStore.isAuthenticated ? 'log-in' : 'user'" :size="16" />
        </button>
      </div>
    </header>

    <RecapBanner />
    <BookAnalysisBanner />

    <div class="flex-1 flex overflow-hidden">
      <SidebarNav
        v-show="!focusMode"
        :active-panel="activePanelName"
        :mobile-open="sidebarOpen"
        @navigate="handleSidebarNav"
        @close="sidebarOpen = false"
      />

      <div class="flex-1 flex overflow-hidden relative">
        <main
          id="main-content"
          ref="mainContentRef"
          tabindex="-1"
          aria-label="Manuscript editor"
          class="flex-1 min-w-0 flex flex-col overflow-hidden focus:outline-hidden"
        >
          <div class="flex-1 overflow-hidden">
            <slot name="editor"></slot>
          </div>
          <!-- Polish docks under the manuscript, not beside it: its lenses
               annotate the paragraph that was clicked, so the text has to
               stay in view. The drawer sizes itself (320px, or 50vh expanded). -->
          <Transition name="panel-bottom">
            <div
              v-if="activePanelName === 'polish' && !flowMode && !focusMode"
              key="polish"
              class="bg-bg-secondary border-t border-border-subtle overflow-hidden shrink-0"
            >
              <slot name="polish"></slot>
            </div>
          </Transition>
          <div
            v-if="activePanelName === 'revise' && !flowMode && !focusMode"
            class="flex-1 overflow-hidden transition-all duration-200"
          >
            <slot name="revise"></slot>
          </div>
        </main>

        <!-- tool panels (dock right of the canvas) -->
        <aside
          v-if="generatorMounted"
          v-show="activePanelName === 'story-generator' && !flowMode && !props.focusMode"
          key="story-generator"
          data-panel="story-generator"
          class="tool-panel w-full lg:w-[420px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-y-auto shrink-0 scrollbar-thin"
        >
          <slot name="story-generator"></slot>
        </aside>
        <aside
          v-if="activePanelName === 'story-bible' && !flowMode && !focusMode"
          key="story-bible"
          class="tool-panel w-full lg:w-[600px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-hidden shrink-0"
        >
          <slot name="story-bible"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'canvas' && !flowMode && !focusMode"
          key="canvas"
          class="tool-panel w-full lg:w-[400px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-hidden shrink-0"
        >
          <slot name="canvas"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'outline' && !flowMode && !focusMode"
          key="outline"
          class="tool-panel w-full lg:w-[350px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-hidden shrink-0"
        >
          <slot name="outline"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'sections' && !flowMode && !focusMode"
          key="sections"
          class="tool-panel w-full lg:w-[320px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-hidden shrink-0"
        >
          <slot name="sections"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'network' && !flowMode && !focusMode"
          key="network"
          class="tool-panel w-full lg:w-[900px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-hidden shrink-0"
        >
          <slot name="network"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'timeline' && !flowMode && !focusMode"
          key="timeline"
          class="tool-panel w-full lg:w-[600px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-hidden shrink-0"
        >
          <slot name="timeline"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'voice-lab' && !flowMode && !focusMode"
          key="voice-lab"
          class="tool-panel w-full lg:w-[420px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-y-auto shrink-0 scrollbar-thin"
        >
          <slot name="voice-lab"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'writing-rules' && !flowMode && !focusMode"
          key="writing-rules"
          class="tool-panel w-full lg:w-[460px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-y-auto shrink-0 scrollbar-thin"
        >
          <slot name="writing-rules"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'evidence' && !flowMode && !focusMode"
          key="evidence"
          class="tool-panel w-full lg:w-[720px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-hidden shrink-0"
        >
          <slot name="evidence"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'knowledge' && !flowMode && !focusMode"
          key="knowledge"
          class="tool-panel w-full lg:w-[720px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-hidden shrink-0"
        >
          <slot name="knowledge"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'status' && !flowMode && !focusMode"
          key="status"
          class="tool-panel w-full lg:w-[420px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-hidden shrink-0"
        >
          <slot name="status"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'whatif' && !flowMode && !focusMode"
          key="whatif"
          class="tool-panel w-full lg:w-[380px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-y-auto shrink-0 scrollbar-thin"
        >
          <slot name="whatif"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'related' && !flowMode && !focusMode"
          key="related"
          class="tool-panel w-full lg:w-[360px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-y-auto shrink-0 scrollbar-thin"
        >
          <slot name="related"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'story-shape' && !flowMode && !focusMode"
          key="story-shape"
          class="tool-panel w-full lg:w-[380px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-y-auto shrink-0 scrollbar-thin"
        >
          <slot name="story-shape"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'consistency' && !flowMode && !focusMode"
          key="consistency"
          class="tool-panel w-full lg:w-[380px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-y-auto shrink-0 scrollbar-thin"
        >
          <slot name="consistency"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'beta-reader' && !flowMode && !focusMode"
          key="beta-reader"
          class="tool-panel w-full lg:w-[380px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-y-auto shrink-0 scrollbar-thin"
        >
          <slot name="beta-reader"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'orchestration' && !flowMode && !focusMode"
          key="orchestration"
          class="tool-panel w-full lg:w-[380px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-y-auto shrink-0 scrollbar-thin"
        >
          <slot name="orchestration"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'cost-dashboard' && !flowMode && !focusMode"
          key="cost-dashboard"
          class="tool-panel w-full lg:w-[380px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-y-auto shrink-0 scrollbar-thin"
        >
          <slot name="cost-dashboard"></slot>
        </aside>
        <!-- /tool panels -->

        <!-- panel-right -->
        <aside
          v-if="activePanelName === 'archive' && !flowMode && !focusMode"
          key="archive"
          class="tool-panel w-full lg:w-[320px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-y-auto shrink-0 scrollbar-thin"
        >
          <slot name="archive"></slot>
        </aside>
        <aside
          v-else-if="activePanelName === 'research' && !flowMode && !focusMode"
          key="research"
          class="tool-panel w-full lg:w-[360px] lg:max-w-[calc(100vw-32rem)] bg-bg-secondary border-l border-border-subtle overflow-y-auto shrink-0 scrollbar-thin"
        >
          <slot name="research"></slot>
        </aside>
        <!-- /panel-right -->

        <!-- On phones a panel covers the manuscript entirely; the only way back
             was the hamburger menu and re-tapping the same item. -->
        <button
          v-if="activePanelName && !flowMode && !focusMode"
          type="button"
          class="lg:hidden fixed bottom-4 right-4 z-40 flex items-center gap-1.5 rounded-sm border border-border-subtle bg-bg-elevated px-3.5 py-2.5 text-sm text-text-primary shadow-warm-md focus:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
          @click="closeAllPanels"
        >
          <BaseIcon name="x" :size="16" />
          Back to writing
        </button>
      </div>
    </div>

    <ProjectSettingsModal
      :show="showProjectSettings"
      @close="showProjectSettings = false"
      @open-ai-settings="emit('open-settings')"
    />
    <BranchManagerModal :show="showBranchManager" @close="showBranchManager = false" />
    <ImportNovelModal :show="showImportNovel" @close="showImportNovel = false" />
    <CompileManuscript
      :show="showCompile"
      :project-id="projectStore.currentProjectId"
      @close="showCompile = false"
      @export-pdf="
        () => {
          showCompile = false
          emit('export-pdf')
        }
      "
    />
    <StoryAssistantChat
      :show="showStoryAssistant"
      @close="showStoryAssistant = false"
      @navigate="emit('story-navigate', $event)"
    />
    <StoryLookupModal
      :show="showStoryLookup"
      :project-id="projectStore.currentProjectId"
      @close="showStoryLookup = false"
      @select="emit('story-navigate', $event)"
    />

    <CommandPalette
      v-model:open="showCommandPalette"
      :actions="paletteActions"
      @navigate="handleSidebarNav"
      @action="runPaletteAction"
    />
  </div>
</template>

<style scoped>
/* Adaptive tool panels (M-4.1): below lg a panel overlays the editor full-screen
   instead of squeezing it in a flex row; from lg up it sits inline at its fixed
   width, capped at `calc(100vw - 32rem)` so the sidebar plus a readable editor
   column (≈340px) always survive — a 900px Timeline on a 1024px screen used to
   leave the manuscript five words wide. `shrink-0` on the aside keeps the
   desktop width from collapsing. */
@media (max-width: 1023px) {
  .tool-panel {
    position: absolute;
    inset: 0;
    z-index: 30;
    width: 100% !important;
    max-width: 100% !important;
    box-shadow: 0 0 0 1.5px var(--vers-border-strong);
  }
}

/* Skip-to-content link: off-screen until keyboard-focused, then pinned top-left. */
.skip-to-content {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 100;
  transform: translateY(-120%);
  padding: 0.5rem 1rem;
  margin: 0.5rem;
  border-radius: 2px;
  background: var(--vers-accent-primary);
  color: var(--vers-text-on-accent);
  font-family: var(--vers-font-ui, inherit);
  font-size: 0.8125rem;
  font-weight: 600;
  text-decoration: none;
  box-shadow: 0 0 0 1.5px var(--vers-border-strong);
  transition: transform 0.15s ease;
}
.skip-to-content:focus {
  transform: translateY(0);
  outline: 2px solid var(--vers-text-on-accent);
  outline-offset: 2px;
}
</style>
