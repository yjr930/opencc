import { type ChildProcess, spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { createInterface } from 'readline'
import { isInBundledMode } from '../../utils/bundledMode.js'
import { jsonParse, jsonStringify } from '../../utils/slowOperations.js'
import type { RemotePermissionResponse } from '../../remote/RemoteSessionManager.js'
import type { SDKControlPermissionRequest, SDKMessage, StdoutMessage } from '../../entrypoints/sdk/controlTypes.js'

export type BackendMessageHandler = (message: StdoutMessage) => void
export type BackendExitHandler = (code: number | null, signal: NodeJS.Signals | null) => void

export type DangerousSession = {
  child: ChildProcess
  sendUserMessage(content: string): void
  respondToPermissionRequest(requestId: string, result: RemotePermissionResponse): void
  requestSettings(): void
  setModel(model: string): void
  setPermissionMode(mode: string): void
  applyFlagSettings(settings: Record<string, unknown>): void
  interrupt(): void
  stop(): void
}

export class DangerousBackend {
  spawnSession(opts: {
    cwd: string
    sessionId: string
    serverBaseUrl: string
    authToken: string
    permissionMode?: string
    model?: string
    effort?: string
    resume?: boolean
    onMessage: BackendMessageHandler
    onExit: BackendExitHandler
  }): DangerousSession {
    const scriptArgs = isInBundledMode() || !process.argv[1] ? [] : [process.argv[1]!]
    const args = [
      ...scriptArgs,
      '--print',
      '--verbose',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--replay-user-messages',
      ...(opts.permissionMode ? ['--permission-mode', opts.permissionMode] : []),
      ...(opts.model ? ['--model', opts.model] : []),
      ...(opts.effort ? ['--effort', opts.effort] : []),
      ...(opts.resume
        ? ['--resume', opts.sessionId]
        : ['--session-id', opts.sessionId]),
    ]

    const child = spawn(process.execPath, args, {
      cwd: opts.cwd,
      stdio: ['pipe', 'pipe', 'inherit'],
      windowsHide: true,
      env: {
        ...process.env,
        CLAUDE_CODE_ENTRYPOINT: 'sdk-cli',
      },
    })

    if (child.stdout) {
      const rl = createInterface({ input: child.stdout })
      rl.on('line', line => {
        const trimmed = line.trim()
        if (!trimmed) return
        try {
          const parsed = jsonParse(trimmed) as StdoutMessage
          opts.onMessage(parsed)
        } catch {
          // Ignore malformed lines
        }
      })
    }

    child.on('exit', (code, signal) => {
      opts.onExit(code, signal)
    })

    return {
      child,
      sendUserMessage(content: string) {
        child.stdin?.write(
          jsonStringify({
            type: 'user',
            session_id: opts.sessionId,
            message: { role: 'user', content },
            parent_tool_use_id: null,
            uuid: randomUUID(),
            timestamp: new Date().toISOString(),
          }) + '\n',
        )
      },
      respondToPermissionRequest(requestId: string, result: RemotePermissionResponse) {
        child.stdin?.write(
          jsonStringify({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: requestId,
              response: {
                behavior: result.behavior,
                ...(result.behavior === 'allow'
                  ? { updatedInput: result.updatedInput }
                  : { message: result.message }),
              },
            },
          }) + '\n',
        )
      },
      requestSettings() {
        child.stdin?.write(
          jsonStringify({
            type: 'control_request',
            request_id: randomUUID(),
            request: { subtype: 'get_settings' },
          }) + '\n',
        )
      },
      setModel(model: string) {
        child.stdin?.write(
          jsonStringify({
            type: 'control_request',
            request_id: randomUUID(),
            request: { subtype: 'set_model', model },
          }) + '\n',
        )
      },
      setPermissionMode(mode: string) {
        child.stdin?.write(
          jsonStringify({
            type: 'control_request',
            request_id: randomUUID(),
            request: { subtype: 'set_permission_mode', mode },
          }) + '\n',
        )
      },
      applyFlagSettings(settings: Record<string, unknown>) {
        child.stdin?.write(
          jsonStringify({
            type: 'control_request',
            request_id: randomUUID(),
            request: { subtype: 'apply_flag_settings', settings },
          }) + '\n',
        )
      },
      interrupt() {
        child.stdin?.write(
          jsonStringify({
            type: 'control_request',
            request_id: randomUUID(),
            request: { subtype: 'interrupt' },
          }) + '\n',
        )
      },
      stop() {
        child.kill('SIGTERM')
      },
    }
  }
}
