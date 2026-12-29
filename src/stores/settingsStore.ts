import { defineStore } from 'pinia'
import { ref } from 'vue'
import { encrypt, decrypt } from '../services/ollamaService'
import { getAuthHeaders } from '../services/api'
import { PROVIDERS, PROVIDER_DEFAULT, FEATURE_DEFAULTS, EMBEDDING_DEFAULTS } from '../config/ai'
import { aiTestConnection } from '../services/aiService'
import {
  setOllamaEndpoint as setOllamaConfigEndpoint,
  DEFAULT_MODEL as DEFAULT_OLLAMA_MODEL
} from '../config/ollama'
import { STORAGE_KEYS, getApiKeyStorageKey } from '../config/storageKeys'
import { useLocalStorage } from '../utils/useLocalStorage'

const DEFAULT_SETTINGS = {
  ollamaEndpoint: '/ollama',
  // Single source of truth with config/ollama.js. These had drifted apart:
  // generation used dolphin-mistral:7b while the startup banner checked
  // qwen3:8b, so a user who pulled the model the banner named still failed to
  // generate. qwen3 is also on Ollama's Flash-Attention allowlist, so it can
  // take KV-cache quantization; mistral-arch models silently cannot.
  ollamaModel: DEFAULT_OLLAMA_MODEL,
  openaiApiKey: '',
  autoSaveInterval: 5,
  aiProvider: PROVIDER_DEFAULT,
  aiProviderFallback: '',
  aiFallbackChain: [],
  // Keep every model call on this machine.
  //
  // Local-first is already the intent (`PROVIDER_DEFAULT` is Ollama), but that
  // only set the *global* provider — the routing matrix still sent individual
  // features to hosted models whenever a call passed a complexity, which the
  // scene writer does every time. That silently made a local-only user's novel
  // depend on an Anthropic key they never had.
  //
  // This is the switch that says so out loud, so nothing has to infer intent
  // from whether an API key happens to be missing.
  localOnly: true,
  embeddingProvider: EMBEDDING_DEFAULTS.provider,
  embeddingModel: EMBEDDING_DEFAULTS.model,
  embeddingThreshold: EMBEDDING_DEFAULTS.threshold,
  // Analysis tier controls whether and when manuscript analysis escalates to cloud.
  // 'local' (default) — all analysis runs locally, never leaves device
  // 'cloud-on-demand' — user explicitly triggers cloud audit per operation
  // 'cloud-audit' — background cloud audits, only for projects whose own
  // `cloudAuditOptIn` row field is true
  analysisTier: 'local',
  // Cloud-audit consent is NOT a browser setting. It is stored per project
  // (`projectStore.cloudAuditOptIn`) so one book cannot inherit another's
  // decision; see projectStore.loadProject / setCloudAuditOptIn.
  // Chapter generation gets its own pipeline, its own delegator and its own
  // acceptance gate. The flag is the zero-deploy way back: turning it off
  // hides the Chapter tab and leaves the arc path exactly as it was.
  enableChapterGeneration: true,
  // Writing rule packs (P2): compile enabled scoped rules/examples into
  // prompt constraints and deterministic checks. Warn-first; off by default.
  writingRulesEnabled: false,
  // Cloudflare Workers AI account ID. The API token is the secret (stored per
  // provider like every other key); the account ID only addresses the URL, so
  // it lives here in plain settings next to the Ollama endpoint.
  cloudflareAccountId: '',
  // Background sync push interval (seconds) for authenticated server sync.
  // Bounded in setter/engine (10–300s). Default 30s preserves prior behavior.
  syncFlushIntervalSec: 30,
  // Which writing orchestrator a one-click run uses (useVolumeStoryGenerator).
  //   'legacy'    — the anchor-first parallel strategy, unchanged.
  //   'langgraph' — the multi-agent graph (writing/graphStrategy.ts): Writer and
  //                 Critic on separate device lanes, an Editor deciding each step,
  //                 checkpoints per superstep. Its `mode` is below.
  // Default stays legacy until the graph path has a real run behind it.
  orchestrator: 'legacy' as 'legacy' | 'langgraph',
  //   'workflow' — the Editor is a pure function (the legacy order).
  //   'agentic'  — the Editor is a model choosing among legal moves.
  orchestratorMode: 'workflow' as 'workflow' | 'agentic'
}

export const useSettingsStore = defineStore('settings', () => {
  const ollamaEndpoint = ref(DEFAULT_SETTINGS.ollamaEndpoint)
  const ollamaModel = ref(DEFAULT_SETTINGS.ollamaModel)
  const openaiApiKey = ref(DEFAULT_SETTINGS.openaiApiKey)
  const autoSaveInterval = ref(DEFAULT_SETTINGS.autoSaveInterval)
  const aiProvider = ref(DEFAULT_SETTINGS.aiProvider)
  const aiProviderFallback = ref(DEFAULT_SETTINGS.aiProviderFallback)
  const aiFallbackChain = ref<any[]>(DEFAULT_SETTINGS.aiFallbackChain)
  const localOnly = ref(DEFAULT_SETTINGS.localOnly)
  const embeddingProvider = ref(DEFAULT_SETTINGS.embeddingProvider)
  const embeddingModel = ref(DEFAULT_SETTINGS.embeddingModel)
  const embeddingThreshold = ref(DEFAULT_SETTINGS.embeddingThreshold)
  const cloudflareAccountId = ref(DEFAULT_SETTINGS.cloudflareAccountId)
  const analysisTier = ref(DEFAULT_SETTINGS.analysisTier)
  const enableChapterGeneration = ref(DEFAULT_SETTINGS.enableChapterGeneration)
  const writingRulesEnabled = ref(DEFAULT_SETTINGS.writingRulesEnabled)
  const syncFlushIntervalSec = ref(DEFAULT_SETTINGS.syncFlushIntervalSec)
  const orchestrator = ref<'legacy' | 'langgraph'>(DEFAULT_SETTINGS.orchestrator)
  const orchestratorMode = ref<'workflow' | 'agentic'>(DEFAULT_SETTINGS.orchestratorMode)

  const featureModels = useLocalStorage<Record<string, any>>(STORAGE_KEYS.FEATURE_MODELS, {})

  function getFeatureDefault(feature: any) {
    return FEATURE_DEFAULTS[feature] || { provider: null, model: null }
  }

  function resolveFeatureProvider(feature: any) {
    const override = featureModels.value[feature]
    if (override?.provider && override.provider !== 'default') return override.provider
    return aiProvider.value
  }

  function resolveFeatureModel(feature: any) {
    const override = featureModels.value[feature]
    if (override?.model) return override.model
    const def = getFeatureDefault(feature)
    if (def.model) return def.model
    return null
  }

  function loadSettings() {
    try {
      // STORAGE_KEYS ref
      const stored = localStorage.getItem(STORAGE_KEYS.SETTINGS)
      if (stored) {
        const data = JSON.parse(stored)
        if (data.ollamaEndpoint) {
          ollamaEndpoint.value = data.ollamaEndpoint
          setOllamaConfigEndpoint(data.ollamaEndpoint)
        }
        if (data.ollamaModel) ollamaModel.value = data.ollamaModel
        if (data.autoSaveInterval) autoSaveInterval.value = data.autoSaveInterval
        if (data.aiProvider) aiProvider.value = data.aiProvider
        if (data.aiProviderFallback) aiProviderFallback.value = data.aiProviderFallback
        // Migrate old single fallback to chain
        if (data.aiFallbackChain) {
          aiFallbackChain.value = data.aiFallbackChain
        } else if (data.aiProviderFallback && data.aiProviderFallback !== 'none') {
          aiFallbackChain.value = [data.aiProviderFallback]
        }
        // Explicit `!== undefined`: `false` is a real choice a user made, and
        // truthiness would silently reset it to the default on every load.
        if (data.localOnly !== undefined) localOnly.value = !!data.localOnly
        if (data.embeddingProvider) embeddingProvider.value = data.embeddingProvider
        if (data.embeddingModel) embeddingModel.value = data.embeddingModel
        if (data.embeddingThreshold !== undefined)
          embeddingThreshold.value = data.embeddingThreshold
        if (typeof data.cloudflareAccountId === 'string')
          cloudflareAccountId.value = data.cloudflareAccountId
        if (data.analysisTier) analysisTier.value = data.analysisTier
        if (data.syncFlushIntervalSec !== undefined) {
          const n = Number(data.syncFlushIntervalSec)
          if (Number.isFinite(n)) syncFlushIntervalSec.value = Math.min(300, Math.max(10, n))
        }
        // Explicit `!== undefined` for the same reason as `localOnly`: turning
        // the flag off is a real choice, and truthiness would undo it on load.
        if (data.orchestrator === 'legacy' || data.orchestrator === 'langgraph')
          orchestrator.value = data.orchestrator
        if (data.orchestratorMode === 'workflow' || data.orchestratorMode === 'agentic')
          orchestratorMode.value = data.orchestratorMode
        if (data.enableChapterGeneration !== undefined)
          enableChapterGeneration.value = !!data.enableChapterGeneration
        if (data.writingRulesEnabled !== undefined)
          writingRulesEnabled.value = !!data.writingRulesEnabled
      }

      // STORAGE_KEYS ref
      const encryptedKey = localStorage.getItem(STORAGE_KEYS.OPENAI_KEY)
      if (encryptedKey) {
        decrypt(encryptedKey)
          .then(function (k) {
            openaiApiKey.value = k
          })
          .catch(function () {
            openaiApiKey.value = ''
          })
      }

      // featureModels loaded reactively via useLocalStorage
    } catch (e) {
      console.warn('Failed to load settings:', e)
    }
  }

  function saveSettings() {
    try {
      // STORAGE_KEYS ref
      localStorage.setItem(
        STORAGE_KEYS.SETTINGS,
        JSON.stringify({
          ollamaEndpoint: ollamaEndpoint.value,
          ollamaModel: ollamaModel.value,
          openaiApiKey: openaiApiKey.value,
          autoSaveInterval: autoSaveInterval.value,
          aiProvider: aiProvider.value,
          aiProviderFallback: aiProviderFallback.value,
          aiFallbackChain: aiFallbackChain.value,
          localOnly: localOnly.value,
          embeddingProvider: embeddingProvider.value,
          embeddingModel: embeddingModel.value,
          embeddingThreshold: embeddingThreshold.value,
          cloudflareAccountId: cloudflareAccountId.value,
          analysisTier: analysisTier.value,
          enableChapterGeneration: enableChapterGeneration.value,
          writingRulesEnabled: writingRulesEnabled.value,
          syncFlushIntervalSec: syncFlushIntervalSec.value,
          orchestrator: orchestrator.value,
          orchestratorMode: orchestratorMode.value
        })
      )
    } catch (e) {
      console.warn('Failed to save settings:', e)
    }
  }

  function setOllamaEndpoint(url: any) {
    ollamaEndpoint.value = url
    setOllamaConfigEndpoint(url)
    saveSettings()
  }

  function setOllamaModel(model: any) {
    ollamaModel.value = model
    saveSettings()
  }

  async function setOpenaiApiKey(key: any) {
    openaiApiKey.value = key
    if (key) {
      localStorage.setItem(STORAGE_KEYS.OPENAI_KEY, await encrypt(key))
    } else {
      localStorage.removeItem(STORAGE_KEYS.OPENAI_KEY)
    }
    saveSettings()
  }

  function setAutoSaveInterval(minutes: any) {
    autoSaveInterval.value = minutes
    saveSettings()
  }

  function setSyncFlushIntervalSec(seconds: number | string | null | undefined) {
    const n = Number(seconds)
    if (!Number.isFinite(n)) return
    syncFlushIntervalSec.value = Math.min(300, Math.max(10, Math.round(n)))
    saveSettings()
    // Lazy import avoids pulling sync-engine (and its vue/reactive deps) into
    // every settingsStore consumer; also prevents partial vue mocks in tests
    // from breaking unrelated module graphs.
    import('../services/sync-engine')
      .then(({ getSyncEngine }) => {
        getSyncEngine().setFlushIntervalMs(syncFlushIntervalSec.value * 1000)
      })
      .catch(() => {
        // engine not initialized (e.g., local-only session) — setting persists
      })
  }

  function setAIProvider(provider: any) {
    aiProvider.value = provider
    saveSettings()
  }

  function setAIProviderFallback(fallback: any) {
    aiProviderFallback.value = fallback
    saveSettings()
  }

  function setAIFallbackChain(chain: any) {
    aiFallbackChain.value = chain
    saveSettings()
  }

  function setLocalOnly(value: any) {
    localOnly.value = !!value
    saveSettings()
  }

  function setOrchestrator(value: 'legacy' | 'langgraph') {
    orchestrator.value = value === 'langgraph' ? 'langgraph' : 'legacy'
    saveSettings()
  }

  function setOrchestratorMode(value: 'workflow' | 'agentic') {
    orchestratorMode.value = value === 'agentic' ? 'agentic' : 'workflow'
    saveSettings()
  }

  function setFeatureModel(feature: any, provider: any, model: any) {
    featureModels.value = {
      ...featureModels.value,
      [feature]: { provider: provider || 'default', model: model || null }
    }
    saveSettings()
  }

  async function getStoredApiKey(provider: any) {
    // Try backend first (legacy: backend used to return { key }).
    // Since Phase 0 hardening it returns { configured, hint } only —
    // the plaintext secret never leaves the server. Fall through to local copy.
    try {
      const headers = getAuthHeaders()
      if (headers.Authorization) {
        const res = await fetch('/api/apikeys/' + provider, { headers })
        if (res.ok) {
          const data = await res.json()
          if (data.key) return data.key
          // New masked shape { configured, hint }: secret stays server-side —
          // fall through to the local copy for the browser-direct path.
        }
      }
    } catch {
      // fall through
    }

    const encrypted = localStorage.getItem(getApiKeyStorageKey(provider))
    if (!encrypted) return ''
    try {
      return await decrypt(encrypted)
    } catch {
      return ''
    }
  }

  async function setStoredApiKey(provider: any, key: any) {
    const encrypted = key ? await encrypt(key) : ''
    if (key) {
      localStorage.setItem(getApiKeyStorageKey(provider), encrypted)
    } else {
      localStorage.removeItem(getApiKeyStorageKey(provider))
    }

    // Sync to backend if authenticated
    try {
      const headers = getAuthHeaders()
      if (headers.Authorization) {
        if (key) {
          await fetch('/api/apikeys/' + provider, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify({ key })
          })
        } else {
          await fetch('/api/apikeys/' + provider, {
            method: 'DELETE',
            headers
          })
        }
      }
    } catch {
      // silently fail — localStorage is the fallback
    }
  }

  function setEmbeddingProvider(provider: any) {
    embeddingProvider.value = provider
    saveSettings()
  }

  function setEmbeddingModel(model: any) {
    embeddingModel.value = model
    saveSettings()
  }

  function setEmbeddingThreshold(threshold: any) {
    embeddingThreshold.value = threshold
    saveSettings()
  }

  function setCloudflareAccountId(accountId: string) {
    cloudflareAccountId.value = (accountId || '').trim()
    saveSettings()
  }

  function setAnalysisTier(tier: string) {
    if (['local', 'cloud-on-demand', 'cloud-audit'].includes(tier)) {
      analysisTier.value = tier
      saveSettings()
    }
  }

  function setEnableChapterGeneration(value: any) {
    enableChapterGeneration.value = !!value
    saveSettings()
  }

  function setWritingRulesEnabled(value: boolean) {
    writingRulesEnabled.value = !!value
    saveSettings()
  }

  function resetToDefaults() {
    ollamaEndpoint.value = DEFAULT_SETTINGS.ollamaEndpoint
    setOllamaConfigEndpoint(DEFAULT_SETTINGS.ollamaEndpoint)
    ollamaModel.value = DEFAULT_SETTINGS.ollamaModel
    openaiApiKey.value = ''
    autoSaveInterval.value = DEFAULT_SETTINGS.autoSaveInterval
    aiProvider.value = DEFAULT_SETTINGS.aiProvider
    aiProviderFallback.value = DEFAULT_SETTINGS.aiProviderFallback
    aiFallbackChain.value = DEFAULT_SETTINGS.aiFallbackChain
    localOnly.value = DEFAULT_SETTINGS.localOnly
    embeddingProvider.value = DEFAULT_SETTINGS.embeddingProvider
    embeddingModel.value = DEFAULT_SETTINGS.embeddingModel
    embeddingThreshold.value = DEFAULT_SETTINGS.embeddingThreshold
    analysisTier.value = DEFAULT_SETTINGS.analysisTier
    orchestrator.value = DEFAULT_SETTINGS.orchestrator
    orchestratorMode.value = DEFAULT_SETTINGS.orchestratorMode
    enableChapterGeneration.value = DEFAULT_SETTINGS.enableChapterGeneration
    writingRulesEnabled.value = DEFAULT_SETTINGS.writingRulesEnabled
    syncFlushIntervalSec.value = DEFAULT_SETTINGS.syncFlushIntervalSec
    featureModels.value = {}
    saveSettings()
  }

  async function testOllamaConnection() {
    try {
      const response = await fetch(`${ollamaEndpoint.value}/api/tags`, {
        method: 'GET',
        headers: { Accept: 'application/json' }
      })
      if (response.ok) {
        return { success: true, message: 'Connection successful' }
      }
      return { success: false, message: `Server returned ${response.status}` }
    } catch (err) {
      return { success: false, message: (err as any).message }
    }
  }

  // Tests exactly what the caller passes: the Settings tab hands over the
  // currently typed input so Test verifies the pasted value, not the last
  // saved one. Empty override falls back to the stored key. Nothing here
  // saves — saving stays exclusively in setStoredApiKey/saveAllSettings.
  async function testProviderConnection(
    provider: any,
    keyOverride?: string,
    accountIdOverride?: string
  ) {
    if (provider === PROVIDERS.OLLAMA) {
      return await testOllamaConnection()
    }
    const key = keyOverride?.trim() || (await getStoredApiKey(provider))
    if (!key) {
      return { success: false, message: 'No API key configured' }
    }
    const accountId =
      provider === PROVIDERS.CLOUDFLARE
        ? accountIdOverride?.trim() || cloudflareAccountId.value
        : undefined
    if (provider === PROVIDERS.CLOUDFLARE && !accountId) {
      return { success: false, message: 'No Cloudflare account ID configured' }
    }
    try {
      const ok = await aiTestConnection(provider, key, accountId)
      return ok
        ? { success: true, message: 'Connection successful' }
        : { success: false, message: 'Connection failed' }
    } catch (err) {
      return { success: false, message: (err as any).message }
    }
  }

  loadSettings()

  return {
    ollamaEndpoint,
    ollamaModel,
    openaiApiKey,
    autoSaveInterval,
    aiProvider,
    aiProviderFallback,
    aiFallbackChain,
    localOnly,
    embeddingProvider,
    embeddingModel,
    embeddingThreshold,
    cloudflareAccountId,
    setCloudflareAccountId,
    // Exported alongside its setter. Without it `settings.analysisTier` was
    // undefined at runtime, so canUseCloudEscalation's `!== 'local'` test was
    // always true: a user who chose the local tier still had cloud escalation
    // enabled, and getAnalysisTier() returned undefined. Only tsc noticed.
    analysisTier,
    enableChapterGeneration,
    setEnableChapterGeneration,
    writingRulesEnabled,
    setWritingRulesEnabled,
    syncFlushIntervalSec,
    setSyncFlushIntervalSec,
    orchestrator,
    orchestratorMode,
    setOrchestrator,
    setOrchestratorMode,
    featureModels,
    resolveFeatureProvider,
    resolveFeatureModel,
    loadSettings,
    saveSettings,
    setOllamaEndpoint,
    setOllamaModel,
    setOpenaiApiKey,
    setAutoSaveInterval,
    setAIProvider,
    setAIProviderFallback,
    setAIFallbackChain,
    setLocalOnly,
    setFeatureModel,
    getStoredApiKey,
    setStoredApiKey,
    setEmbeddingProvider,
    setEmbeddingModel,
    setEmbeddingThreshold,
    setAnalysisTier,
    resetToDefaults,
    testOllamaConnection,
    testProviderConnection
  }
})
