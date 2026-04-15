import chalk from 'chalk'
import * as React from 'react'
import { ProviderPicker } from '../../components/ProviderPicker.js'
import { COMMON_HELP_ARGS, COMMON_INFO_ARGS } from '../../constants/xml.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../../services/analytics/index.js'
import { useAppState, useSetAppState } from '../../state/AppState.js'
import type { LocalJSXCommandCall } from '../../types/command.js'
import { getOpenAIChatGptAuthSnapshotSync } from '../../services/oauth/openaiChatgpt.js'
import {
  getConfiguredOpenAICompatibleBackends,
  getCurrentInferenceProviderMode,
  getInferenceModelDisplayLabel,
  getInferenceProviderLabel,
  getInferenceProviderSurfaceLabel,
  isClaudeLikeProviderMode,
  parseInferenceProviderMode,
  savePreferredInferenceProvider,
  setRuntimeInferenceProvider,
  type InferenceProviderMode,
} from '../../utils/inferencePreferences.js'
import { isFastModeEnabled, isFastModeSupportedByModel } from '../../utils/fastMode.js'

function getProviderSelectionGuidance(
  provider: InferenceProviderMode,
): string | null {
  if (provider === 'openai-chatgpt-codex') {
    return getOpenAIChatGptAuthSnapshotSync()
      ? null
      : 'Run /login to sign in with your ChatGPT account.'
  }

  if (provider === 'openai') {
    const configuredBackends = getConfiguredOpenAICompatibleBackends()
    if (configuredBackends.length > 0) {
      return 'Run /backend to pick one of your configured OpenAI-compatible backends.'
    }
    const missing: string[] = []
    if (!process.env.OPENAI_BASE_URL) {
      missing.push('OPENAI_BASE_URL')
    }
    if (!process.env.OPENAI_API_KEY && !process.env.OPENAI_AUTH_TOKEN) {
      missing.push('OPENAI_API_KEY or OPENAI_AUTH_TOKEN')
    }
    if (!process.env.OPENAI_MODEL) {
      missing.push('OPENAI_MODEL')
    }
    if (missing.length === 0) {
      return null
    }
    return `Set ${missing.join(', ')} to configure your OpenAI-compatible backend.`
  }

  return null
}

function applyProviderChange(input: {
  provider: InferenceProviderMode
  setAppState: ReturnType<typeof useSetAppState>
  onDone: (message?: string) => void
}): void {
  const { provider, setAppState, onDone } = input
  savePreferredInferenceProvider(provider)
  const applied = setRuntimeInferenceProvider(provider)
  const isClaudeLike = isClaudeLikeProviderMode(provider)

  setAppState(prev => ({
    ...prev,
    inferenceProviderMode: provider,
    inferenceProviderModel: applied.actualModel,
    mainLoopModel: isClaudeLike ? applied.mainLoopModel : null,
    mainLoopModelForSession: null,
    ...(isFastModeEnabled() && (!isClaudeLike || !isFastModeSupportedByModel(applied.mainLoopModel))
      ? { fastMode: false }
      : {}),
  }))

  const guidance = getProviderSelectionGuidance(provider)
  onDone(
    guidance
      ? `Set provider to ${chalk.bold(getInferenceProviderSurfaceLabel(provider))} using ${chalk.bold(applied.actualModel)}\n${guidance}`
      : `Set provider to ${chalk.bold(getInferenceProviderSurfaceLabel(provider))} using ${chalk.bold(applied.actualModel)}`,
  )
}

function ShowProviderAndClose({
  onDone,
}: {
  onDone: (message?: string) => void
}): React.ReactNode {
  const provider = useAppState(s => s.inferenceProviderMode)
  const model = useAppState(s => s.mainLoopModel)

  onDone(
    `Current provider: ${chalk.bold(getInferenceProviderSurfaceLabel(provider))}\nCurrent model: ${getInferenceModelDisplayLabel({ provider, currentClaudeLikeModel: model })}`,
  )
  return null
}

function SetProviderAndClose({
  args,
  onDone,
}: {
  args: string
  onDone: (message?: string) => void
}): React.ReactNode {
  const setAppState = useSetAppState()

  React.useEffect(() => {
    const provider = parseInferenceProviderMode(args)
    if (!provider) {
      onDone(`Unknown provider '${args}'. Run /provider to pick one.`)
      return
    }
    applyProviderChange({ provider, setAppState, onDone })
  }, [args, onDone, setAppState])

  return null
}

function ProviderPickerWrapper({
  onDone,
}: {
  onDone: (message?: string) => void
}): React.ReactNode {
  const setAppState = useSetAppState()
  const handleCancel = React.useCallback(() => {
    onDone(
      `Kept provider as ${chalk.bold(getInferenceProviderSurfaceLabel(getCurrentInferenceProviderMode()))}`,
    )
  }, [onDone])

  const handleSelect = React.useCallback(
    (provider: InferenceProviderMode) => {
      applyProviderChange({ provider, setAppState, onDone })
    },
    [onDone, setAppState],
  )

  return <ProviderPicker onSelect={handleSelect} onCancel={handleCancel} />
}

export const call: LocalJSXCommandCall = async (onDone, _context, args) => {
  const trimmedArgs = args?.trim() || ''

  if (COMMON_INFO_ARGS.includes(trimmedArgs)) {
    logEvent('tengu_provider_command_info', {
      args: trimmedArgs as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    return <ShowProviderAndClose onDone={onDone} />
  }

  if (COMMON_HELP_ARGS.includes(trimmedArgs)) {
    onDone('Run /provider to open the provider selection menu, or /provider [name] to switch directly.', {
      display: 'system',
    })
    return
  }

  if (trimmedArgs) {
    logEvent('tengu_provider_command_inline', {
      args: trimmedArgs as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    return <SetProviderAndClose args={trimmedArgs} onDone={result => onDone(result, { display: 'system' })} />
  }

  return <ProviderPickerWrapper onDone={result => onDone(result, { display: 'system' })} />
}
