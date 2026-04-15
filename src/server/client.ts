import { jsonStringify } from '../utils/slowOperations.js'
import { probeRunningServer } from './lockfile.js'
import type { SessionIndexEntry } from './types.js'
import { cleanupSessionIndex } from './indexStore.js'

export async function getRunningServerOrThrow(): Promise<{ baseUrl: string; authToken?: string }> {
  const running = await probeRunningServer()
  if (!running) {
    throw new Error('No running opencc service found. Start one with `opencc serve`.')
  }
  return {
    baseUrl: running.httpUrl,
    authToken: (running as { authToken?: string }).authToken,
  }
}

export async function listIndexedSessions(): Promise<SessionIndexEntry[]> {
  const running = await probeRunningServer()
  const liveSessionIds = new Set<string>()
  let hasLiveService = false

  if (running?.httpUrl && running.port > 0) {
    try {
      const result = await fetchJson<{ sessions: Array<{ id: string; status: string }> }>(
        `${running.httpUrl}/sessions`,
        { authToken: running.authToken },
      )
      hasLiveService = true
      for (const session of result.sessions) {
        liveSessionIds.add(session.id)
      }
    } catch {
      hasLiveService = false
    }
  }

  const resumableStatuses = new Set([
    'starting',
    'running',
    'detached',
    'idle-live',
    'idle-unloaded',
    'restoring',
    'stopping',
    'stopped-by-service',
    'stopped-by-user',
    'stopped-by-error',
    'restore-failed',
    'completed',
    'unknown',
  ])

  const index = await cleanupSessionIndex(entry => {
    if (entry.status === 'deleted' || entry.status === 'stopped') return false
    if (hasLiveService) {
      return liveSessionIds.has(entry.sessionId) || resumableStatuses.has(entry.status ?? 'unknown')
    }
    return true
  })

  return Object.values(index)
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    .filter(entry => entry.status !== 'deleted' && entry.status !== 'stopped')
}

export function buildCcUrl(baseUrl: string, authToken?: string): string {
  const url = new URL(baseUrl)
  const token = authToken ? `?token=${encodeURIComponent(authToken)}` : ''
  return `cc://${url.host}${token}`
}

export async function deleteSession(sessionId: string): Promise<{ deleted: boolean; deletedTranscript: boolean }> {
  const { baseUrl, authToken } = await getRunningServerOrThrow()
  return fetchJson<{ deleted: boolean; deletedTranscript: boolean }>(
    `${baseUrl}/sessions/${sessionId}`,
    { method: 'DELETE', authToken },
  )
}

export async function fetchJson<T>(
  url: string,
  options?: { method?: string; authToken?: string; body?: unknown },
): Promise<T> {
  const headers: Record<string, string> = {}
  if (options?.authToken) {
    headers.authorization = `Bearer ${options.authToken}`
  }
  if (options?.body !== undefined) {
    headers['content-type'] = 'application/json'
  }
  const response = await fetch(url, {
    method: options?.method ?? 'GET',
    headers,
    body: options?.body === undefined ? undefined : jsonStringify(options.body),
  })
  if (!response.ok) {
    throw new Error(`Request failed: ${response.status} ${response.statusText}`)
  }
  return (await response.json()) as T
}
