import type { Command } from '../../commands.js'
import {
  getCurrentInferenceProviderMode,
  getCurrentOpenAICompatibleBackendConfig,
} from '../../utils/inferencePreferences.js'

export default {
  type: 'local-jsx',
  name: 'backend',
  get description() {
    const backend = getCurrentOpenAICompatibleBackendConfig()
    return getCurrentInferenceProviderMode() === 'openai'
      ? `Set the OpenAI-compatible backend (currently ${backend?.name || 'environment defaults'})`
      : 'Set the OpenAI-compatible backend'
  },
  argumentHint: '[backend-id]',
  load: () => import('./backend.js'),
} satisfies Command
