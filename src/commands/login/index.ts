import type { Command } from '../../commands.js'
import { hasAnthropicApiKeyAuth } from '../../utils/auth.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { getCurrentInferenceProviderMode, getInferenceProviderLabel } from '../../utils/inferencePreferences.js'

export default () =>
  ({
    type: 'local-jsx',
    name: 'login',
    description:
      getCurrentInferenceProviderMode() === 'openai-chatgpt-codex'
        ? `Sign in with ${getInferenceProviderLabel('openai-chatgpt-codex')}`
        : hasAnthropicApiKeyAuth()
          ? 'Switch Anthropic accounts'
          : 'Sign in with your Anthropic account',
    isEnabled: () => !isEnvTruthy(process.env.DISABLE_LOGIN_COMMAND),
    load: () => import('./login.js'),
  }) satisfies Command
