import { mkdir, readFile, writeFile } from 'fs/promises'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { getClaudeConfigHomeDir } from '../utils/envUtils.js'
import type { SessionIndex, SessionIndexEntry } from './types.js'

function getIndexPath(): string {
  return join(getClaudeConfigHomeDir(), 'server-sessions.json')
}

let writeQueue: Promise<void> = Promise.resolve()

function parseIndex(raw: string): SessionIndex {
  return JSON.parse(raw) as SessionIndex
}

async function readIndexFile(): Promise<SessionIndex> {
  try {
    const raw = await readFile(getIndexPath(), 'utf8')
    return parseIndex(raw)
  } catch {
    return {}
  }
}

function readIndexFileSync(): SessionIndex {
  try {
    const raw = readFileSync(getIndexPath(), 'utf8')
    return parseIndex(raw)
  } catch {
    return {}
  }
}

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(operation)
  writeQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

export async function readSessionIndex(): Promise<SessionIndex> {
  await writeQueue
  return readIndexFile()
}

export async function cleanupSessionIndex(
  isLive: (entry: SessionIndexEntry) => boolean | Promise<boolean>,
): Promise<SessionIndex> {
  return enqueue(async () => {
    const index = await readIndexFile()
    const next: SessionIndex = {}
    for (const [key, entry] of Object.entries(index)) {
      if (await isLive(entry)) {
        next[key] = entry
      }
    }
    if (JSON.stringify(index) !== JSON.stringify(next)) {
      await writeSessionIndex(next)
    }
    return next
  })
}

export async function writeSessionIndex(index: SessionIndex): Promise<void> {
  const dir = getClaudeConfigHomeDir()
  await mkdir(dir, { recursive: true })
  await writeFile(getIndexPath(), JSON.stringify(index, null, 2), 'utf8')
}

export function writeSessionIndexSync(index: SessionIndex): void {
  const dir = getClaudeConfigHomeDir()
  mkdirSync(dir, { recursive: true })
  writeFileSync(getIndexPath(), JSON.stringify(index, null, 2), 'utf8')
}

export async function drainSessionIndexWrites(): Promise<void> {
  await writeQueue
}

export function readSessionIndexSync(): SessionIndex {
  return readIndexFileSync()
}

export async function upsertSessionIndexEntry(
  key: string,
  entry: SessionIndexEntry,
): Promise<void> {
  await enqueue(async () => {
    const index = await readIndexFile()
    index[key] = entry
    await writeSessionIndex(index)
  })
}

export async function removeSessionIndexEntry(key: string): Promise<void> {
  await enqueue(async () => {
    const index = await readIndexFile()
    delete index[key]
    await writeSessionIndex(index)
  })
}
