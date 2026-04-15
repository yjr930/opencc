import { feature } from 'bun:bundle'
import * as React from 'react'
import { resetCostState } from '../../bootstrap/state.js'
import {
  clearTrustedDeviceToken,
  enrollTrustedDevice,
} from '../../bridge/trustedDevice.js'
import type { LocalJSXCommandContext } from '../../commands.js'
import { ConfigurableShortcutHint } from '../../components/ConfigurableShortcutHint.js'
import { ConsoleOAuthFlow } from '../../components/ConsoleOAuthFlow.js'
import { Dialog } from '../../components/design-system/Dialog.js'
import { useMainLoopModel } from '../../hooks/useMainLoopModel.js'
import { Text } from '../../ink.js'
import { refreshGrowthBookAfterAuthChange } from '../../services/analytics/growthbook.js'
import {
  performOpenAIChatGptLogin,
  isOpenAIChatGptOAuthMode,
} from '../../services/oauth/openaiChatgpt.js'
import { refreshOpenAIChatGptModelCatalog } from '../../services/oauth/openaiChatgptModels.js'
import { refreshPolicyLimits } from '../../services/policyLimits/index.js'
import { refreshRemoteManagedSettings } from '../../services/remoteManagedSettings/index.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import { stripSignatureBlocks } from '../../utils/messages.js'
import {
  checkAndDisableAutoModeIfNeeded,
  checkAndDisableBypassPermissionsIfNeeded,
  resetAutoModeGateCheck,
  resetBypassPermissionsCheck,
} from '../../utils/permissions/bypassPermissionsKillswitch.js'
import { resetUserCache } from '../../utils/user.js'

async function runPostLoginRefresh(context: LocalJSXCommandContext): Promise<void> {
  context.onChangeAPIKey()
  context.setMessages(stripSignatureBlocks)
  resetCostState()
  void refreshRemoteManagedSettings()
  void refreshPolicyLimits()
  resetUserCache()
  refreshGrowthBookAfterAuthChange()
  clearTrustedDeviceToken()
  void enrollTrustedDevice()
  resetBypassPermissionsCheck()
  const appState = context.getAppState()
  void checkAndDisableBypassPermissionsIfNeeded(
    appState.toolPermissionContext,
    context.setAppState,
  )
  if (feature('TRANSCRIPT_CLASSIFIER')) {
    resetAutoModeGateCheck()
    void checkAndDisableAutoModeIfNeeded(
      appState.toolPermissionContext,
      context.setAppState,
      appState.fastMode,
    )
  }
  context.setAppState(prev => ({
    ...prev,
    authVersion: prev.authVersion + 1,
  }))
}

export async function call(
  onDone: LocalJSXCommandOnDone,
  context: LocalJSXCommandContext,
): Promise<React.ReactNode> {
  if (isOpenAIChatGptOAuthMode()) {
    return <OpenAIChatGptLogin onDone={onDone} context={context} />
  }

  return (
    <Login
      onDone={async success => {
        if (success) {
          await runPostLoginRefresh(context)
        }
        onDone(success ? 'Login successful' : 'Login interrupted')
      }}
    />
  )
}

function OpenAIChatGptLogin({
  onDone,
  context,
}: {
  onDone: LocalJSXCommandOnDone
  context: LocalJSXCommandContext
}): React.ReactNode {
  const finishedRef = React.useRef(false)

  React.useEffect(() => {
    void (async () => {
      try {
        await performOpenAIChatGptLogin({ reportProgress: false })
        await refreshOpenAIChatGptModelCatalog({ force: true })
        if (finishedRef.current) return
        finishedRef.current = true
        await runPostLoginRefresh(context)
        onDone('Login successful')
      } catch (error) {
        if (finishedRef.current) return
        finishedRef.current = true
        onDone(
          `Login failed: ${error instanceof Error ? error.message : String(error)}`,
          { display: 'system' },
        )
      }
    })()
  }, [context, onDone])

  return (
    <Dialog
      title="Login"
      onCancel={() => {
        if (finishedRef.current) return
        finishedRef.current = true
        onDone('Login interrupted')
      }}
      color="permission"
      inputGuide={exitState =>
        exitState.pending ? (
          <Text>Press {exitState.keyName} again to exit</Text>
        ) : (
          <ConfigurableShortcutHint
            action="confirm:no"
            context="Confirmation"
            fallback="Esc"
            description="cancel"
          />
        )
      }
    >
      <Text>Opening browser for OpenAI ChatGPT sign-in…</Text>
    </Dialog>
  )
}

export function Login(props: {
  onDone: (success: boolean, model?: string) => void
  startingMessage?: string
}) {
  const mainLoopModel = useMainLoopModel()
  return (
    <Dialog
      title="Login"
      onCancel={() => props.onDone(false, mainLoopModel)}
      color="permission"
      inputGuide={exitState =>
        exitState.pending ? (
          <Text>Press {exitState.keyName} again to exit</Text>
        ) : (
          <ConfigurableShortcutHint
            action="confirm:no"
            context="Confirmation"
            fallback="Esc"
            description="cancel"
          />
        )
      }
    >
      <ConsoleOAuthFlow
        onDone={() => props.onDone(true, mainLoopModel)}
        startingMessage={props.startingMessage}
      />
    </Dialog>
  )
}
