import { randomUUID } from 'crypto'
import { mkdir, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import type { SDKControlPermissionRequest, StdoutMessage } from '../entrypoints/sdk/controlTypes.js'
import type { RemotePermissionResponse } from '../remote/RemoteSessionManager.js'
import { getProjectsDir } from '../utils/sessionStorage.js'
import { resolveSessionFilePath } from '../utils/sessionStoragePortable.js'
import { sanitizePath } from '../utils/path.js'
import type { SessionInfo, SessionIndexEntry } from './types.js'
import { DangerousBackend, type DangerousSession } from './backends/dangerousBackend.js'
import { readRecentTranscriptMessages } from './replay.js'
import {
  drainSessionIndexWrites,
  readSessionIndex,
  readSessionIndexSync,
  removeSessionIndexEntry,
  upsertSessionIndexEntry,
  writeSessionIndexSync,
} from './indexStore.js'

export type SessionManagerOptions = {
  idleTimeoutMs?: number
  maxSessions?: number
}

function getTranscriptPathGuess(sessionId: string, cwd: string): string {
  return join(getProjectsDir(), sanitizePath(cwd), `${sessionId}.jsonl`)
}

async function ensureResumableTranscript(sessionId: string, cwd: string): Promise<void> {
  const projectDir = join(getProjectsDir(), sanitizePath(cwd))
  const transcriptPath = getTranscriptPathGuess(sessionId, cwd)
  await mkdir(projectDir, { recursive: true, mode: 0o700 })
  try {
    await writeFile(transcriptPath, '', { flag: 'wx', mode: 0o600 })
  } catch {
    // Keep any existing transcript content.
  }
}

type SessionRecord = SessionInfo & {
  backendSession: DangerousSession
  listeners: Set<(message: StdoutMessage) => void>
  pendingPermissions: Map<string, SDKControlPermissionRequest>
  timer: NodeJS.Timeout | null
  lastActiveAt: number
  recentMessages: StdoutMessage[]
  replayedTranscriptMessages: StdoutMessage[]
  permissionMode?: string
  model?: string
  effort?: string
  pendingSettingsRequestIds: Set<string>
}

function getMessageUuid(message: StdoutMessage): string | undefined {
  if ('uuid' in message && typeof message.uuid === 'string') {
    return message.uuid
  }
  return undefined
}

function hasMessageWithUuid(
  messages: StdoutMessage[],
  uuid: string | undefined,
): boolean {
  if (!uuid) return false
  return messages.some(message => getMessageUuid(message) === uuid)
}

function mergeUniqueMessages(
  replayedTranscriptMessages: StdoutMessage[],
  recentMessages: StdoutMessage[],
): StdoutMessage[] {
  const merged = [...replayedTranscriptMessages]
  for (const message of recentMessages) {
    const uuid = getMessageUuid(message)
    if (hasMessageWithUuid(merged, uuid)) {
      continue
    }
    merged.push(message)
  }
  return merged
}

function isReplayMessage(message: StdoutMessage): boolean {
  return 'isReplay' in message && message.isReplay === true
}

function shouldTransitionOutOfRestoring(message: StdoutMessage): boolean {
  return (
    (message.type === 'system' && message.subtype === 'init') ||
    !isReplayMessage(message)
  )
}

function appendRecentMessage(record: SessionRecord, message: StdoutMessage): void {
  const uuid = getMessageUuid(message)
  if (
    hasMessageWithUuid(record.replayedTranscriptMessages, uuid) ||
    hasMessageWithUuid(record.recentMessages, uuid)
  ) {
    return
  }

  record.recentMessages.push(message)
  if (record.recentMessages.length > 200) {
    record.recentMessages.splice(0, record.recentMessages.length - 200)
  }
}

function isBufferableRecentMessage(message: StdoutMessage): boolean {
  if (message.type === 'assistant') return true
  if (message.type === 'user') return true
  if (message.type === 'result') return true
  if (message.type === 'tool_progress') return true
  if (message.type === 'auth_status') return true
  if (message.type === 'system') {
    return message.subtype !== 'init'
  }
  if (message.type === 'control_request') {
    return message.request.subtype === 'can_use_tool'
  }
  return false
}

function isInitSystemMessage(message: StdoutMessage): boolean {
  return message.type === 'system' && message.subtype === 'init'
}

function hasNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function maybeApplyInitSettings(
  record: SessionRecord,
  message: StdoutMessage,
): void {
  if (!isInitSystemMessage(message)) {
    return
  }

  if (hasNonEmptyString(message.permissionMode)) {
    record.permissionMode = message.permissionMode
  }
  if (hasNonEmptyString(message.model)) {
    record.model = message.model
  }
  if ('effort' in message && hasNonEmptyString(message.effort)) {
    record.effort = message.effort
  }
}

function maybeSetIdleLive(record: SessionRecord, message: StdoutMessage): boolean {
  if (message.type !== 'result') {
    return false
  }
  record.status = 'idle-live'
  return true
}

function maybeRefreshSettingsAfterResult(
  record: SessionRecord,
  message: StdoutMessage,
): void {
  if (message.type === 'result') {
    record.backendSession.requestSettings()
  }
}

function maybeTrackPendingSettingsRequest(
  record: SessionRecord,
  message: StdoutMessage,
): void {
  if (message.type === 'control_request') {
    if (
      message.request.subtype === 'set_model' ||
      message.request.subtype === 'set_permission_mode' ||
      message.request.subtype === 'set_max_thinking_tokens'
    ) {
      record.backendSession.requestSettings()
    }
    if (message.request.subtype === 'get_settings') {
      record.pendingSettingsRequestIds.add(message.request_id)
    }
  }

  if (message.type === 'control_cancel_request') {
    record.pendingSettingsRequestIds.delete(message.request_id)
  }
}

function maybeClearPendingSettingsRequest(
  record: SessionRecord,
  message: StdoutMessage,
): void {
  if (
    message.type === 'control_response' &&
    (message.response.subtype === 'success' ||
      message.response.subtype === 'error')
  ) {
    const requestId = message.response.request_id
    if (requestId && record.pendingSettingsRequestIds.has(requestId)) {
      record.pendingSettingsRequestIds.delete(requestId)
    }
  }
}

function maybeApplyStatusPermissionMode(
  record: SessionRecord,
  message: StdoutMessage,
): void {
  if (
    message.type === 'system' &&
    message.subtype === 'status' &&
    hasNonEmptyString(message.permissionMode)
  ) {
    record.permissionMode = message.permissionMode
  }
}

function maybeApplyControlResponseSettings(
  record: SessionRecord,
  message: StdoutMessage,
): void {
  if (
    message.type !== 'control_response' ||
    message.response.subtype !== 'success'
  ) {
    return
  }

  const payload = message.response.response
  if (!payload || typeof payload !== 'object' || !('applied' in payload)) {
    return
  }

  const applied = (payload as { applied?: { model?: unknown; effort?: unknown } })
    .applied
  if (!applied) {
    return
  }

  if (hasNonEmptyString(applied.model)) {
    record.model = applied.model
  }
  if (hasNonEmptyString(applied.effort)) {
    record.effort = applied.effort
  }
}

function maybeTrackPendingPermission(
  record: SessionRecord,
  message: StdoutMessage,
): void {
  if (
    message.type === 'control_request' &&
    message.request.subtype === 'can_use_tool'
  ) {
    record.pendingPermissions.set(message.request_id, message.request)
    record.status = 'detached'
  }
}

export class SessionManager {
  private readonly sessions = new Map<string, SessionRecord>()

  private persistRecord(record: SessionRecord): void {
    void upsertSessionIndexEntry(record.id, {
      sessionId: record.id,
      transcriptSessionId: record.id,
      cwd: record.workDir,
      permissionMode: record.permissionMode,
      model: record.model,
      effort: record.effort,
      createdAt: record.createdAt,
      lastActiveAt: record.lastActiveAt,
      status: record.status,
    })
  }

  constructor(
    private readonly backend: DangerousBackend,
    private readonly options: SessionManagerOptions = {},
  ) {}

  async createSession(input: {
    cwd: string
    serverBaseUrl: string
    authToken: string
    permissionMode?: string
    model?: string
    effort?: string
  }): Promise<{ id: string; workDir: string }> {
    if (
      this.options.maxSessions &&
      this.options.maxSessions > 0 &&
      this.sessions.size >= this.options.maxSessions
    ) {
      throw new Error('Maximum number of sessions reached')
    }

    const id = randomUUID()
    const backendSession = this.backend.spawnSession({
      cwd: input.cwd,
      sessionId: id,
      serverBaseUrl: input.serverBaseUrl,
      authToken: input.authToken,
      permissionMode: input.permissionMode,
      model: input.model,
      effort: input.effort,
      onMessage: message => this.handleMessage(id, message),
      onExit: () => this.handleExit(id),
    })

    const createdAt = Date.now()
    const record: SessionRecord = {
      id,
      status: 'running',
      createdAt,
      workDir: input.cwd,
      process: backendSession.child,
      backendSession,
      listeners: new Set(),
      pendingPermissions: new Map(),
      timer: null,
      lastActiveAt: createdAt,
      recentMessages: [],
      replayedTranscriptMessages: [],
      permissionMode: input.permissionMode,
      model: input.model,
      effort: input.effort,
      pendingSettingsRequestIds: new Set(),
    }
    this.sessions.set(id, record)
    this.persistRecord(record)
    return { id, workDir: input.cwd }
  }

  listSessions(): SessionInfo[] {
    return Array.from(this.sessions.values()).map(record => ({
      id: record.id,
      status: record.status,
      createdAt: record.createdAt,
      workDir: record.workDir,
      process: record.process,
      permissionMode: record.permissionMode,
      model: record.model,
      effort: record.effort,
      sessionKey: record.sessionKey,
    }))
  }

  async listIndexedSessions(): Promise<SessionIndexEntry[]> {
    const index = await readSessionIndex()
    return Object.values(index).sort((a, b) => b.lastActiveAt - a.lastActiveAt)
  }

  getSession(id: string): SessionInfo | null {
    const record = this.sessions.get(id)
    if (!record) return null
    return {
      id: record.id,
      status: record.status,
      createdAt: record.createdAt,
      workDir: record.workDir,
      process: record.process,
      permissionMode: record.permissionMode,
      model: record.model,
      effort: record.effort,
      sessionKey: record.sessionKey,
    }
  }

  async ensureSessionLoaded(input: {
    sessionId: string
    serverBaseUrl: string
    authToken: string
  }): Promise<SessionInfo | null> {
    const existing = this.getSession(input.sessionId)
    if (existing) return existing

    const index = await readSessionIndex()
    const entry = index[input.sessionId]
    if (!entry) return null

    const replayedTranscriptMessages = (await readRecentTranscriptMessages(
      entry.transcriptSessionId || entry.sessionId,
      200,
      entry.cwd,
    )) as StdoutMessage[]

    const backendSession = this.backend.spawnSession({
      cwd: entry.cwd,
      sessionId: entry.sessionId,
      serverBaseUrl: input.serverBaseUrl,
      authToken: input.authToken,
      permissionMode: entry.permissionMode,
      model: entry.model,
      effort: entry.effort,
      resume: true,
      onMessage: message => this.handleMessage(entry.sessionId, message),
      onExit: () => this.handleExit(entry.sessionId),
    })

    const record: SessionRecord = {
      id: entry.sessionId,
      status: 'restoring',
      createdAt: entry.createdAt,
      workDir: entry.cwd,
      process: backendSession.child,
      backendSession,
      listeners: new Set(),
      pendingPermissions: new Map(),
      timer: null,
      lastActiveAt: entry.lastActiveAt,
      recentMessages: [],
      replayedTranscriptMessages,
      permissionMode: entry.permissionMode,
      model: entry.model,
      effort: entry.effort,
      pendingSettingsRequestIds: new Set(),
    }
    this.sessions.set(entry.sessionId, record)
    this.persistRecord(record)

    return this.getSession(entry.sessionId)
  }

  attach(id: string, listener: (message: StdoutMessage) => void): () => void {
    const record = this.mustGet(id)
    record.listeners.add(listener)
    this.clearIdleTimer(record)
    record.backendSession.requestSettings()
    return () => {
      record.listeners.delete(listener)
      if (record.listeners.size === 0) {
        this.scheduleIdleTimeout(record)
      }
    }
  }

  getRecentMessages(id: string): StdoutMessage[] {
    const record = this.mustGet(id)
    return mergeUniqueMessages(
      record.replayedTranscriptMessages,
      record.recentMessages,
    )
  }

  sendUserMessage(id: string, content: string): void {
    const record = this.mustGet(id)
    record.status = 'running'
    record.lastActiveAt = Date.now()
    this.persistRecord(record)
    record.backendSession.sendUserMessage(content)
  }

  updateSessionSettings(
    id: string,
    input: { permissionMode?: string; model?: string; effort?: string },
  ): void {
    const record = this.mustGet(id)
    let changed = false

    if (
      input.permissionMode !== undefined &&
      input.permissionMode !== record.permissionMode
    ) {
      record.permissionMode = input.permissionMode
      changed = true
      if (record.process && !record.process.killed) {
        record.backendSession.setPermissionMode(input.permissionMode)
      }
    }
    if (input.model !== undefined && input.model !== record.model) {
      record.model = input.model
      changed = true
      if (record.process && !record.process.killed) {
        record.backendSession.setModel(input.model)
      }
    }
    if (input.effort !== undefined && input.effort !== record.effort) {
      record.effort = input.effort
      changed = true
      if (record.process && !record.process.killed) {
        record.backendSession.applyFlagSettings({ effortLevel: input.effort })
      }
    }

    if (!changed) {
      return
    }

    record.lastActiveAt = Date.now()
    this.persistRecord(record)
    record.backendSession.requestSettings()
  }
  getSessionSettings(id: string): {
    permissionMode?: string
    model?: string
    effort?: string
  } {
    const record = this.mustGet(id)
    return {
      permissionMode: record.permissionMode,
      model: record.model,
      effort: record.effort,
    }
  }

  interruptSession(id: string): void {
    const record = this.mustGet(id)
    record.backendSession.interrupt()
  }

  getPendingPermissions(id: string): SDKControlPermissionRequest[] {
    const record = this.mustGet(id)
    return Array.from(record.pendingPermissions.values())
  }

  respondToPermissionRequest(
    id: string,
    requestId: string,
    result: RemotePermissionResponse,
  ): void {
    const record = this.mustGet(id)
    record.pendingPermissions.delete(requestId)
    record.backendSession.respondToPermissionRequest(requestId, result)
    if (record.pendingPermissions.size === 0 && record.status === 'detached') {
      record.status = 'running'
    }
  }

  stopSession(id: string): void {
    const record = this.mustGet(id)
    record.status = 'stopping'
    record.backendSession.stop()
  }

  async deleteSession(id: string): Promise<{ deletedTranscript: boolean }> {
    const record = this.sessions.get(id)
    if (record) {
      record.status = 'deleted'
      this.clearIdleTimer(record)
      record.backendSession.stop()
      this.sessions.delete(id)
    }

    const index = await readSessionIndex()
    const entry = index[id]
    const resolved =
      (await resolveSessionFilePath(id, entry?.cwd)) ||
      (await resolveSessionFilePath(id))
    const transcriptCandidates = new Set<string>()
    if (resolved?.filePath) {
      transcriptCandidates.add(resolved.filePath)
    }
    if (entry?.cwd) {
      transcriptCandidates.add(getTranscriptPathGuess(id, entry.cwd))
    }

    let deletedTranscript = false
    for (const filePath of transcriptCandidates) {
      try {
        await unlink(filePath)
        deletedTranscript = true
      } catch {
        // Ignore missing/unreadable transcript files.
      }
    }

    await removeSessionIndexEntry(id)
    return { deletedTranscript }
  }

  async destroyAll(): Promise<void> {
    const finalEntries: Array<[string, SessionIndexEntry]> = []

    for (const record of this.sessions.values()) {
      record.status = 'stopped-by-service'
      record.backendSession.stop()
      this.clearIdleTimer(record)
      await ensureResumableTranscript(record.id, record.workDir)
      finalEntries.push([
        record.id,
        {
          sessionId: record.id,
          transcriptSessionId: record.id,
          cwd: record.workDir,
          permissionMode: record.permissionMode,
          model: record.model,
          effort: record.effort,
          createdAt: record.createdAt,
          lastActiveAt: record.lastActiveAt,
          status: 'stopped-by-service',
        },
      ])
    }

    await drainSessionIndexWrites()

    const index = readSessionIndexSync()
    for (const [id, entry] of finalEntries) {
      index[id] = entry
    }
    writeSessionIndexSync(index)

    this.sessions.clear()
  }

  private handleMessage(id: string, message: StdoutMessage): void {
    const record = this.sessions.get(id)
    if (!record) return

    record.lastActiveAt = Date.now()

    if (isBufferableRecentMessage(message)) {
      appendRecentMessage(record, message)
    }

    if (record.status === 'restoring' && shouldTransitionOutOfRestoring(message)) {
      record.status = 'running'
    }

    maybeApplyInitSettings(record, message)
    maybeTrackPendingPermission(record, message)
    maybeApplyControlResponseSettings(record, message)
    maybeApplyStatusPermissionMode(record, message)
    maybeRefreshSettingsAfterResult(record, message)
    maybeTrackPendingSettingsRequest(record, message)
    maybeClearPendingSettingsRequest(record, message)
    maybeSetIdleLive(record, message)

    this.persistRecord(record)

    for (const listener of record.listeners) {
      listener(message)
    }
  }

  private handleExit(id: string): void {
    const record = this.sessions.get(id)
    if (!record) return
    if (record.status === 'stopping') {
      record.status = 'stopped-by-user'
    } else if (record.status === 'idle-live') {
      record.status = 'idle-unloaded'
    } else if (record.status === 'running' || record.status === 'restoring') {
      record.status = 'stopped-by-error'
    } else if (record.status !== 'idle-unloaded') {
      record.status = 'idle-unloaded'
    }
    this.clearIdleTimer(record)
    void ensureResumableTranscript(id, record.workDir)
    void upsertSessionIndexEntry(id, {
      sessionId: id,
      transcriptSessionId: id,
      cwd: record.workDir,
      permissionMode: record.permissionMode,
      model: record.model,
      effort: record.effort,
      createdAt: record.createdAt,
      lastActiveAt: record.lastActiveAt,
      status: record.status,
    })
  }

  private scheduleIdleTimeout(record: SessionRecord): void {
    if (!this.options.idleTimeoutMs || this.options.idleTimeoutMs <= 0) return
    this.clearIdleTimer(record)
    record.timer = setTimeout(() => {
      if (record.listeners.size === 0 && record.status !== 'stopped') {
        record.status = 'idle-unloaded'
        record.backendSession.stop()
      }
    }, this.options.idleTimeoutMs)
    record.timer.unref?.()
  }

  private clearIdleTimer(record: SessionRecord): void {
    if (record.timer) {
      clearTimeout(record.timer)
      record.timer = null
    }
  }

  private mustGet(id: string): SessionRecord {
    const record = this.sessions.get(id)
    if (!record) {
      throw new Error(`Session not found: ${id}`)
    }
    return record
  }
}
