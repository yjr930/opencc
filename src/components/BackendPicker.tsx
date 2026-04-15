import * as React from 'react'
import { Box, Text } from '../ink.js'
import { useExitOnCtrlCDWithKeybindings } from '../hooks/useExitOnCtrlCDWithKeybindings.js'
import {
  getConfiguredOpenAICompatibleBackends,
  getCurrentOpenAICompatibleBackendId,
} from '../utils/inferencePreferences.js'
import { PRODUCT_NAME } from '../constants/branding.js'
import { Select } from './CustomSelect/index.js'
import { Byline } from './design-system/Byline.js'
import { KeyboardShortcutHint } from './design-system/KeyboardShortcutHint.js'
import { Pane } from './design-system/Pane.js'
import { ConfigurableShortcutHint } from './ConfigurableShortcutHint.js'

type Props = {
  onSelect: (backendId: string) => void
  onCancel?: () => void
}

export function BackendPicker({ onSelect, onCancel }: Props): React.ReactNode {
  const exitState = useExitOnCtrlCDWithKeybindings()
  const backends = getConfiguredOpenAICompatibleBackends()
  const currentBackendId = getCurrentOpenAICompatibleBackendId()
  const options = backends.map(backend => ({
    value: backend.id,
    label: backend.name,
    description: `${backend.wireApi === 'responses' ? 'Responses API' : 'Chat Completions'} · ${backend.baseUrl}`,
  }))

  const content = (
    <Box flexDirection="column">
      <Box marginBottom={1} flexDirection="column">
        <Text color="remember" bold>
          Select OpenAI-compatible backend
        </Text>
        <Text dimColor>
          Pick which configured backend ${PRODUCT_NAME} should use for the OpenAI-compatible provider.
        </Text>
      </Box>
      <Box marginBottom={1} flexDirection="column">
        <Select
          options={options}
          defaultValue={currentBackendId || options[0]?.value}
          defaultFocusValue={currentBackendId || options[0]?.value}
          visibleOptionCount={Math.min(8, options.length)}
          onCancel={onCancel}
          onChange={value => onSelect(value)}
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
    </Box>
  )

  return <Pane color="permission">{content}</Pane>
}
