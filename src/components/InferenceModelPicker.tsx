import * as React from 'react'
import { Box, Text } from '../ink.js'
import { useExitOnCtrlCDWithKeybindings } from '../hooks/useExitOnCtrlCDWithKeybindings.js'
import { useAppState } from '../state/AppState.js'
import { PRODUCT_NAME } from '../constants/branding.js'
import {
  getDefaultProviderModel,
  getInferenceProviderSurfaceLabel,
  getOpenAIProviderModelOptions,
  isClaudeLikeProviderMode,
} from '../utils/inferencePreferences.js'
import { modelSupportsEffort } from '../utils/effort.js'
import { ModelPicker, type Props as ModelPickerProps } from './ModelPicker.js'
import { Select, type OptionWithDescription } from './CustomSelect/index.js'
import { Byline } from './design-system/Byline.js'
import { KeyboardShortcutHint } from './design-system/KeyboardShortcutHint.js'
import { Pane } from './design-system/Pane.js'
import { ConfigurableShortcutHint } from './ConfigurableShortcutHint.js'

const DEFAULT_VALUE = '__DEFAULT__'
const CUSTOM_VALUE = '__CUSTOM__'

export function InferenceModelPicker(props: ModelPickerProps): React.ReactNode {
  const providerMode = useAppState(s => s.inferenceProviderMode)
  const exitState = useExitOnCtrlCDWithKeybindings()

  if (isClaudeLikeProviderMode(providerMode)) {
    return <ModelPicker {...props} />
  }

  const defaultModel = getDefaultProviderModel(providerMode) || 'gpt-4o'
  const providerLabel = getInferenceProviderSurfaceLabel(providerMode)
  const builtInOptions = getOpenAIProviderModelOptions(providerMode)
  const initial = props.initial ?? DEFAULT_VALUE
  const effortSupported = modelSupportsEffort(
    typeof initial === 'string' && initial !== DEFAULT_VALUE
      ? initial
      : defaultModel,
  )

  const selectOptions: OptionWithDescription<string>[] = [
    {
      value: DEFAULT_VALUE,
      label: 'Default (recommended)',
      description: `Use ${defaultModel}`,
    },
    ...builtInOptions.map(option => ({
      value: option.value,
      label: option.label,
      description: option.description,
    })),
  ]

  if (
    props.initial &&
    props.initial !== DEFAULT_VALUE &&
    !builtInOptions.some(option => option.value === props.initial)
  ) {
    selectOptions.push({
      value: props.initial,
      label: props.initial,
      description: 'Current custom model',
    })
  }

  selectOptions.push({
    value: CUSTOM_VALUE,
    label: 'Custom model ID',
    description: 'Type any OpenAI model name and press Enter',
    type: 'input',
    placeholder: 'gpt-5.4',
    initialValue: '',
    onChange: value => props.onSelect(value.trim() || null, undefined),
  })

  const visibleCount = Math.min(8, selectOptions.length)
  const hiddenCount = Math.max(0, selectOptions.length - visibleCount)

  const content = (
    <Box flexDirection="column">
      <Box marginBottom={1} flexDirection="column">
        <Text color="remember" bold>
          Select model
        </Text>
        <Text dimColor>
          {props.headerText ||
            `Select a model for ${providerLabel}. Applies to this session and future ${PRODUCT_NAME} sessions.`}
        </Text>
        {props.sessionModel ? (
          <Text dimColor>
            Currently using {props.sessionModel} for this session. Selecting a model will replace it.
          </Text>
        ) : null}
      </Box>
      <Box flexDirection="column" marginBottom={1}>
        <Box flexDirection="column">
          <Select
            options={selectOptions}
            defaultValue={initial}
            defaultFocusValue={initial}
            visibleOptionCount={visibleCount}
            onCancel={props.onCancel}
            onChange={value =>
              props.onSelect(value === DEFAULT_VALUE ? null : value, undefined)
            }
          />
        </Box>
        {hiddenCount > 0 ? (
          <Box paddingLeft={3}>
            <Text dimColor>and {hiddenCount} more...</Text>
          </Box>
        ) : null}
      </Box>
      <Box marginBottom={1} flexDirection="column">
        <Text color="subtle">
          {effortSupported
            ? 'Use /effort to adjust thinking strength. Fast mode is unavailable in this provider.'
            : 'Effort and fast mode are unavailable in this provider.'}
        </Text>
      </Box>
      {props.isStandaloneCommand ? (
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
      ) : null}
    </Box>
  )

  return props.isStandaloneCommand ? <Pane color="permission">{content}</Pane> : content
}
