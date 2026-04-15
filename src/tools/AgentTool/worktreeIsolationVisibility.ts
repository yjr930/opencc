import {
  getExposeAgentWorktreeIsolationForSession,
} from '../../bootstrap/state.js'
import { getInitialSettings } from '../../utils/settings/settings.js'

export function shouldHideAgentWorktreeIsolationFromModel(): boolean {
  if (getExposeAgentWorktreeIsolationForSession()) return false
  return getInitialSettings().agentTool?.hideWorktreeIsolationFromModel === true
}
