/**
 * CancelRequestHandler component for handling cancel/escape keybinding.
 *
 * Must be rendered inside KeybindingSetup to have access to the keybinding context.
 * This component renders nothing - it just registers the cancel keybinding handler.
 */
import { useCallback, useRef } from 'react'
import { logEvent } from 'src/services/analytics/index.js'
import type { AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from 'src/services/analytics/metadata.js'
import {
  useAppState,
  useAppStateStore,
  useSetAppState,
} from 'src/state/AppState.js'
import { isVimModeEnabled } from '../components/PromptInput/utils.js'
import type { ToolUseConfirm } from '../components/permissions/PermissionRequest.js'
import type { SpinnerMode } from '../components/Spinner/types.js'
import { useNotifications } from '../context/notifications.js'
import { useIsOverlayActive } from '../context/overlayContext.js'
import { useCommandQueue } from '../hooks/useCommandQueue.js'
import { getShortcutDisplay } from '../keybindings/shortcutFormat.js'
import { useKeybinding } from '../keybindings/useKeybinding.js'
import type { Screen } from '../screens/REPL.js'
import { exitTeammateView } from '../state/teammateViewHelpers.js'
import {
  killAllRunningAgentTasks,
  markAgentsNotified,
} from '../tasks/LocalAgentTask/LocalAgentTask.js'
import type { PromptInputMode, VimMode } from '../types/textInputTypes.js'
import {
  clearCommandQueue,
  enqueuePendingNotification,
  hasCommandsInQueue,
} from '../utils/messageQueueManager.js'
import { emitTaskTerminatedSdk } from '../utils/sdkEventQueue.js'

/** Time window in ms during which a second press kills all background agents. */
const KILL_AGENTS_CONFIRM_WINDOW_MS = 3000

type CancelRequestHandlerProps = {
  setToolUseConfirmQueue: (
    f: (toolUseConfirmQueue: ToolUseConfirm[]) => ToolUseConfirm[],
  ) => void
  onCancel: () => void
  onAgentsKilled: () => void
  isMessageSelectorVisible: boolean
  screen: Screen
  abortSignal?: AbortSignal
  hasActiveRequest?: boolean
  popCommandFromQueue?: () => void
  vimMode?: VimMode
  isLocalJSXCommand?: boolean
  isSearchingHistory?: boolean
  isHelpOpen?: boolean
  inputMode?: PromptInputMode
  inputValue?: string
  streamMode?: SpinnerMode
}

function canCancelActiveRequest(
  abortSignal: AbortSignal | undefined,
  hasActiveRequest: boolean | undefined,
): boolean {
  return (abortSignal !== undefined && !abortSignal.aborted) || !!hasActiveRequest
}

function hasAbortedLocalSignal(abortSignal: AbortSignal | undefined): boolean {
  return abortSignal !== undefined && abortSignal.aborted
}

function canPopQueuedCommand(queuedCommandsLength: number): boolean {
  return queuedCommandsLength > 0
}

function shouldActivateEscape(input: {
  isContextActive: boolean
  canCancelRunningTask: boolean
  hasQueuedCommands: boolean
  isInSpecialModeWithEmptyInput: boolean
  isViewingTeammate: boolean
}): boolean {
  return (
    input.isContextActive &&
    (input.canCancelRunningTask || input.hasQueuedCommands) &&
    !input.isInSpecialModeWithEmptyInput &&
    !input.isViewingTeammate
  )
}

function shouldActivateCtrlC(input: {
  isContextActive: boolean
  canCancelRunningTask: boolean
  hasQueuedCommands: boolean
  isViewingTeammate: boolean
}): boolean {
  return (
    input.isContextActive &&
    (input.canCancelRunningTask || input.hasQueuedCommands || input.isViewingTeammate)
  )
}

function shouldExitSpecialInputMode(
  inputMode: PromptInputMode | undefined,
  inputValue: string | undefined,
): boolean {
  return inputMode !== undefined && inputMode !== 'prompt' && !inputValue
}

function shouldDeferToTeammateView(viewSelectionMode: string | undefined): boolean {
  return viewSelectionMode === 'viewing-agent'
}

function shouldIgnoreBecauseContextInactive(input: {
  screen: Screen
  isSearchingHistory: boolean | undefined
  isMessageSelectorVisible: boolean
  isLocalJSXCommand: boolean | undefined
  isHelpOpen: boolean | undefined
  isOverlayActive: boolean
  vimMode: VimMode | undefined
}): boolean {
  return (
    input.screen === 'transcript' ||
    !!input.isSearchingHistory ||
    input.isMessageSelectorVisible ||
    !!input.isLocalJSXCommand ||
    !!input.isHelpOpen ||
    input.isOverlayActive ||
    (isVimModeEnabled() && input.vimMode === 'INSERT')
  )
}

function shouldCancelImmediately(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
}): boolean {
  return canCancelActiveRequest(input.abortSignal, input.hasActiveRequest)
}

function shouldIgnoreEscapeBecauseSignalIsOnlyStale(
  abortSignal: AbortSignal | undefined,
  hasActiveRequest: boolean | undefined,
): boolean {
  return hasAbortedLocalSignal(abortSignal) && !hasActiveRequest
}

function hasQueuedCommandsPending(queuedCommandsLength: number): boolean {
  return canPopQueuedCommand(queuedCommandsLength)
}

function shouldFallbackCancel(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
  queuedCommandsLength: number
}): boolean {
  return (
    !shouldIgnoreEscapeBecauseSignalIsOnlyStale(
      input.abortSignal,
      input.hasActiveRequest,
    ) && !hasQueuedCommandsPending(input.queuedCommandsLength)
  )
}

function shouldUsePopCommandFromQueue(
  abortSignal: AbortSignal | undefined,
  hasActiveRequest: boolean | undefined,
  queuedCommandsLength: number,
): boolean {
  return (
    !shouldCancelImmediately({ abortSignal, hasActiveRequest }) &&
    hasQueuedCommandsPending(queuedCommandsLength)
  )
}

function getCancelRunningTaskState(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
}): boolean {
  return canCancelActiveRequest(input.abortSignal, input.hasActiveRequest)
}

function getQueuedCommandState(queuedCommandsLength: number): boolean {
  return hasQueuedCommandsPending(queuedCommandsLength)
}

function getContextActiveState(input: {
  screen: Screen
  isSearchingHistory: boolean | undefined
  isMessageSelectorVisible: boolean
  isLocalJSXCommand: boolean | undefined
  isHelpOpen: boolean | undefined
  isOverlayActive: boolean
  vimMode: VimMode | undefined
}): boolean {
  return !shouldIgnoreBecauseContextInactive(input)
}

function getSpecialModeState(
  inputMode: PromptInputMode | undefined,
  inputValue: string | undefined,
): boolean {
  return shouldExitSpecialInputMode(inputMode, inputValue)
}

function getViewingTeammateState(viewSelectionMode: string | undefined): boolean {
  return shouldDeferToTeammateView(viewSelectionMode)
}

function shouldUseCancelHandler(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
  queuedCommandsLength: number
}): boolean {
  return (
    shouldCancelImmediately({
      abortSignal: input.abortSignal,
      hasActiveRequest: input.hasActiveRequest,
    }) || shouldFallbackCancel(input)
  )
}

function shouldUseQueueHandler(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
  queuedCommandsLength: number
}): boolean {
  return shouldUsePopCommandFromQueue(
    input.abortSignal,
    input.hasActiveRequest,
    input.queuedCommandsLength,
  )
}

function shouldHandleCancel(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
  queuedCommandsLength: number
}): boolean {
  return shouldUseCancelHandler(input) || shouldUseQueueHandler(input)
}

function createCancelStates(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
  queuedCommandsLength: number
  screen: Screen
  isSearchingHistory: boolean | undefined
  isMessageSelectorVisible: boolean
  isLocalJSXCommand: boolean | undefined
  isHelpOpen: boolean | undefined
  isOverlayActive: boolean
  vimMode: VimMode | undefined
  inputMode: PromptInputMode | undefined
  inputValue: string | undefined
  viewSelectionMode: string | undefined
}) {
  const canCancelRunningTask = getCancelRunningTaskState({
    abortSignal: input.abortSignal,
    hasActiveRequest: input.hasActiveRequest,
  })
  const hasQueuedCommands = getQueuedCommandState(input.queuedCommandsLength)
  const isContextActive = getContextActiveState({
    screen: input.screen,
    isSearchingHistory: input.isSearchingHistory,
    isMessageSelectorVisible: input.isMessageSelectorVisible,
    isLocalJSXCommand: input.isLocalJSXCommand,
    isHelpOpen: input.isHelpOpen,
    isOverlayActive: input.isOverlayActive,
    vimMode: input.vimMode,
  })
  const isInSpecialModeWithEmptyInput = getSpecialModeState(
    input.inputMode,
    input.inputValue,
  )
  const isViewingTeammate = getViewingTeammateState(input.viewSelectionMode)
  return {
    canCancelRunningTask,
    hasQueuedCommands,
    isContextActive,
    isInSpecialModeWithEmptyInput,
    isViewingTeammate,
  }
}

function shouldEscapeBeActive(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
  queuedCommandsLength: number
  screen: Screen
  isSearchingHistory: boolean | undefined
  isMessageSelectorVisible: boolean
  isLocalJSXCommand: boolean | undefined
  isHelpOpen: boolean | undefined
  isOverlayActive: boolean
  vimMode: VimMode | undefined
  inputMode: PromptInputMode | undefined
  inputValue: string | undefined
  viewSelectionMode: string | undefined
}): boolean {
  const states = createCancelStates(input)
  return shouldActivateEscape(states)
}

function shouldCtrlCBeActive(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
  queuedCommandsLength: number
  screen: Screen
  isSearchingHistory: boolean | undefined
  isMessageSelectorVisible: boolean
  isLocalJSXCommand: boolean | undefined
  isHelpOpen: boolean | undefined
  isOverlayActive: boolean
  vimMode: VimMode | undefined
  inputMode: PromptInputMode | undefined
  inputValue: string | undefined
  viewSelectionMode: string | undefined
}): boolean {
  const states = createCancelStates(input)
  return shouldActivateCtrlC(states)
}

function shouldCancelTaskNow(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
}): boolean {
  return shouldCancelImmediately(input)
}

function shouldPopQueuedCommandsNow(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
  queuedCommandsLength: number
}): boolean {
  return shouldUseQueueHandler(input)
}

function shouldFallbackToCancel(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
  queuedCommandsLength: number
}): boolean {
  return shouldFallbackCancel(input)
}

function getViewSelectionModeValue(viewSelectionMode: string): string {
  return viewSelectionMode
}

function getQueuedCommandsLengthValue(queuedCommandsLength: number): number {
  return queuedCommandsLength
}

function getStreamModeValue(streamMode: SpinnerMode | undefined) {
  return streamMode as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
}

function getCancelTelemetryProps(streamMode: SpinnerMode | undefined) {
  return {
    source: 'escape' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    streamMode: getStreamModeValue(streamMode),
  }
}

function clearToolUseConfirmQueue(
  setToolUseConfirmQueue: CancelRequestHandlerProps['setToolUseConfirmQueue'],
): void {
  setToolUseConfirmQueue(() => [])
}

function tryPopQueuedCommand(
  popCommandFromQueue: (() => void) | undefined,
): boolean {
  if (!popCommandFromQueue) {
    return false
  }
  popCommandFromQueue()
  return true
}

function handleFallbackCancel(input: {
  setToolUseConfirmQueue: CancelRequestHandlerProps['setToolUseConfirmQueue']
  onCancel: () => void
}): void {
  clearToolUseConfirmQueue(input.setToolUseConfirmQueue)
  input.onCancel()
}

function handleImmediateCancel(input: {
  setToolUseConfirmQueue: CancelRequestHandlerProps['setToolUseConfirmQueue']
  onCancel: () => void
}): void {
  clearToolUseConfirmQueue(input.setToolUseConfirmQueue)
  input.onCancel()
}

function createCancelHandlerArgs(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
  queuedCommandsLength: number
  popCommandFromQueue: (() => void) | undefined
  setToolUseConfirmQueue: CancelRequestHandlerProps['setToolUseConfirmQueue']
  onCancel: () => void
}): {
  shouldCancelNow: boolean
  shouldPopQueueNow: boolean
} {
  return {
    shouldCancelNow: shouldCancelTaskNow({
      abortSignal: input.abortSignal,
      hasActiveRequest: input.hasActiveRequest,
    }),
    shouldPopQueueNow: shouldPopQueuedCommandsNow({
      abortSignal: input.abortSignal,
      hasActiveRequest: input.hasActiveRequest,
      queuedCommandsLength: input.queuedCommandsLength,
    }),
  }
}

function runCancelHandler(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
  queuedCommandsLength: number
  popCommandFromQueue: (() => void) | undefined
  setToolUseConfirmQueue: CancelRequestHandlerProps['setToolUseConfirmQueue']
  onCancel: () => void
}): void {
  const { shouldCancelNow, shouldPopQueueNow } = createCancelHandlerArgs(input)
  if (shouldCancelNow) {
    handleImmediateCancel({
      setToolUseConfirmQueue: input.setToolUseConfirmQueue,
      onCancel: input.onCancel,
    })
    return
  }
  if (shouldPopQueueNow && tryPopQueuedCommand(input.popCommandFromQueue)) {
    return
  }
  handleFallbackCancel({
    setToolUseConfirmQueue: input.setToolUseConfirmQueue,
    onCancel: input.onCancel,
  })
}

function createCtrlCHandlerArgs(input: {
  isViewingTeammate: boolean
  killAllAgentsAndNotify: () => boolean
  setAppState: ReturnType<typeof useSetAppState>
  canCancelRunningTask: boolean
  hasQueuedCommands: boolean
  handleCancel: () => void
}) {
  return input
}

function runCtrlCHandler(input: ReturnType<typeof createCtrlCHandlerArgs>): void {
  if (input.isViewingTeammate) {
    input.killAllAgentsAndNotify()
    exitTeammateView(input.setAppState)
  }
  if (input.canCancelRunningTask || input.hasQueuedCommands) {
    input.handleCancel()
  }
}

function getCancelStatesForComponent(input: {
  abortSignal: AbortSignal | undefined
  hasActiveRequest: boolean | undefined
  queuedCommandsLength: number
  screen: Screen
  isSearchingHistory: boolean | undefined
  isMessageSelectorVisible: boolean
  isLocalJSXCommand: boolean | undefined
  isHelpOpen: boolean | undefined
  isOverlayActive: boolean
  vimMode: VimMode | undefined
  inputMode: PromptInputMode | undefined
  inputValue: string | undefined
  viewSelectionMode: string | undefined
}) {
  return createCancelStates(input)
}

function getEscapeActiveForComponent(input: Parameters<typeof shouldEscapeBeActive>[0]): boolean {
  return shouldEscapeBeActive(input)
}

function getCtrlCActiveForComponent(input: Parameters<typeof shouldCtrlCBeActive>[0]): boolean {
  return shouldCtrlCBeActive(input)
}

function getCancelRequestSource() {
  return 'escape' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
}

function getSpinnerModeTelemetry(streamMode: SpinnerMode | undefined) {
  return streamMode as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
}

function logCancelEvent(streamMode: SpinnerMode | undefined): void {
  logEvent('tengu_cancel', {
    source: getCancelRequestSource(),
    streamMode: getSpinnerModeTelemetry(streamMode),
  })
}

function logKillAgentsEvent(): void {
  logEvent('tengu_cancel', {
    source: 'kill_agents' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  })
}

function hasRunningAgents(tasks: ReturnType<ReturnType<typeof useAppStateStore>['getState']>['tasks']): boolean {
  return Object.values(tasks).some(
    t => t.type === 'local_agent' && t.status === 'running',
  )
}

function getRunningAgentEntries(tasks: ReturnType<ReturnType<typeof useAppStateStore>['getState']>['tasks']) {
  return Object.entries(tasks).filter(
    ([, t]) => t.type === 'local_agent' && t.status === 'running',
  )
}

function getKillAgentsShortcut(): string {
  return getShortcutDisplay('chat:killAgents', 'Chat', 'ctrl+x ctrl+k')
}

function clearKillAgentsNotification(removeNotification: (key: string) => void): void {
  removeNotification('kill-agents-confirm')
}

function addNoAgentsNotification(addNotification: ReturnType<typeof useNotifications>['addNotification']): void {
  addNotification({
    key: 'kill-agents-none',
    text: 'No background agents running',
    priority: 'immediate',
    timeoutMs: 2000,
  })
}

function addKillAgentsConfirmation(
  addNotification: ReturnType<typeof useNotifications>['addNotification'],
): void {
  addNotification({
    key: 'kill-agents-confirm',
    text: `Press ${getKillAgentsShortcut()} again to stop background agents`,
    priority: 'immediate',
    timeoutMs: KILL_AGENTS_CONFIRM_WINDOW_MS,
  })
}

function shouldConfirmKillAgents(lastPressAt: number, now: number): boolean {
  return now - lastPressAt <= KILL_AGENTS_CONFIRM_WINDOW_MS
}

/**
 * Component that handles cancel requests via keybinding.
 * Renders null but registers the 'chat:cancel' keybinding handler.
 */
export function CancelRequestHandler(props: CancelRequestHandlerProps): null {
  const {
    setToolUseConfirmQueue,
    onCancel,
    onAgentsKilled,
    isMessageSelectorVisible,
    screen,
    abortSignal,
    hasActiveRequest,
    popCommandFromQueue,
    vimMode,
    isLocalJSXCommand,
    isSearchingHistory,
    isHelpOpen,
    inputMode,
    inputValue,
    streamMode,
  } = props
  const store = useAppStateStore()
  const setAppState = useSetAppState()
  const queuedCommandsLength = useCommandQueue().length
  const { addNotification, removeNotification } = useNotifications()
  const lastKillAgentsPressRef = useRef<number>(0)
  const viewSelectionMode = useAppState(s => s.viewSelectionMode)

  const handleCancel = useCallback(() => {
    logCancelEvent(streamMode)
    runCancelHandler({
      abortSignal,
      hasActiveRequest,
      queuedCommandsLength,
      popCommandFromQueue,
      setToolUseConfirmQueue,
      onCancel,
    })
  }, [
    abortSignal,
    hasActiveRequest,
    queuedCommandsLength,
    popCommandFromQueue,
    setToolUseConfirmQueue,
    onCancel,
    streamMode,
  ])

  // Determine if this handler should be active
  // Other contexts (Transcript, HistorySearch, Help) have their own escape handlers
  // Overlays (ModelPicker, ThinkingToggle, etc.) register themselves via useRegisterOverlay
  // Local JSX commands (like /model, /btw) handle their own input
  const isOverlayActive = useIsOverlayActive()
  const cancelStates = getCancelStatesForComponent({
    abortSignal,
    hasActiveRequest,
    queuedCommandsLength,
    screen,
    isSearchingHistory,
    isMessageSelectorVisible,
    isLocalJSXCommand,
    isHelpOpen,
    isOverlayActive,
    vimMode,
    inputMode,
    inputValue,
    viewSelectionMode: getViewSelectionModeValue(viewSelectionMode),
  })
  const {
    canCancelRunningTask,
    hasQueuedCommands,
    isViewingTeammate,
  } = cancelStates

  // Escape (chat:cancel) defers to mode-exit when in special mode with empty
  // input, and to useBackgroundTaskNavigation when viewing a teammate
  const isEscapeActive = getEscapeActiveForComponent({
    abortSignal,
    hasActiveRequest,
    queuedCommandsLength: getQueuedCommandsLengthValue(queuedCommandsLength),
    screen,
    isSearchingHistory,
    isMessageSelectorVisible,
    isLocalJSXCommand,
    isHelpOpen,
    isOverlayActive,
    vimMode,
    inputMode,
    inputValue,
    viewSelectionMode: getViewSelectionModeValue(viewSelectionMode),
  })

  // Ctrl+C (app:interrupt): when viewing a teammate, stops everything and
  // returns to main thread. Otherwise just handleCancel. Must NOT claim
  // ctrl+c when main is idle at the prompt — that blocks the copy-selection
  // handler and double-press-to-exit from ever seeing the keypress.
  const isCtrlCActive = getCtrlCActiveForComponent({
    abortSignal,
    hasActiveRequest,
    queuedCommandsLength: getQueuedCommandsLengthValue(queuedCommandsLength),
    screen,
    isSearchingHistory,
    isMessageSelectorVisible,
    isLocalJSXCommand,
    isHelpOpen,
    isOverlayActive,
    vimMode,
    inputMode,
    inputValue,
    viewSelectionMode: getViewSelectionModeValue(viewSelectionMode),
  })

  useKeybinding('chat:cancel', handleCancel, {
    context: 'Chat',
    isActive: isEscapeActive,
  })

  // Shared kill path: stop all agents, suppress per-agent notifications,
  // emit SDK events, enqueue a single aggregate model-facing notification.
  // Returns true if anything was killed.
  const killAllAgentsAndNotify = useCallback((): boolean => {
    const tasks = store.getState().tasks
    const running = Object.entries(tasks).filter(
      ([, t]) => t.type === 'local_agent' && t.status === 'running',
    )
    if (running.length === 0) return false
    killAllRunningAgentTasks(tasks, setAppState)
    const descriptions: string[] = []
    for (const [taskId, task] of running) {
      markAgentsNotified(taskId, setAppState)
      descriptions.push(task.description)
      emitTaskTerminatedSdk(taskId, 'stopped', {
        toolUseId: task.toolUseId,
        summary: task.description,
      })
    }
    const summary =
      descriptions.length === 1
        ? `Background agent "${descriptions[0]}" was stopped by the user.`
        : `${descriptions.length} background agents were stopped by the user: ${descriptions.map(d => `"${d}"`).join(', ')}.`
    enqueuePendingNotification({ value: summary, mode: 'task-notification' })
    onAgentsKilled()
    return true
  }, [store, setAppState, onAgentsKilled])

  // Ctrl+C (app:interrupt). Scoped to teammate-view: killing agents from the
  // main prompt stays a deliberate gesture (chat:killAgents), not a
  // side-effect of cancelling a turn.
  const handleInterrupt = useCallback(() => {
    runCtrlCHandler(
      createCtrlCHandlerArgs({
        isViewingTeammate,
        killAllAgentsAndNotify,
        setAppState,
        canCancelRunningTask,
        hasQueuedCommands,
        handleCancel,
      }),
    )
  }, [
    isViewingTeammate,
    killAllAgentsAndNotify,
    setAppState,
    canCancelRunningTask,
    hasQueuedCommands,
    handleCancel,
  ])

  useKeybinding('app:interrupt', handleInterrupt, {
    context: 'Global',
    isActive: isCtrlCActive,
  })

  // chat:killAgents uses a two-press pattern: first press shows a
  // confirmation hint, second press within the window actually kills all
  // agents. Reads tasks from the store directly to avoid stale closures.
  const handleKillAgents = useCallback(() => {
    const tasks = store.getState().tasks
    const hasRunningAgents = Object.values(tasks).some(
      t => t.type === 'local_agent' && t.status === 'running',
    )
    if (!hasRunningAgents) {
      addNotification({
        key: 'kill-agents-none',
        text: 'No background agents running',
        priority: 'immediate',
        timeoutMs: 2000,
      })
      return
    }
    const now = Date.now()
    const elapsed = now - lastKillAgentsPressRef.current
    if (elapsed <= KILL_AGENTS_CONFIRM_WINDOW_MS) {
      // Second press within window -- kill all background agents
      lastKillAgentsPressRef.current = 0
      removeNotification('kill-agents-confirm')
      logEvent('tengu_cancel', {
        source:
          'kill_agents' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })
      clearCommandQueue()
      killAllAgentsAndNotify()
      return
    }
    // First press -- show confirmation hint in status bar
    lastKillAgentsPressRef.current = now
    const shortcut = getShortcutDisplay(
      'chat:killAgents',
      'Chat',
      'ctrl+x ctrl+k',
    )
    addNotification({
      key: 'kill-agents-confirm',
      text: `Press ${shortcut} again to stop background agents`,
      priority: 'immediate',
      timeoutMs: KILL_AGENTS_CONFIRM_WINDOW_MS,
    })
  }, [store, addNotification, removeNotification, killAllAgentsAndNotify])

  // Must stay always-active: ctrl+x is consumed as a chord prefix regardless
  // of isActive (because ctrl+x ctrl+e is always live), so an inactive handler
  // here would leak ctrl+k to readline kill-line. Handler gates internally.
  useKeybinding('chat:killAgents', handleKillAgents, {
    context: 'Chat',
  })

  return null
}
