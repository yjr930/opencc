import chalk from 'chalk'
import * as React from 'react'
import { BackendPicker } from '../../components/BackendPicker.js'
import { COMMON_HELP_ARGS, COMMON_INFO_ARGS } from '../../constants/xml.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../../services/analytics/index.js'
import { useSetAppState } from '../../state/AppState.js'
import type { LocalJSXCommandCall } from '../../types/command.js'
import {
  applyOpenAICompatibleBackendSelection,
  getConfiguredOpenAICompatibleBackend,
  getConfiguredOpenAICompatibleBackends,
  getCurrentInferenceProviderMode,
  getCurrentOpenAICompatibleBackendConfig,
  getInferenceProviderSurfaceLabel,
} from '../../utils/inferencePreferences.js'

function applyBackendChange(input: {
  backendId: string
  setAppState: ReturnType<typeof useSetAppState>
  onDone: (message?: string) => void
}): void {
  const backend = getConfiguredOpenAICompatibleBackend(input.backendId)
  if (!backend) {
    input.onDone(`Unknown backend '${input.backendId}'. Run /backend to pick one.`)
    return
  }

  const applied = applyOpenAICompatibleBackendSelection(backend.id)
  input.setAppState(prev => ({
    ...prev,
    inferenceProviderModel: applied.actualModel,
  }))
  input.onDone(
    `Set backend to ${chalk.bold(backend.name)} using ${chalk.bold(applied.actualModel)}`,
  )
}

function ShowBackendAndClose({ onDone }: { onDone: (message?: string) => void }) {
  const backend = getCurrentOpenAICompatibleBackendConfig()
  onDone(
    backend
      ? `Current backend: ${chalk.bold(backend.name)}\nBase URL: ${backend.baseUrl}`
      : 'Current backend: environment defaults',
  )
  return null
}

function SetBackendAndClose({
  args,
  onDone,
}: {
  args: string
  onDone: (message?: string) => void
}) {
  const setAppState = useSetAppState()

  React.useEffect(() => {
    applyBackendChange({ backendId: args, setAppState, onDone })
  }, [args, onDone, setAppState])

  return null
}

function BackendPickerWrapper({ onDone }: { onDone: (message?: string) => void }) {
  const setAppState = useSetAppState()
  return (
    <BackendPicker
      onSelect={backendId => applyBackendChange({ backendId, setAppState, onDone })}
      onCancel={() =>
        onDone(
          `Kept backend as ${chalk.bold(getInferenceProviderSurfaceLabel('openai'))}`,
        )
      }
    />
  )
}

export const call: LocalJSXCommandCall = async (onDone, _context, args) => {
  if (getCurrentInferenceProviderMode() !== 'openai') {
    onDone(
      'The /backend command is only available when the provider is OpenAI-compatible API.',
      { display: 'system' },
    )
    return
  }

  if (getConfiguredOpenAICompatibleBackends().length === 0) {
    onDone(
      'No OpenAI-compatible backends are configured. Add openaiBackends to ~/.claude/settings.json first.',
      { display: 'system' },
    )
    return
  }

  const trimmedArgs = args?.trim() || ''

  if (COMMON_INFO_ARGS.includes(trimmedArgs)) {
    logEvent('tengu_backend_command_info', {
      args: trimmedArgs as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    return <ShowBackendAndClose onDone={result => onDone(result, { display: 'system' })} />
  }

  if (COMMON_HELP_ARGS.includes(trimmedArgs)) {
    onDone(
      'Run /backend to open the OpenAI-compatible backend picker, or /backend [id] to switch directly.',
      { display: 'system' },
    )
    return
  }

  if (trimmedArgs) {
    logEvent('tengu_backend_command_inline', {
      args: trimmedArgs as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    return <SetBackendAndClose args={trimmedArgs} onDone={result => onDone(result, { display: 'system' })} />
  }

  return <BackendPickerWrapper onDone={result => onDone(result, { display: 'system' })} />
}
