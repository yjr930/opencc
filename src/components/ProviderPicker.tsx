import * as React from 'react'
import { Box, Text } from '../ink.js'
import { useExitOnCtrlCDWithKeybindings } from '../hooks/useExitOnCtrlCDWithKeybindings.js'
import { useAppState } from '../state/AppState.js'
import {
  getInferenceProviderOptions,
  getInferenceProviderLabel,
  type InferenceProviderMode,
} from '../utils/inferencePreferences.js'
import { PRODUCT_NAME } from '../constants/branding.js'
import { Select } from './CustomSelect/index.js'
import { Byline } from './design-system/Byline.js'
import { KeyboardShortcutHint } from './design-system/KeyboardShortcutHint.js'
import { Pane } from './design-system/Pane.js'
import { ConfigurableShortcutHint } from './ConfigurableShortcutHint.js'

type Props = {
  onSelect: (provider: InferenceProviderMode) => void
  onCancel?: () => void
}

type ProviderCategory = 'anthropic'
type TopLevelProviderValue = ProviderCategory | 'openai-chatgpt-codex' | 'openai'

const PROVIDER_GROUPS: Record<ProviderCategory, InferenceProviderMode[]> = {
  anthropic: ['anthropic', 'bedrock', 'vertex', 'foundry'],
}

function getTopLevelValueForProvider(
  provider: InferenceProviderMode,
): TopLevelProviderValue {
  if (provider === 'openai' || provider === 'openai-chatgpt-codex') {
    return provider
  }
  return 'anthropic'
}

export function ProviderPicker({ onSelect, onCancel }: Props): React.ReactNode {
  const currentProvider = useAppState(s => s.inferenceProviderMode)
  const exitState = useExitOnCtrlCDWithKeybindings()
  const [selectedCategory, setSelectedCategory] = React.useState<ProviderCategory | null>(null)
  const providerOptions = React.useMemo(
    () =>
      new Map(
        getInferenceProviderOptions().map(option => [option.value, option] as const),
      ),
    [],
  )

  const categoryOptions = React.useMemo(
    () => [
      {
        value: 'anthropic' as const,
        label: 'Anthropic',
        description: 'Claude direct and enterprise-hosted Claude backends',
      },
      {
        value: 'openai-chatgpt-codex' as const,
        label: 'OpenAI ChatGPT/Codex',
        description: 'Browser OAuth login with the ChatGPT Codex backend',
      },
      {
        value: 'openai' as const,
        label: 'OpenAI-compatible API',
        description: 'API key or bearer token against an OpenAI-style endpoint',
      },
    ],
    [],
  )

  const category = selectedCategory
  const nestedOptions = React.useMemo(() => {
    if (!category) return []
    return PROVIDER_GROUPS[category]
      .map(provider => providerOptions.get(provider))
      .filter((option): option is NonNullable<typeof option> => !!option)
      .map(option => ({
        value: option.value,
        label:
          option.value === 'anthropic' ? 'Anthropic Direct' : option.label,
        description: option.description,
      }))
  }, [category, providerOptions])

  const handleCancel = React.useCallback(() => {
    if (category) {
      setSelectedCategory(null)
      return
    }
    onCancel?.()
  }, [category, onCancel])

  const currentTopLevelValue = getTopLevelValueForProvider(currentProvider)
  const selectOptions = category ? nestedOptions : categoryOptions
  const defaultValue = category
    ? currentTopLevelValue === category
      ? currentProvider
      : PROVIDER_GROUPS[category][0]
    : currentTopLevelValue
  const title = category
    ? 'Select Anthropic backend'
    : 'Select provider'
  const subtitle = category
    ? 'Choose the Anthropic backend you want Claude Code to use.'
    : 'Select an inference provider for this session and future launches.'

  const content = (
    <Box flexDirection="column">
      <Box marginBottom={1} flexDirection="column">
        <Text color="remember" bold>
          {title}
        </Text>
        <Text dimColor>
          {subtitle.replace('Claude Code', PRODUCT_NAME)}
        </Text>
      </Box>
      <Box marginBottom={1} flexDirection="column">
        <Select
          options={selectOptions}
          defaultValue={defaultValue}
          defaultFocusValue={defaultValue}
          visibleOptionCount={Math.min(8, selectOptions.length)}
          onCancel={handleCancel}
          onChange={value => {
            if (!category) {
              if (value === 'anthropic') {
                setSelectedCategory('anthropic')
                return
              }
              onSelect(value)
              return
            }
            onSelect(value)
          }}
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
              description={category ? 'back' : 'exit'}
            />
          </Byline>
        )}
      </Text>
    </Box>
  )

  return <Pane color="permission">{content}</Pane>
}
