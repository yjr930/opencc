import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import { randomUUID } from 'crypto'
import { WebSocketServer } from 'ws'
import { jsonStringify } from '../utils/slowOperations.js'
import type { SessionManager } from './sessionManager.js'
import type { ServerLogger } from './serverLog.js'
import type { ServerConfig } from './types.js'

function getBearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization
  if (!header) return null
  const match = /^Bearer\s+(.+)$/i.exec(header)
  return match?.[1] ?? null
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.end(jsonStringify(body))
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', chunk =>
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
    )
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve(raw ? JSON.parse(raw) : {})
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

function serializeSessionInfo(session: {
  id: string
  status: string
  createdAt: number
  workDir: string
  process: { pid?: number | undefined } | null
  permissionMode?: string
  model?: string
  effort?: string
}): {
  id: string
  status: string
  createdAt: number
  workDir: string
  pid: number | null
  permissionMode?: string
  model?: string
  effort?: string
} {
  return {
    id: session.id,
    status: session.status,
    createdAt: session.createdAt,
    workDir: session.workDir,
    pid: session.process?.pid ?? null,
    permissionMode: session.permissionMode,
    model: session.model,
    effort: session.effort,
  }
}

function addressPort(server: ReturnType<typeof createServer>): number {
  const address = server.address()
  return typeof address === 'object' && address ? address.port : 0
}

export async function startServer(
  config: ServerConfig,
  sessionManager: SessionManager,
  logger: ServerLogger,
): Promise<{ port: number; stop(close?: boolean): void }> {
  const socketsBySession = new Map<string, Set<import('ws').WebSocket>>()

  const server = createServer(async (req, res) => {
    try {
      if (getBearerToken(req) !== config.authToken) {
        writeJson(res, 401, { error: 'Unauthorized' })
        return
      }

      const url = new URL(
        req.url ?? '/',
        `http://${req.headers.host ?? '127.0.0.1'}`,
      )

      if (req.method === 'GET' && url.pathname === '/health') {
        writeJson(res, 200, { ok: true })
        return
      }

      if (req.method === 'GET' && url.pathname === '/sessions') {
        writeJson(res, 200, {
          sessions: sessionManager.listSessions().map(serializeSessionInfo),
        })
        return
      }

      if (req.method === 'POST' && url.pathname === '/sessions') {
        const body = (await readJson(req)) as {
          cwd?: string
          permissionMode?: string
          model?: string
          effort?: string
        }
        const cwd = body.cwd || config.workspace || process.cwd()
        const { id, workDir } = await sessionManager.createSession({
          cwd,
          serverBaseUrl: `http://${config.host}:${addressPort(server)}`,
          authToken: config.authToken,
          permissionMode: body.permissionMode,
          model: body.model,
          effort: body.effort,
        })
        writeJson(res, 200, {
          session_id: id,
          ws_url: `ws://${config.host}:${addressPort(server)}/sessions/${id}/stream`,
          work_dir: workDir,
        })
        return
      }

      const sessionMatch = /^\/sessions\/([^/]+)$/.exec(url.pathname)
      if (req.method === 'GET' && sessionMatch) {
        const session =
          sessionManager.getSession(sessionMatch[1]!) ??
          (await sessionManager.ensureSessionLoaded({
            sessionId: sessionMatch[1]!,
            serverBaseUrl: `http://${config.host}:${addressPort(server)}`,
            authToken: config.authToken,
          }))
        if (!session) {
          writeJson(res, 404, { error: 'Session not found' })
          return
        }
        writeJson(res, 200, serializeSessionInfo(session))
        return
      }

      const settingsMatch = /^\/sessions\/([^/]+)\/settings$/.exec(url.pathname)
      if (req.method === 'POST' && settingsMatch) {
        const body = (await readJson(req)) as {
          permissionMode?: string
          model?: string
          effort?: string
        }
        const sessionId = settingsMatch[1]!
        const live =
          sessionManager.getSession(sessionId) ??
          (await sessionManager.ensureSessionLoaded({
            sessionId,
            serverBaseUrl: `http://${config.host}:${addressPort(server)}`,
            authToken: config.authToken,
          }))
        if (!live) {
          writeJson(res, 404, { error: 'Session not found' })
          return
        }
        sessionManager.updateSessionSettings(sessionId, {
          permissionMode: body.permissionMode,
          model: body.model,
          effort: body.effort,
        })
        writeJson(res, 202, {
          accepted: true,
          settings: sessionManager.getSessionSettings(sessionId),
        })
        return
      }

      const promptMatch = /^\/sessions\/([^/]+)\/prompt$/.exec(url.pathname)
      if (req.method === 'POST' && promptMatch) {
        const body = (await readJson(req)) as { content?: string }
        if (!body.content) {
          writeJson(res, 400, { error: 'Missing content' })
          return
        }
        const sessionId = promptMatch[1]!
        const live =
          sessionManager.getSession(sessionId) ??
          (await sessionManager.ensureSessionLoaded({
            sessionId,
            serverBaseUrl: `http://${config.host}:${addressPort(server)}`,
            authToken: config.authToken,
          }))
        if (!live) {
          writeJson(res, 404, { error: 'Session not found' })
          return
        }
        sessionManager.sendUserMessage(sessionId, body.content)
        writeJson(res, 202, { accepted: true })
        return
      }

      const stopMatch = /^\/sessions\/([^/]+)\/stop$/.exec(url.pathname)
      if (req.method === 'POST' && stopMatch) {
        sessionManager.stopSession(stopMatch[1]!)
        writeJson(res, 202, { accepted: true })
        return
      }

      const deleteMatch = /^\/sessions\/([^/]+)$/.exec(url.pathname)
      if (req.method === 'DELETE' && deleteMatch) {
        const result = await sessionManager.deleteSession(deleteMatch[1]!)
        writeJson(res, 200, { deleted: true, deletedTranscript: result.deletedTranscript })
        return
      }

      const interruptMatch = /^\/sessions\/([^/]+)\/interrupt$/.exec(url.pathname)
      if (req.method === 'POST' && interruptMatch) {
        sessionManager.interruptSession(interruptMatch[1]!)
        writeJson(res, 202, { accepted: true })
        return
      }

      const permissionsMatch = /^\/sessions\/([^/]+)\/permissions$/.exec(url.pathname)
      if (req.method === 'GET' && permissionsMatch) {
        writeJson(res, 200, {
          pending: sessionManager.getPendingPermissions(permissionsMatch[1]!),
        })
        return
      }

      const permissionResponseMatch = /^\/sessions\/([^/]+)\/permissions\/([^/]+)$/.exec(
        url.pathname,
      )
      if (req.method === 'POST' && permissionResponseMatch) {
        const body = (await readJson(req)) as {
          behavior?: 'allow' | 'deny'
          updatedInput?: Record<string, unknown>
          message?: string
        }
        if (body.behavior !== 'allow' && body.behavior !== 'deny') {
          writeJson(res, 400, { error: 'Invalid behavior' })
          return
        }
        sessionManager.respondToPermissionRequest(
          permissionResponseMatch[1]!,
          permissionResponseMatch[2]!,
          body.behavior === 'allow'
            ? { behavior: 'allow', updatedInput: body.updatedInput ?? {} }
            : { behavior: 'deny', message: body.message ?? 'Denied' },
        )
        writeJson(res, 202, { accepted: true })
        return
      }

      writeJson(res, 404, { error: 'Not found' })
    } catch (error) {
      logger.error(String(error))
      writeJson(res, 500, {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  })

  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    if (getBearerToken(req) !== config.authToken) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
      socket.destroy()
      return
    }

    const url = new URL(
      req.url ?? '/',
      `http://${req.headers.host ?? '127.0.0.1'}`,
    )
    const match = /^\/sessions\/([^/]+)\/stream$/.exec(url.pathname)
    if (!match) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
      socket.destroy()
      return
    }

    const sessionId = match[1]!
    void sessionManager
      .ensureSessionLoaded({
        sessionId,
        serverBaseUrl: `http://${config.host}:${addressPort(server)}`,
        authToken: config.authToken,
      })
      .then(existingSession => {
        const liveSession = sessionManager.getSession(sessionId) ?? existingSession
        if (!liveSession) {
          socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
          socket.destroy()
          return
        }

        wss.handleUpgrade(req, socket, head, ws => {
          let set = socketsBySession.get(sessionId)
          if (!set) {
            set = new Set()
            socketsBySession.set(sessionId, set)
          }
          set.add(ws)

          const session = sessionManager.getSession(sessionId)
          ws.send(
            jsonStringify({
              type: 'system',
              subtype: 'init',
              agents: [],
              apiKeySource: 'none',
              claude_code_version: MACRO.VERSION,
              cwd: session?.workDir ?? process.cwd(),
              tools: [],
              mcp_servers: [],
              model: session?.model ?? '',
              effort: session?.effort ?? '',
              permissionMode: session?.permissionMode ?? 'default',
              slash_commands: [],
              output_style: 'default',
              skills: [],
              plugins: [],
              status: session?.status ?? 'unknown',
              session_id: sessionId,
              uuid: randomUUID(),
            }),
          )

          for (const message of sessionManager.getRecentMessages(sessionId)) {
            if (ws.readyState === ws.OPEN) {
              ws.send(jsonStringify(message))
            }
          }

          const detach = sessionManager.attach(sessionId, message => {
            if (ws.readyState === ws.OPEN) {
              ws.send(jsonStringify(message))
            }
          })

          ws.on('close', () => {
            detach()
            set?.delete(ws)
            if (set?.size === 0) {
              socketsBySession.delete(sessionId)
            }
          })
        })
      })
      .catch(() => {
        socket.destroy()
      })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.port, config.host, () => {
      server.off('error', reject)
      resolve()
    })
  })

  return {
    port: addressPort(server),
    stop(close?: boolean) {
      for (const set of socketsBySession.values()) {
        for (const ws of set) {
          ws.close(close ? 1001 : 1000)
        }
      }
      wss.close()
      server.close()
    },
  }
}
