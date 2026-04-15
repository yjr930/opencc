import type { Command } from '../../commands.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { getCurrentInferenceProviderMode, getInferenceProviderLabel } from '../../utils/inferencePreferences.js'

export default {
  type: 'local-jsx',
  name: 'logout',
  get description() {
    return getCurrentInferenceProviderMode() === 'openai-chatgpt-codex'
      ? `Sign out from ${getInferenceProviderLabel('openai-chatgpt-codex')}`
      : 'Sign out from your Anthropic account'
  },
  isEnabled: () => !isEnvTruthy(process.env.DISABLE_LOGOUT_COMMAND),
  load: () => import('./logout.js'),
} satisfies Command
