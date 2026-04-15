import { readFile } from 'fs/promises'
import { resolveSessionFilePath } from '../utils/sessionStoragePortable.js'

export async function readRecentTranscriptMessages(
  sessionId: string,
  limit = 200,
  dir?: string,
): Promise<unknown[]> {
  try {
    const resolved = await resolveSessionFilePath(sessionId, dir)
    if (!resolved) {
      return []
    }
    const raw = await readFile(resolved.filePath, 'utf8')
    const canonicalSessionId = resolved.filePath
      .split('/')
      .pop()
      ?.replace(/\.jsonl$/, '') || sessionId
    const lines = raw
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
    const parsed = lines
      .map(line => {
        try {
          return JSON.parse(line)
        } catch {
          return null
        }
      })
      .filter(Boolean) as Record<string, unknown>[]

    return parsed
      .filter(entry => {
        const type = entry.type
        return type === 'user' || type === 'assistant' || type === 'system'
      })
      .slice(-limit)
      .map(entry => convertTranscriptEntryToSdkMessage(entry, canonicalSessionId))
      .filter(Boolean) as unknown[]
  } catch {
    return []
  }
}

function convertTranscriptEntryToSdkMessage(
  entry: Record<string, unknown>,
  sessionId: string,
): unknown | null {
  const type = entry.type
  if (type === 'assistant') {
    const message = entry.message as Record<string, unknown> | undefined
    return {
      type: 'assistant',
      message: message ?? { role: 'assistant', content: [] },
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: entry.uuid,
      timestamp: entry.timestamp,
    }
  }
  if (type === 'user') {
    return {
      type: 'user',
      message: (entry.message as Record<string, unknown> | undefined) ?? {
        role: 'user',
        content: entry.content ?? '',
      },
      parent_tool_use_id: null,
      session_id: sessionId,
      uuid: entry.uuid,
      timestamp: entry.timestamp,
      isReplay: true,
    }
  }
  if (type === 'system') {
    return {
      ...entry,
      session_id: sessionId,
    }
  }
  return null
}
