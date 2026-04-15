import * as React from 'react'
import { clearTrustedDeviceTokenCache } from '../../bridge/trustedDevice.js'
import { Text } from '../../ink.js'
import { refreshGrowthBookAfterAuthChange } from '../../services/analytics/growthbook.js'
import { getGroveNoticeConfig, getGroveSettings } from '../../services/api/grove.js'
import {
  clearStoredOpenAIChatGptTokens,
  isOpenAIChatGptOAuthMode,
} from '../../services/oauth/openaiChatgpt.js'
import { clearPolicyLimitsCache } from '../../services/policyLimits/index.js'
import { clearRemoteManagedSettingsCache } from '../../services/remoteManagedSettings/index.js'
import { getClaudeAIOAuthTokens, removeApiKey } from '../../utils/auth.js'
import { clearBetasCaches } from '../../utils/betas.js'
import { saveGlobalConfig } from '../../utils/config.js'
import { gracefulShutdownSync } from '../../utils/gracefulShutdown.js'
import { getSecureStorage } from '../../utils/secureStorage/index.js'
import { clearToolSchemaCache } from '../../utils/toolSchemaCache.js'
import { resetUserCache } from '../../utils/user.js'

export async function performLogout({
  clearOnboarding = false,
}: {
  clearOnboarding?: boolean
}): Promise<void> {
  const { flushTelemetry } = await import(
    '../../utils/telemetry/instrumentation.js'
  )
  await flushTelemetry()
  await removeApiKey()

  const secureStorage = getSecureStorage()
  secureStorage.delete()
  await clearAuthRelatedCaches()
  saveGlobalConfig(current => {
    const updated = { ...current }
    if (clearOnboarding) {
      updated.hasCompletedOnboarding = false
      updated.subscriptionNoticeCount = 0
      updated.hasAvailableSubscription = false
      if (updated.customApiKeyResponses?.approved) {
        updated.customApiKeyResponses = {
          ...updated.customApiKeyResponses,
          approved: [],
        }
      }
    }
    updated.oauthAccount = undefined
    return updated
  })
}

export async function clearAuthRelatedCaches(): Promise<void> {
  getClaudeAIOAuthTokens.cache?.clear?.()
  clearTrustedDeviceTokenCache()
  clearBetasCaches()
  clearToolSchemaCache()
  resetUserCache()
  refreshGrowthBookAfterAuthChange()
  getGroveNoticeConfig.cache?.clear?.()
  getGroveSettings.cache?.clear?.()
  await clearRemoteManagedSettingsCache()
  await clearPolicyLimitsCache()
}

async function performOpenAILogout(): Promise<string> {
  const removed = clearStoredOpenAIChatGptTokens()
  saveGlobalConfig(current => ({
    ...current,
    openAIChatGptModelCatalogCache: undefined,
    openAIChatGptModelCatalogFetchedAt: undefined,
    openAIChatGptModelCatalogEtag: undefined,
    openAIChatGptModelCatalogVersion: undefined,
  }))
  await clearAuthRelatedCaches()
  if (process.env.OPENAI_AUTH_TOKEN) {
    return 'Stored OpenAI ChatGPT credentials cleared, but OPENAI_AUTH_TOKEN is still set in the environment.'
  }
  return removed
    ? 'Successfully logged out from your OpenAI ChatGPT account.'
    : 'No stored OpenAI ChatGPT login found.'
}

export async function call(): Promise<React.ReactNode> {
  let messageText: string

  if (isOpenAIChatGptOAuthMode()) {
    messageText = await performOpenAILogout()
  } else {
    await performLogout({ clearOnboarding: true })
    messageText = 'Successfully logged out from your Anthropic account.'
  }

  const message = <Text>{messageText}</Text>
  setTimeout(() => {
    gracefulShutdownSync(0, 'logout')
  }, 200)
  return message
}
