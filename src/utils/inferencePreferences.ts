import {
  getGlobalConfig,
  saveGlobalConfig,
} from './config.js'
import { getOpenAIChatGptModelCatalog } from '../services/oauth/openaiChatgptModels.js'
import { isEnvTruthy } from './envUtils.js'
import {
  getDefaultMainLoopModel,
  getDefaultMainLoopModelSetting,
  parseUserSpecifiedModel,
  renderDefaultModelSetting,
  renderModelName,
  type ModelSetting,
} from './model/model.js'
import { getSettings_DEPRECATED } from './settings/settings.js'
import type { EffortLevel } from 'src/entrypoints/sdk/runtimeTypes.js'

export type InferenceProviderMode =
  | 'anthropic'
  | 'bedrock'
  | 'vertex'
  | 'foundry'
  | 'openai'
  | 'openai-chatgpt-codex'

type ProviderOption = {
  value: InferenceProviderMode
  label: string
  description: string
}

export type OpenAICompatibleBackendWireApi = 'chatCompletions' | 'responses'

export type OpenAICompatibleBackendAuth =
  | { type: 'none' }
  | { type: 'bearerEnv' | 'apiKeyEnv'; envVar: string }

export type OpenAICompatibleBackendConfig = {
  id: string
  name: string
  baseUrl: string
  wireApi: OpenAICompatibleBackendWireApi
  auth?: OpenAICompatibleBackendAuth
  defaultModel?: string
  models?: string[]
  headers?: Record<string, string>
  requestDefaults?: Record<string, unknown>
  reasoningEffortMap?: Partial<Record<EffortLevel, string>>
}

export type OpenAIEndpointCapabilities = {
  supportsTemperature: boolean
  supportsTopP: boolean | 'unknown'
  supportsReasoningEffort: boolean
}

const PROVIDER_OPTIONS: ProviderOption[] = [
  {
    value: 'anthropic',
    label: 'Anthropic',
    description: 'Claude API and Claude subscription login',
  },
  {
    value: 'openai-chatgpt-codex',
    label: 'OpenAI ChatGPT/Codex',
    description: 'Browser OAuth login and chatgpt.com Codex backend',
  },
  {
    value: 'openai',
    label: 'OpenAI-compatible API',
    description: 'API key or bearer token against an OpenAI-style endpoint',
  },
  {
    value: 'bedrock',
    label: 'AWS Bedrock',
    description: 'Claude models via AWS Bedrock credentials',
  },
  {
    value: 'vertex',
    label: 'Google Vertex AI',
    description: 'Claude models via Vertex AI credentials',
  },
  {
    value: 'foundry',
    label: 'Microsoft Foundry',
    description: 'Claude models via Azure Foundry credentials',
  },
]

const OPENAI_MODEL_OPTIONS = [
  'gpt-5.4',
  'gpt-5',
  'gpt-4.1',
  'gpt-4o',
]

function getDefaultOpenAICompatibleModel(): string {
  return getCurrentOpenAICompatibleBackendConfig()?.defaultModel || 'gpt-4o'
}

function getOpenAIChatGptCodexFallbackOptions(): Array<{
  value: string
  label: string
  description: string
}> {
  return OPENAI_MODEL_OPTIONS.map(model => ({
    value: model,
    label: model,
    description:
      model === 'gpt-5.4'
        ? 'Recommended default'
        : 'Try this ChatGPT/Codex model',
  }))
}

function getOpenAIChatGptCodexOptions(): Array<{
  value: string
  label: string
  description: string
}> {
  const { models, defaultModel } = getOpenAIChatGptModelCatalog()
  const visibleModels = models.filter(model => model.pickerVisible)
  if (visibleModels.length === 0) {
    return getOpenAIChatGptCodexFallbackOptions()
  }
  return visibleModels.map(model => ({
    value: model.value,
    label: model.label,
    description:
      model.value === defaultModel
        ? 'Recommended default'
        : model.description || 'Try this ChatGPT/Codex model',
  }))
}

function inferOpenAICompatibleBackendLabel(baseUrl: string | undefined): string {
  if (!baseUrl) return 'OpenAI-compatible API'
  try {
    const url = new URL(baseUrl)
    const host = url.hostname.toLowerCase()
    if (host === 'api.openai.com') return 'OpenAI'
    if (host.includes('openrouter.ai')) return 'OpenRouter'
    if (host.includes('deepseek.com')) return 'DeepSeek'
    if (host === 'localhost' && url.port === '11434') return 'Ollama'
    if (host === '127.0.0.1' && url.port === '11434') return 'Ollama'
    if ((host === 'localhost' || host === '127.0.0.1') && url.port === '8000') {
      return 'vLLM'
    }
  } catch {
    // Ignore invalid URLs and fall through to generic label.
  }
  return 'OpenAI-compatible API'
}

function normalizeOpenAICompatibleBackendConfig(
  id: string,
  config: Record<string, unknown>,
): OpenAICompatibleBackendConfig {
  const name = typeof config.name === 'string' && config.name.trim().length > 0
    ? config.name
    : id
  const baseUrl = typeof config.baseUrl === 'string' ? config.baseUrl : ''
  const wireApi =
    config.wireApi === 'responses' ? 'responses' : 'chatCompletions'

  return {
    id,
    name,
    baseUrl,
    wireApi,
    auth: config.auth as OpenAICompatibleBackendAuth | undefined,
    defaultModel:
      typeof config.defaultModel === 'string' ? config.defaultModel : undefined,
    models: Array.isArray(config.models)
      ? config.models.filter((model): model is string => typeof model === 'string')
      : undefined,
    headers:
      config.headers && typeof config.headers === 'object'
        ? Object.fromEntries(
            Object.entries(config.headers).filter(
              (entry): entry is [string, string] => typeof entry[1] === 'string',
            ),
          )
        : undefined,
    requestDefaults:
      config.requestDefaults && typeof config.requestDefaults === 'object'
        ? (config.requestDefaults as Record<string, unknown>)
        : undefined,
    reasoningEffortMap:
      config.reasoningEffortMap && typeof config.reasoningEffortMap === 'object'
        ? Object.fromEntries(
            Object.entries(config.reasoningEffortMap).filter(
              (entry): entry is [EffortLevel, string] =>
                (entry[0] === 'low' ||
                  entry[0] === 'medium' ||
                  entry[0] === 'high' ||
                  entry[0] === 'max') &&
                typeof entry[1] === 'string',
            ),
          )
        : undefined,
  }
}

const DEFAULT_RESPONSES_EFFORT_MAP: Partial<Record<EffortLevel, string>> = {
  low: 'low',
  medium: 'medium',
  high: 'high',
  max: 'xhigh',
}

const DEFAULT_OPENAI_ENDPOINT_CAPABILITIES: OpenAIEndpointCapabilities = {
  supportsTemperature: true,
  supportsTopP: true,
  supportsReasoningEffort: true,
}

const OPENAI_CHATGPT_CODEX_ENDPOINT_CAPABILITIES: OpenAIEndpointCapabilities = {
  supportsTemperature: false,
  supportsTopP: 'unknown',
  supportsReasoningEffort: true,
}

export function getConfiguredOpenAICompatibleBackends(): OpenAICompatibleBackendConfig[] {
  const rawBackends = getSettings_DEPRECATED().openaiBackends || {}
  return Object.entries(rawBackends).map(([id, config]) =>
    normalizeOpenAICompatibleBackendConfig(id, config as Record<string, unknown>),
  )
}

export function getConfiguredOpenAICompatibleBackend(
  id: string | null | undefined,
): OpenAICompatibleBackendConfig | null {
  if (!id) return null
  return (
    getConfiguredOpenAICompatibleBackends().find(backend => backend.id === id) ||
    null
  )
}

export function getStoredOpenAICompatibleBackend(): string | null {
  return getGlobalConfig().preferredOpenAICompatibleBackend || null
}

export function savePreferredOpenAICompatibleBackend(id: string | null): void {
  saveGlobalConfig(current => ({
    ...current,
    preferredOpenAICompatibleBackend: id || undefined,
  }))
}

export function getStoredOpenAICompatibleBackendModel(
  backendId: string,
): string | null {
  return getGlobalConfig().preferredOpenAICompatibleBackendModels?.[backendId] ?? null
}

export function savePreferredOpenAICompatibleBackendModel(
  backendId: string,
  model: string | null,
): void {
  saveGlobalConfig(current => ({
    ...current,
    preferredOpenAICompatibleBackendModels: {
      ...(current.preferredOpenAICompatibleBackendModels || {}),
      [backendId]: model,
    },
  }))
}

export function getCurrentOpenAICompatibleBackendId(): string | null {
  const stored = getStoredOpenAICompatibleBackend()
  if (stored && getConfiguredOpenAICompatibleBackend(stored)) {
    return stored
  }

  const configuredDefault = getSettings_DEPRECATED().openaiBackend
  if (
    typeof configuredDefault === 'string' &&
    getConfiguredOpenAICompatibleBackend(configuredDefault)
  ) {
    return configuredDefault
  }

  const firstConfigured = getConfiguredOpenAICompatibleBackends()[0]
  return firstConfigured?.id || null
}

export function getCurrentOpenAICompatibleBackendConfig(): OpenAICompatibleBackendConfig | null {
  return getConfiguredOpenAICompatibleBackend(getCurrentOpenAICompatibleBackendId())
}

export function getOpenAICompatibleBackendLabel(): string {
  const configured = getCurrentOpenAICompatibleBackendConfig()
  if (configured) {
    return configured.name
  }
  return inferOpenAICompatibleBackendLabel(process.env.OPENAI_BASE_URL)
}

export function applyOpenAICompatibleBackendSelection(
  id: string,
): { actualModel: string } {
  savePreferredOpenAICompatibleBackend(id)
  const backend = getConfiguredOpenAICompatibleBackend(id)
  const model =
    (backend ? getStoredOpenAICompatibleBackendModel(backend.id) : null) ||
    backend?.defaultModel ||
    getGlobalConfig().preferredProviderModels?.openai ||
    getDefaultProviderModel('openai')

  setRuntimeProviderModel('openai', model)

  return {
    actualModel: getEffectiveInferenceModel('openai'),
  }
}

export function getCurrentResponsesReasoningEffortMap():
  | Partial<Record<EffortLevel, string>>
  | null {
  const provider = getCurrentInferenceProviderMode()
  if (provider === 'openai-chatgpt-codex') {
    return DEFAULT_RESPONSES_EFFORT_MAP
  }

  if (provider !== 'openai') {
    return null
  }

  const backend = getCurrentOpenAICompatibleBackendConfig()
  if (!backend || backend.wireApi !== 'responses') {
    return null
  }

  return backend.reasoningEffortMap || DEFAULT_RESPONSES_EFFORT_MAP
}

export function mapEffortToResponsesReasoning(
  effort: EffortLevel | undefined,
): string | undefined {
  if (!effort) return undefined
  const map = getCurrentResponsesReasoningEffortMap()
  return map?.[effort]
}

export function getCurrentOpenAIEndpointCapabilities(): OpenAIEndpointCapabilities {
  const provider = getCurrentInferenceProviderMode()
  if (provider === 'openai-chatgpt-codex') {
    return OPENAI_CHATGPT_CODEX_ENDPOINT_CAPABILITIES
  }
  return DEFAULT_OPENAI_ENDPOINT_CAPABILITIES
}

export function pruneOpenAIRequestByCapabilities(
  body: Record<string, unknown>,
  capabilities: OpenAIEndpointCapabilities,
): Record<string, unknown> {
  const prunedBody = { ...body }

  if (!capabilities.supportsTemperature) {
    delete prunedBody.temperature
  }

  if (!capabilities.supportsReasoningEffort) {
    const reasoning = prunedBody.reasoning
    if (reasoning && typeof reasoning === 'object' && !Array.isArray(reasoning)) {
      const nextReasoning = { ...(reasoning as Record<string, unknown>) }
      delete nextReasoning.effort
      if (Object.keys(nextReasoning).length === 0) {
        delete prunedBody.reasoning
      } else {
        prunedBody.reasoning = nextReasoning
      }
    }
  }

  return prunedBody
}

export function getInferenceProviderSurfaceLabel(
  provider: InferenceProviderMode,
): string {
  if (provider === 'openai') {
    return getOpenAICompatibleBackendLabel()
  }
  return getInferenceProviderLabel(provider)
}

export function getInferenceProviderOptions(): ProviderOption[] {
  return PROVIDER_OPTIONS
}

function isKnownInferenceProviderMode(
  provider: string | null | undefined,
): provider is InferenceProviderMode {
  return !!provider && PROVIDER_OPTIONS.some(option => option.value === provider)
}

export function isClaudeLikeProviderMode(
  provider: InferenceProviderMode,
): boolean {
  return (
    provider === 'anthropic' ||
    provider === 'bedrock' ||
    provider === 'vertex' ||
    provider === 'foundry'
  )
}

export function isOpenAIProviderMode(
  provider: InferenceProviderMode,
): boolean {
  return provider === 'openai' || provider === 'openai-chatgpt-codex'
}

export function getInferenceProviderLabel(
  provider: InferenceProviderMode,
): string {
  return (
    PROVIDER_OPTIONS.find(option => option.value === provider)?.label || provider
  )
}

export function getDefaultProviderModel(
  provider: InferenceProviderMode,
): string | null {
  switch (provider) {
    case 'openai-chatgpt-codex':
      return getOpenAIChatGptModelCatalog().defaultModel || 'gpt-5.4'
    case 'openai':
      return getDefaultOpenAICompatibleModel()
    default:
      return null
  }
}

export function getOpenAIProviderModelOptions(
  provider: InferenceProviderMode,
): Array<{ value: string; label: string; description: string }> {
  if (provider === 'openai-chatgpt-codex') {
    return getOpenAIChatGptCodexOptions()
  }

  const backend = getCurrentOpenAICompatibleBackendConfig()
  if (provider === 'openai' && backend?.models && backend.models.length > 0) {
    const defaultModel = getDefaultProviderModel(provider)
    return backend.models.map(model => ({
      value: model,
      label: model,
      description:
        model === defaultModel
          ? `Default for ${backend.name}`
          : `Use this ${backend.name} model`,
    }))
  }

  const defaultModel = getDefaultProviderModel(provider)
  return OPENAI_MODEL_OPTIONS.map(model => ({
    value: model,
    label: model,
    description:
      model === defaultModel
        ? 'Recommended default'
        : 'Use this OpenAI-compatible model',
  }))
}

function getExplicitInferenceProviderFromEnv(): InferenceProviderMode | null {
  if (isEnvTruthy(process.env.OPENAI_USE_CHATGPT_OAUTH)) {
    return 'openai-chatgpt-codex'
  }
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_OPENAI)) return 'openai'
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_BEDROCK)) return 'bedrock'
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_VERTEX)) return 'vertex'
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_FOUNDRY)) return 'foundry'
  return null
}

export function getCurrentInferenceProviderMode(): InferenceProviderMode {
  const storedProvider = getGlobalConfig().preferredInferenceProvider
  return (
    getExplicitInferenceProviderFromEnv() ||
    (isKnownInferenceProviderMode(storedProvider) ? storedProvider : null) ||
    'anthropic'
  )
}

export function getStoredProviderModel(
  provider: InferenceProviderMode,
): string | null {
  if (provider === 'openai') {
    const backendId = getCurrentOpenAICompatibleBackendId()
    if (backendId) {
      return getStoredOpenAICompatibleBackendModel(backendId)
    }
  }
  const stored = getGlobalConfig().preferredProviderModels?.[provider]
  return stored ?? null
}

export function getEffectiveInferenceModel(
  provider: InferenceProviderMode,
  currentClaudeLikeModel?: ModelSetting | null,
): string {
  if (provider === 'openai-chatgpt-codex') {
    return (
      process.env.OPENAI_MODEL ||
      getStoredProviderModel(provider) ||
      getDefaultProviderModel(provider) ||
      'gpt-5.4'
    )
  }

  if (provider === 'openai') {
    const backend = getCurrentOpenAICompatibleBackendConfig()
    return (
      process.env.OPENAI_MODEL ||
      (backend ? getStoredOpenAICompatibleBackendModel(backend.id) : null) ||
      getStoredProviderModel(provider) ||
      backend?.defaultModel ||
      getDefaultProviderModel(provider) ||
      'gpt-4o'
    )
  }

  const configuredClaudeLikeModel =
    process.env.ANTHROPIC_MODEL ||
    currentClaudeLikeModel ||
    getStoredProviderModel(provider) ||
    getDefaultMainLoopModelSetting()

  return parseUserSpecifiedModel(configuredClaudeLikeModel)
}

export function getInferenceModelDisplayLabel(input: {
  provider: InferenceProviderMode
  currentClaudeLikeModel?: ModelSetting | null
}): string {
  const actualModel = getEffectiveInferenceModel(
    input.provider,
    input.currentClaudeLikeModel,
  )

  if (isOpenAIProviderMode(input.provider)) {
    return actualModel
  }

  const configuredClaudeLikeModel =
    process.env.ANTHROPIC_MODEL ||
    input.currentClaudeLikeModel ||
    getStoredProviderModel(input.provider)

  if (!configuredClaudeLikeModel) {
    return `${renderModelName(getDefaultMainLoopModel())} (default)`
  }

  return renderDefaultModelSetting(configuredClaudeLikeModel)
}

function clearRuntimeProviderFlags(): void {
  delete process.env.CLAUDE_CODE_USE_BEDROCK
  delete process.env.CLAUDE_CODE_USE_VERTEX
  delete process.env.CLAUDE_CODE_USE_FOUNDRY
  delete process.env.CLAUDE_CODE_USE_OPENAI
  delete process.env.OPENAI_USE_CHATGPT_OAUTH
}

function applyProviderModeToRuntimeEnv(provider: InferenceProviderMode): void {
  clearRuntimeProviderFlags()
  switch (provider) {
    case 'bedrock':
      process.env.CLAUDE_CODE_USE_BEDROCK = '1'
      break
    case 'vertex':
      process.env.CLAUDE_CODE_USE_VERTEX = '1'
      break
    case 'foundry':
      process.env.CLAUDE_CODE_USE_FOUNDRY = '1'
      break
    case 'openai':
      process.env.CLAUDE_CODE_USE_OPENAI = '1'
      break
    case 'openai-chatgpt-codex':
      process.env.CLAUDE_CODE_USE_OPENAI = '1'
      process.env.OPENAI_USE_CHATGPT_OAUTH = '1'
      break
    case 'anthropic':
      break
  }
}

export function setRuntimeProviderModel(
  provider: InferenceProviderMode,
  model: string | null,
): void {
  if (isOpenAIProviderMode(provider)) {
    if (model) {
      process.env.OPENAI_MODEL = model
    } else {
      delete process.env.OPENAI_MODEL
    }
    return
  }

  if (model) {
    process.env.ANTHROPIC_MODEL = model
  } else {
    delete process.env.ANTHROPIC_MODEL
  }
}

export function savePreferredInferenceProvider(
  provider: InferenceProviderMode,
): void {
  saveGlobalConfig(current => ({
    ...current,
    preferredInferenceProvider: provider,
  }))
}

export function savePreferredInferenceModel(
  provider: InferenceProviderMode,
  model: string | null,
): void {
  if (provider === 'openai') {
    const backendId = getCurrentOpenAICompatibleBackendId()
    if (backendId) {
      savePreferredOpenAICompatibleBackendModel(backendId, model)
      return
    }
  }
  saveGlobalConfig(current => ({
    ...current,
    preferredProviderModels: {
      ...(current.preferredProviderModels || {}),
      [provider]: model,
    },
  }))
}

export function setRuntimeInferenceProvider(
  provider: InferenceProviderMode,
): { mainLoopModel: ModelSetting | null; actualModel: string } {
  applyProviderModeToRuntimeEnv(provider)
  if (provider === 'openai') {
    const backendId = getCurrentOpenAICompatibleBackendId()
    if (backendId) {
      savePreferredOpenAICompatibleBackend(backendId)
    }
  }
  setRuntimeProviderModel(provider, getStoredProviderModel(provider))
  return {
    mainLoopModel: isClaudeLikeProviderMode(provider)
      ? getStoredProviderModel(provider)
      : null,
    actualModel: getEffectiveInferenceModel(provider),
  }
}

export function applyInferenceModelSelection(input: {
  provider: InferenceProviderMode
  model: string | null
}): { mainLoopModel: ModelSetting | null; actualModel: string } {
  savePreferredInferenceModel(input.provider, input.model)
  setRuntimeProviderModel(input.provider, input.model)
  return {
    mainLoopModel: isClaudeLikeProviderMode(input.provider) ? input.model : null,
    actualModel: getEffectiveInferenceModel(input.provider, input.model),
  }
}

export function applyPersistedInferencePreferencesToEnv(): void {
  const explicitProvider = getExplicitInferenceProviderFromEnv()
  const storedProvider = getGlobalConfig().preferredInferenceProvider
  const provider =
    explicitProvider ||
    (isKnownInferenceProviderMode(storedProvider) ? storedProvider : null)

  if (provider) {
    applyProviderModeToRuntimeEnv(provider)
  }

  const effectiveProvider = getCurrentInferenceProviderMode()
  if (isOpenAIProviderMode(effectiveProvider)) {
    if (!process.env.OPENAI_MODEL) {
      const stored = getStoredProviderModel(effectiveProvider)
      if (stored) {
        process.env.OPENAI_MODEL = stored
      } else if (effectiveProvider === 'openai') {
        const backend = getCurrentOpenAICompatibleBackendConfig()
        if (backend?.defaultModel) {
          process.env.OPENAI_MODEL = backend.defaultModel
        }
      } else {
        process.env.OPENAI_MODEL = getDefaultProviderModel(effectiveProvider) || 'gpt-5.4'
      }
    }
    return
  }

  if (!process.env.ANTHROPIC_MODEL) {
    const stored = getStoredProviderModel(effectiveProvider)
    if (stored) {
      process.env.ANTHROPIC_MODEL = stored
    }
  }
}

export function parseInferenceProviderMode(
  raw: string,
): InferenceProviderMode | null {
  const normalized = raw.trim().toLowerCase()
  switch (normalized) {
    case 'anthropic':
    case 'claude':
      return 'anthropic'
    case 'bedrock':
    case 'aws':
      return 'bedrock'
    case 'vertex':
    case 'gcp':
      return 'vertex'
    case 'foundry':
    case 'azure':
      return 'foundry'
    case 'openai':
    case 'openai-compatible':
      return 'openai'
    case 'openai-chatgpt-codex':
    case 'chatgpt':
    case 'codex':
      return 'openai-chatgpt-codex'
    default:
      return null
  }
}
