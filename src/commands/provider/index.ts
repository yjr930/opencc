import type { Command } from '../../commands.js'
import { shouldInferenceConfigCommandBeImmediate } from '../../utils/immediateCommand.js'
import {
  getCurrentInferenceProviderMode,
  getInferenceProviderSurfaceLabel,
} from '../../utils/inferencePreferences.js'

export default {
  type: 'local-jsx',
  name: 'provider',
  get description() {
    return `Set the inference provider (currently ${getInferenceProviderSurfaceLabel(getCurrentInferenceProviderMode())})`
  },
  argumentHint: '[provider]',
  get immediate() {
    return shouldInferenceConfigCommandBeImmediate()
  },
  load: () => import('./provider.js'),
} satisfies Command
