import * as React from 'react'
import { useMainLoopModel } from '../../hooks/useMainLoopModel.js'
import { Box, Text } from '../../ink.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../../services/analytics/index.js'
import { useAppState, useSetAppState } from '../../state/AppState.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import {
  type EffortLevel,
  type EffortValue,
  convertEffortValueToLevel,
  getDisplayedEffortLabel,
  getEffortDisplayLabel,
  getDisplayedEffortLevel,
  getEffortEnvOverride,
  getEffortLevelDescription,
  getEffortValueDescription,
  isEffortLevel,
  modelSupportsEffort,
  modelSupportsMaxEffort,
  toPersistableEffort,
} from '../../utils/effort.js'
import { isClaudeLikeProviderMode } from '../../utils/inferencePreferences.js'
import { updateSettingsForSource } from '../../utils/settings/settings.js'
import { useExitOnCtrlCDWithKeybindings } from '../../hooks/useExitOnCtrlCDWithKeybindings.js'
import { Select } from '../../components/CustomSelect/index.js'
import { Byline } from '../../components/design-system/Byline.js'
import { KeyboardShortcutHint } from '../../components/design-system/KeyboardShortcutHint.js'
import { ConfigurableShortcutHint } from '../../components/ConfigurableShortcutHint.js'
import { Pane } from '../../components/design-system/Pane.js'

const COMMON_HELP_ARGS = ['help', '-h', '--help']

type EffortCommandResult = {
  message: string
  effortUpdate?: {
    value: EffortValue | undefined
  }
}

function setEffortValue(effortValue: EffortValue): EffortCommandResult {
  const persistable = toPersistableEffort(effortValue)
  if (persistable !== undefined) {
    const result = updateSettingsForSource('userSettings', {
      effortLevel: persistable,
    })
    if (result.error) {
      return {
        message: `Failed to set effort level: ${result.error.message}`,
      }
    }
  }

  logEvent('tengu_effort_command', {
    effort: effortValue as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  })

  const envOverride = getEffortEnvOverride()
  if (envOverride !== undefined && envOverride !== effortValue) {
    const envRaw = process.env.CLAUDE_CODE_EFFORT_LEVEL
    if (persistable === undefined) {
      return {
        message: `Not applied: CLAUDE_CODE_EFFORT_LEVEL=${envRaw} overrides effort this session, and ${effortValue} is session-only (nothing saved)`,
        effortUpdate: {
          value: effortValue,
        },
      }
    }
    return {
      message: `CLAUDE_CODE_EFFORT_LEVEL=${envRaw} overrides this session — clear it and ${effortValue} takes over`,
      effortUpdate: {
        value: effortValue,
      },
    }
  }

  const description = getEffortValueDescription(effortValue)
  const suffix = persistable !== undefined ? '' : ' (this session only)'
  return {
    message: `Set effort level to ${effortValue}${suffix}: ${description}`,
    effortUpdate: {
      value: effortValue,
    },
  }
}

export function showCurrentEffort(
  appStateEffort: EffortValue | undefined,
  model: string,
): EffortCommandResult {
  const envOverride = getEffortEnvOverride()
  const effectiveValue =
    envOverride === null ? undefined : envOverride ?? appStateEffort
  if (effectiveValue === undefined) {
    const level = getDisplayedEffortLabel(model, appStateEffort)
    return {
      message: `Effort level: auto (currently ${level})`,
    }
  }
  const label = getEffortDisplayLabel(convertEffortValueToLevel(effectiveValue))
  const description = getEffortValueDescription(effectiveValue)
  return {
    message: `Current effort level: ${label} (${description})`,
  }
}

function unsetEffortLevel(): EffortCommandResult {
  const result = updateSettingsForSource('userSettings', {
    effortLevel: undefined,
  })
  if (result.error) {
    return {
      message: `Failed to set effort level: ${result.error.message}`,
    }
  }
  logEvent('tengu_effort_command', {
    effort: 'auto' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  })
  const envOverride = getEffortEnvOverride()
  if (envOverride !== undefined && envOverride !== null) {
    const envRaw = process.env.CLAUDE_CODE_EFFORT_LEVEL
    return {
      message: `Cleared effort from settings, but CLAUDE_CODE_EFFORT_LEVEL=${envRaw} still controls this session`,
      effortUpdate: {
        value: undefined,
      },
    }
  }
  return {
    message: 'Effort level set to auto',
    effortUpdate: {
      value: undefined,
    },
  }
}

export function executeEffort(args: string): EffortCommandResult {
  const normalized = args.toLowerCase()
  if (normalized === 'auto' || normalized === 'unset') {
    return unsetEffortLevel()
  }
  if (normalized === 'xhigh') {
    return setEffortValue('max')
  }
  if (!isEffortLevel(normalized)) {
    return {
      message: `Invalid argument: ${args}. Valid options are: low, medium, high, max, xhigh, auto`,
    }
  }
  return setEffortValue(normalized)
}

function useEffortModel(): string {
  const inferenceProviderMode = useAppState(s => s.inferenceProviderMode)
  const inferenceProviderModel = useAppState(s => s.inferenceProviderModel)
  const model = useMainLoopModel()
  return isClaudeLikeProviderMode(inferenceProviderMode)
    ? model
    : inferenceProviderModel
}

function ShowCurrentEffort({ onDone }: { onDone: LocalJSXCommandOnDone }) {
  const effortValue = useAppState(s => s.effortValue)
  const model = useEffortModel()
  const { message } = showCurrentEffort(effortValue, model)
  onDone(message)
  return null
}

function ApplyEffortAndClose({
  result,
  onDone,
}: {
  result: EffortCommandResult
  onDone: LocalJSXCommandOnDone
}) {
  const setAppState = useSetAppState()

  React.useEffect(() => {
    if (result.effortUpdate) {
      setAppState(prev => ({
        ...prev,
        effortValue: result.effortUpdate?.value,
      }))
    }
    onDone(result.message)
  }, [onDone, result, setAppState])

  return null
}

function EffortPicker({
  currentValue,
  model,
  onSelect,
  onCancel,
}: {
  currentValue: EffortValue | undefined
  model: string
  onSelect: (value: EffortValue | undefined) => void
  onCancel: () => void
}) {
  const exitState = useExitOnCtrlCDWithKeybindings()
  const current = currentValue === undefined ? 'auto' : convertEffortValueToLevel(currentValue)
  const supportsMax = modelSupportsMaxEffort(model)
  const currentLabel = currentValue === undefined ? 'auto' : getEffortDisplayLabel(current)

  const options = [
    {
      value: 'auto',
      label: 'Auto',
      description: `Use the model default (currently ${getDisplayedEffortLabel(model, currentValue)})`,
    },
    {
      value: 'low',
      label: getEffortDisplayLabel('low'),
      description: getEffortLevelDescription('low'),
    },
    {
      value: 'medium',
      label: getEffortDisplayLabel('medium'),
      description: getEffortLevelDescription('medium'),
    },
    {
      value: 'high',
      label: getEffortDisplayLabel('high'),
      description: getEffortLevelDescription('high'),
    },
    ...(supportsMax
      ? [
          {
            value: 'max',
            label: getEffortDisplayLabel('max'),
            description: getEffortLevelDescription('max'),
          },
        ]
      : []),
  ]

  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1} flexDirection="column">
          <Text color="remember" bold>
            Select effort
          </Text>
          <Text dimColor>
            Adjust how deeply the current model thinks for this session.
          </Text>
        </Box>
        <Box marginBottom={1} flexDirection="column">
          <Select
            options={options}
            defaultValue={current}
            defaultFocusValue={current}
            visibleOptionCount={options.length}
            onCancel={onCancel}
            onChange={value => onSelect(value === 'auto' ? undefined : value)}
          />
        </Box>
        <Text dimColor italic>
          {exitState.pending ? (
            <>Press {exitState.keyName} again to exit</>
          ) : (
            <Byline>
              <KeyboardShortcutHint shortcut="Enter" action="confirm" />
              <ConfigurableShortcutHint
                action="select:cancel"
                context="Select"
                fallback="Esc"
                description="exit"
              />
            </Byline>
          )}
        </Text>
        <Text dimColor>{`Current selection: ${currentLabel}`}</Text>
      </Box>
    </Pane>
  )
}

function PickEffortAndClose({
  onDone,
}: {
  onDone: LocalJSXCommandOnDone
}) {
  const effortValue = useAppState(s => s.effortValue)
  const model = useEffortModel()
  const setAppState = useSetAppState()

  if (!modelSupportsEffort(model)) {
    onDone(`Effort is not supported for ${model}.`, { display: 'system' })
    return null
  }

  const handleSelect = React.useCallback(
    (value: EffortValue | undefined) => {
      const result = executeEffort(value === undefined ? 'auto' : value)
      if (result.effortUpdate) {
        setAppState(prev => ({
          ...prev,
          effortValue: result.effortUpdate?.value,
        }))
      }
      onDone(result.message)
    },
    [onDone, setAppState],
  )

  const handleCancel = React.useCallback(() => {
    const { message } = showCurrentEffort(effortValue, model)
    onDone(`Kept ${message.toLowerCase()}`, { display: 'system' })
  }, [effortValue, model, onDone])

  return (
    <EffortPicker
      currentValue={effortValue}
      model={model}
      onSelect={handleSelect}
      onCancel={handleCancel}
    />
  )
}

export async function call(
  onDone: LocalJSXCommandOnDone,
  _context: unknown,
  args?: string,
): Promise<React.ReactNode> {
  const trimmed = args?.trim() || ''

  if (COMMON_HELP_ARGS.includes(trimmed)) {
    onDone(
      'Usage: /effort [low|medium|high|max|xhigh|auto|status]\n\nRun /effort with no arguments to choose interactively.',
    )
    return
  }

  if (trimmed === 'current' || trimmed === 'status') {
    return <ShowCurrentEffort onDone={onDone} />
  }

  if (!trimmed) {
    return <PickEffortAndClose onDone={onDone} />
  }

  const result = executeEffort(trimmed)
  return <ApplyEffortAndClose result={result} onDone={onDone} />
}
