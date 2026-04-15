import type { Command } from '../../commands.js'
import { shouldInferenceConfigCommandBeImmediate } from '../../utils/immediateCommand.js'
import { getCurrentInferenceProviderMode, getInferenceModelDisplayLabel, getInferenceProviderSurfaceLabel } from '../../utils/inferencePreferences.js'
import { getMainLoopModel } from '../../utils/model/model.js'

export default {
  type: 'local-jsx',
  name: 'model',
  get description() {
    const provider = getCurrentInferenceProviderMode()
    return `Set the AI model for Claude Code (currently ${getInferenceModelDisplayLabel({ provider, currentClaudeLikeModel: getMainLoopModel() })} on ${getInferenceProviderSurfaceLabel(provider)})`
  },
  argumentHint: '[model]',
  get immediate() {
    return shouldInferenceConfigCommandBeImmediate()
  },
  load: () => import('./model.js'),
} satisfies Command
