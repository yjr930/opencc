import { mkdir, readFile, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'

export type RunningServerInfo = {
  pid: number
  port: number
  host: string
  httpUrl: string
  startedAt: number
  authToken?: string
}

function getLockfilePath(): string {
  return join(getClaudeConfigHomeDir(), 'direct-connect-server.json')
}

export async function writeServerLock(info: RunningServerInfo): Promise<void> {
  const path = getLockfilePath()
  await mkdir(join(getClaudeConfigHomeDir()), { recursive: true })
  await writeFile(path, JSON.stringify(info, null, 2), 'utf8')
}

export async function removeServerLock(): Promise<void> {
  await rm(getLockfilePath(), { force: true })
}

export async function probeRunningServer(): Promise<RunningServerInfo | null> {
  try {
    const raw = await readFile(getLockfilePath(), 'utf8')
    const parsed = JSON.parse(raw) as RunningServerInfo
    if (!parsed?.pid || !parsed?.httpUrl) {
      return null
    }
    try {
      process.kill(parsed.pid, 0)
      return parsed
    } catch {
      await removeServerLock()
      return null
    }
  } catch {
    return null
  }
}
