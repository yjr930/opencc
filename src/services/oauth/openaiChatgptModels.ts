import { z } from 'zod'
import { getGlobalConfig, saveGlobalConfig } from '../../utils/config.js'
import { logForDebugging } from '../../utils/debug.js'
import { logError } from '../../utils/log.js'
import { getClaudeCodeUserAgent } from '../../utils/userAgent.js'
import {
  getOpenAIChatGptAuthSnapshot,
  getOpenAIChatGptCodexBaseUrl,
  getOpenAIChatGptOriginator,
  isOpenAIChatGptOAuthMode,
} from './openaiChatgpt.js'

const OPENAI_CHATGPT_MODEL_CACHE_TTL_MS = 5 * 60 * 1000

type OpenAIChatGptModelCatalogEntry = {
  value: string
  label: string
  description: string
  priority: number
  pickerVisible: boolean
}

const openAIChatGptModelsResponseSchema = z.object({
  models: z.array(
    z.object({
      slug: z.string(),
      display_name: z.string(),
      description: z.string().nullish(),
      visibility: z.enum(['list', 'hide', 'none']).nullish(),
      priority: z.number().nullish(),
    }),
  ),
})

const BUILT_IN_OPENAI_CHATGPT_MODEL_CATALOG: OpenAIChatGptModelCatalogEntry[] = [
  {
    value: 'gpt-5.3-codex',
    label: 'gpt-5.3-codex',
    description: 'Recommended default',
    priority: 0,
    pickerVisible: true,
  },
  {
    value: 'gpt-5.4',
    label: 'gpt-5.4',
    description: 'Use this ChatGPT/Codex model',
    priority: 0,
    pickerVisible: true,
  },
  {
    value: 'gpt-5.2-codex',
    label: 'gpt-5.2-codex',
    description: 'Use this ChatGPT/Codex model',
    priority: 3,
    pickerVisible: true,
  },
  {
    value: 'gpt-5.1-codex-max',
    label: 'gpt-5.1-codex-max',
    description: 'Use this ChatGPT/Codex model',
    priority: 4,
    pickerVisible: true,
  },
  {
    value: 'gpt-5.2',
    label: 'gpt-5.2',
    description: 'Use this ChatGPT/Codex model',
    priority: 6,
    pickerVisible: true,
  },
  {
    value: 'gpt-5.1-codex-mini',
    label: 'gpt-5.1-codex-mini',
    description: 'Use this ChatGPT/Codex model',
    priority: 12,
    pickerVisible: true,
  },
]

function sortCatalog(
  models: OpenAIChatGptModelCatalogEntry[],
): OpenAIChatGptModelCatalogEntry[] {
  return [...models].sort((a, b) => a.priority - b.priority)
}

function toCatalogEntry(model: {
  slug: string
  display_name: string
  description?: string | null
  visibility?: 'list' | 'hide' | 'none' | null
  priority?: number | null
}): OpenAIChatGptModelCatalogEntry {
  return {
    value: model.slug,
    label: model.display_name,
    description: model.description || `Use ${model.display_name}`,
    priority: model.priority ?? Number.MAX_SAFE_INTEGER,
    pickerVisible: model.visibility === 'list',
  }
}

function getCachedCatalog(): OpenAIChatGptModelCatalogEntry[] {
  const cached = getGlobalConfig().openAIChatGptModelCatalogCache
  return cached && cached.length > 0
    ? sortCatalog(cached)
    : BUILT_IN_OPENAI_CHATGPT_MODEL_CATALOG
}

function getDefaultModelFromCatalog(
  models: OpenAIChatGptModelCatalogEntry[],
): string {
  return models.find(model => model.pickerVisible)?.value || models[0]?.value || 'gpt-5.4'
}

function isModelCatalogCacheFresh(): boolean {
  const config = getGlobalConfig()
  const fetchedAt = config.openAIChatGptModelCatalogFetchedAt
  return !!(
    config.openAIChatGptModelCatalogVersion === MACRO.VERSION &&
    fetchedAt &&
    Date.now() - fetchedAt < OPENAI_CHATGPT_MODEL_CACHE_TTL_MS &&
    config.openAIChatGptModelCatalogCache?.length
  )
}

export function getOpenAIChatGptModelCatalog(): {
  models: OpenAIChatGptModelCatalogEntry[]
  defaultModel: string
} {
  const models = getCachedCatalog()
  return {
    models,
    defaultModel: getDefaultModelFromCatalog(models),
  }
}

async function fetchOpenAIChatGptModelCatalog(input: {
  accessToken: string
  accountId?: string
  etag?: string | null
}): Promise<{ status: number; etag: string | null; models: OpenAIChatGptModelCatalogEntry[] }> {
  const url = new URL(`${getOpenAIChatGptCodexBaseUrl()}/models`)
  url.searchParams.set('client_version', MACRO.VERSION)

  const headers = new Headers({
    Authorization: `Bearer ${input.accessToken}`,
    originator: getOpenAIChatGptOriginator(),
    'User-Agent': getClaudeCodeUserAgent(),
  })
  if (input.accountId) {
    headers.set('ChatGPT-Account-ID', input.accountId)
  }
  if (input.etag) {
    headers.set('If-None-Match', input.etag)
  }

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers,
  })

  const etag = response.headers.get('etag')
  if (response.status === 304) {
    return { status: 304, etag, models: [] }
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => `HTTP ${response.status}`)
    throw new Error(
      `OpenAI ChatGPT model catalog fetch failed (${response.status}): ${errorText}`,
    )
  }

  const parsed = openAIChatGptModelsResponseSchema.safeParse(await response.json())
  if (!parsed.success) {
    throw new Error(`OpenAI ChatGPT model catalog response invalid: ${parsed.error.message}`)
  }

  return {
    status: response.status,
    etag,
    models: sortCatalog(parsed.data.models.map(toCatalogEntry)),
  }
}

export async function refreshOpenAIChatGptModelCatalog(options?: {
  force?: boolean
}): Promise<void> {
  if (!isOpenAIChatGptOAuthMode()) {
    return
  }

  if (!options?.force && isModelCatalogCacheFresh()) {
    return
  }

  let auth = await getOpenAIChatGptAuthSnapshot()
  if (!auth?.accessToken) {
    logForDebugging('[OpenAI ChatGPT Models] Skipped: no auth token')
    return
  }

  const config = getGlobalConfig()
  const useCachedEtag = config.openAIChatGptModelCatalogVersion === MACRO.VERSION
  const cachedEtag = useCachedEtag ? config.openAIChatGptModelCatalogEtag : null

  const runFetch = async (currentAuth: NonNullable<typeof auth>) =>
    fetchOpenAIChatGptModelCatalog({
      accessToken: currentAuth.accessToken,
      accountId: currentAuth.accountId,
      etag: cachedEtag,
    })

  let result: Awaited<ReturnType<typeof runFetch>>
  try {
    result = await runFetch(auth)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (
      message.includes('(401)') &&
      auth.source === 'stored OpenAI OAuth token'
    ) {
      const refreshedAuth = await getOpenAIChatGptAuthSnapshot(true)
      if (!refreshedAuth?.accessToken) {
        throw error
      }
      auth = refreshedAuth
      result = await runFetch(refreshedAuth)
    } else {
      throw error
    }
  }

  if (result.status === 304) {
    saveGlobalConfig(current => ({
      ...current,
      openAIChatGptModelCatalogFetchedAt: Date.now(),
      openAIChatGptModelCatalogVersion: MACRO.VERSION,
      openAIChatGptModelCatalogEtag: result.etag,
    }))
    return
  }

  saveGlobalConfig(current => ({
    ...current,
    openAIChatGptModelCatalogCache: result.models,
    openAIChatGptModelCatalogFetchedAt: Date.now(),
    openAIChatGptModelCatalogVersion: MACRO.VERSION,
    openAIChatGptModelCatalogEtag: result.etag,
  }))
}

export function refreshOpenAIChatGptModelCatalogInBackground(): void {
  void refreshOpenAIChatGptModelCatalog().catch(error => {
    logError(error)
  })
}
