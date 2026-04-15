import chalk from 'chalk'
import * as React from 'react'
import type { CommandResultDisplay } from '../../commands.js'
import { InferenceModelPicker } from '../../components/InferenceModelPicker.js'
import { COMMON_HELP_ARGS, COMMON_INFO_ARGS } from '../../constants/xml.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../../services/analytics/index.js'
import { useAppState, useSetAppState } from '../../state/AppState.js'
import type { LocalJSXCommandCall } from '../../types/command.js'
import type { EffortLevel } from '../../utils/effort.js'
import { isBilledAsExtraUsage } from '../../utils/extraUsage.js'
import {
  clearFastModeCooldown,
  isFastModeAvailable,
  isFastModeEnabled,
  isFastModeSupportedByModel,
} from '../../utils/fastMode.js'
import {
  applyInferenceModelSelection,
  getInferenceModelDisplayLabel,
  isClaudeLikeProviderMode,
} from '../../utils/inferencePreferences.js'
import { MODEL_ALIASES } from '../../utils/model/aliases.js'
import {
  checkOpus1mAccess,
  checkSonnet1mAccess,
} from '../../utils/model/check1mAccess.js'
import {
  getDefaultMainLoopModelSetting,
  isOpus1mMergeEnabled,
  renderDefaultModelSetting,
} from '../../utils/model/model.js'
import { isModelAllowed } from '../../utils/model/modelAllowlist.js'
import { validateModel } from '../../utils/model/validateModel.js'

type OnDone = (
  result?: string,
  options?: { display?: CommandResultDisplay },
) => void

function renderModelLabel(
  providerMode: string,
  model: string | null,
  actualModel?: string,
): string {
  if (!isClaudeLikeProviderMode(providerMode as any)) {
    return actualModel || model || getInferenceModelDisplayLabel({
      provider: providerMode as any,
    })
  }

  const rendered = renderDefaultModelSetting(
    model ?? getDefaultMainLoopModelSetting(),
  )
  return model === null ? `${rendered} (default)` : rendered
}

function setSelectedModel(input: {
  providerMode: string
  model: string | null
  effort: EffortLevel | undefined
  isFastMode: boolean | undefined
  setAppState: ReturnType<typeof useSetAppState>
  onDone: OnDone
}): void {
  const { providerMode, model, effort, isFastMode, setAppState, onDone } = input
  const applied = applyInferenceModelSelection({
    provider: providerMode as any,
    model,
  })
  const isClaudeLike = isClaudeLikeProviderMode(providerMode as any)

  let wasFastModeToggledOn: boolean | undefined
  let wasFastModeDisabled = false
  if (isClaudeLike && isFastModeEnabled()) {
    clearFastModeCooldown()
    if (!isFastModeSupportedByModel(model) && isFastMode) {
      wasFastModeDisabled = true
    } else if (isFastModeSupportedByModel(model) && isFastModeAvailable() && isFastMode) {
      wasFastModeToggledOn = true
    }
  }

  setAppState(prev => ({
    ...prev,
    inferenceProviderModel: applied.actualModel,
    mainLoopModel: isClaudeLike ? applied.mainLoopModel : null,
    mainLoopModelForSession: null,
    ...(wasFastModeDisabled && { fastMode: false }),
  }))

  let message = `Set model to ${chalk.bold(
    renderModelLabel(providerMode, model, applied.actualModel),
  )}`
  if (effort !== undefined) {
    message += ` with ${chalk.bold(effort)} effort`
  }
  if (isClaudeLike && isBilledAsExtraUsage(model, wasFastModeToggledOn === true, isOpus1mMergeEnabled())) {
    message += ' · Billed as extra usage'
  }
  if (wasFastModeToggledOn === true) {
    message += ' · Fast mode ON'
  }
  if (wasFastModeDisabled) {
    message += ' · Fast mode OFF'
  }

  onDone(message)
}

function ModelPickerWrapper({ onDone }: { onDone: OnDone }): React.ReactNode {
  const mainLoopModel = useAppState(s => s.mainLoopModel)
  const mainLoopModelForSession = useAppState(s => s.mainLoopModelForSession)
  const inferenceProviderMode = useAppState(s => s.inferenceProviderMode)
  const inferenceProviderModel = useAppState(s => s.inferenceProviderModel)
  const isFastMode = useAppState(s => s.fastMode)
  const setAppState = useSetAppState()

  const handleCancel = React.useCallback(() => {
    logEvent('tengu_model_command_menu', {
      action: 'cancel' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    const displayModel = getInferenceModelDisplayLabel({
      provider: inferenceProviderMode as any,
      currentClaudeLikeModel: mainLoopModel,
    })
    onDone(`Kept model as ${chalk.bold(displayModel)}`, { display: 'system' })
  }, [inferenceProviderMode, mainLoopModel, onDone])

  const handleSelect = React.useCallback(
    (model: string | null, effort: EffortLevel | undefined) => {
      logEvent('tengu_model_command_menu', {
        action: model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        from_model:
          mainLoopModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        to_model:
          model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })
      setSelectedModel({
        providerMode: inferenceProviderMode,
        model,
        effort,
        isFastMode,
        setAppState,
        onDone,
      })
    },
    [inferenceProviderMode, isFastMode, mainLoopModel, onDone, setAppState],
  )

  const showFastModeNotice =
    isClaudeLikeProviderMode(inferenceProviderMode as any) &&
    isFastModeEnabled() &&
    !!isFastMode &&
    isFastModeSupportedByModel(mainLoopModel) &&
    isFastModeAvailable()

  return (
    <InferenceModelPicker
      initial={
        isClaudeLikeProviderMode(inferenceProviderMode as any)
          ? mainLoopModel
          : inferenceProviderModel
      }
      sessionModel={mainLoopModelForSession}
      onSelect={handleSelect}
      onCancel={handleCancel}
      isStandaloneCommand={true}
      showFastModeNotice={showFastModeNotice}
    />
  )
}

function isKnownAlias(model: string): boolean {
  return (MODEL_ALIASES as readonly string[]).includes(model.toLowerCase().trim())
}

function isOpus1mUnavailable(model: string): boolean {
  const normalized = model.toLowerCase()
  return (
    !checkOpus1mAccess() &&
    !isOpus1mMergeEnabled() &&
    normalized.includes('opus') &&
    normalized.includes('[1m]')
  )
}

function isSonnet1mUnavailable(model: string): boolean {
  const normalized = model.toLowerCase()
  return (
    !checkSonnet1mAccess() &&
    (normalized.includes('sonnet[1m]') ||
      normalized.includes('sonnet-4-6[1m]'))
  )
}

function SetModelAndClose({
  args,
  onDone,
}: {
  args: string
  onDone: OnDone
}): React.ReactNode {
  const isFastMode = useAppState(s => s.fastMode)
  const inferenceProviderMode = useAppState(s => s.inferenceProviderMode)
  const setAppState = useSetAppState()
  const model = args === 'default' ? null : args

  React.useEffect(() => {
    async function handleModelChange(): Promise<void> {
      if (model && !isClaudeLikeProviderMode(inferenceProviderMode as any)) {
        setSelectedModel({
          providerMode: inferenceProviderMode,
          model,
          effort: undefined,
          isFastMode,
          setAppState,
          onDone,
        })
        return
      }

      if (model && !isModelAllowed(model)) {
        onDone(
          `Model '${model}' is not available. Your organization restricts model selection.`,
          { display: 'system' },
        )
        return
      }

      if (model && isOpus1mUnavailable(model)) {
        onDone(
          'Opus 4.6 with 1M context is not available for your account. Learn more: https://code.claude.com/docs/en/model-config#extended-context-with-1m',
          { display: 'system' },
        )
        return
      }

      if (model && isSonnet1mUnavailable(model)) {
        onDone(
          'Sonnet 4.6 with 1M context is not available for your account. Learn more: https://code.claude.com/docs/en/model-config#extended-context-with-1m',
          { display: 'system' },
        )
        return
      }

      if (!model || isKnownAlias(model)) {
        setSelectedModel({
          providerMode: inferenceProviderMode,
          model,
          effort: undefined,
          isFastMode,
          setAppState,
          onDone,
        })
        return
      }

      try {
        const { valid, error } = await validateModel(model)
        if (valid) {
          setSelectedModel({
            providerMode: inferenceProviderMode,
            model,
            effort: undefined,
            isFastMode,
            setAppState,
            onDone,
          })
          return
        }

        onDone(error || `Model '${model}' not found`, { display: 'system' })
      } catch (error) {
        onDone(`Failed to validate model: ${(error as Error).message}`, {
          display: 'system',
        })
      }
    }

    void handleModelChange()
  }, [args, inferenceProviderMode, isFastMode, model, onDone, setAppState])

  return null
}

function ShowModelAndClose({ onDone }: { onDone: OnDone }): React.ReactNode {
  const mainLoopModel = useAppState(s => s.mainLoopModel)
  const mainLoopModelForSession = useAppState(s => s.mainLoopModelForSession)
  const inferenceProviderMode = useAppState(s => s.inferenceProviderMode)
  const effortValue = useAppState(s => s.effortValue)

  const displayModel = getInferenceModelDisplayLabel({
    provider: inferenceProviderMode as any,
    currentClaudeLikeModel: mainLoopModel,
  })
  const effortInfo = effortValue !== undefined ? ` (effort: ${effortValue})` : ''

  if (
    mainLoopModelForSession &&
    isClaudeLikeProviderMode(inferenceProviderMode as any)
  ) {
    onDone(
      `Current model: ${chalk.bold(
        getInferenceModelDisplayLabel({
          provider: inferenceProviderMode as any,
          currentClaudeLikeModel: mainLoopModelForSession,
        }),
      )} (session override from plan mode)\nBase model: ${displayModel}${effortInfo}`,
    )
  } else {
    onDone(`Current model: ${displayModel}${effortInfo}`)
  }

  return null
}

export const call: LocalJSXCommandCall = async (onDone, _context, args) => {
  const trimmedArgs = args?.trim() || ''

  if (COMMON_INFO_ARGS.includes(trimmedArgs)) {
    logEvent('tengu_model_command_inline_help', {
      args: trimmedArgs as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    return <ShowModelAndClose onDone={onDone} />
  }

  if (COMMON_HELP_ARGS.includes(trimmedArgs)) {
    onDone(
      'Run /model to open the model selection menu, or /model [modelName] to set the model.',
      { display: 'system' },
    )
    return
  }

  if (trimmedArgs) {
    logEvent('tengu_model_command_inline', {
      args: trimmedArgs as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    return <SetModelAndClose args={trimmedArgs} onDone={onDone} />
  }

  return <ModelPickerWrapper onDone={onDone} />
}
