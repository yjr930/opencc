import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { generateCodeChallenge, generateCodeVerifier, generateState } from './crypto.js'
import { PRODUCT_NAME } from '../../constants/branding.js'
import { openBrowser } from '../../utils/browser.js'
import { isBareMode, isEnvTruthy } from '../../utils/envUtils.js'
import { getSecureStorage } from '../../utils/secureStorage/index.js'

const OPENAI_CHATGPT_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
const OPENAI_CHATGPT_ISSUER = 'https://auth.openai.com'
const OPENAI_CHATGPT_CODEX_BASE_URL = 'https://chatgpt.com/backend-api/codex'
const OPENAI_CHATGPT_ORIGINATOR = 'opencc'
const OPENAI_CHATGPT_CALLBACK_PATH = '/auth/callback'
const OPENAI_CHATGPT_DEFAULT_PORT = 1455
const OPENAI_CHATGPT_REFRESH_BUFFER_MS = 5 * 60 * 1000
const OPENAI_CHATGPT_LOGIN_TIMEOUT_MS = 5 * 60 * 1000

type OpenAIJwtClaims = {
  email?: string
  organizations?: Array<{ id?: string }>
  chatgpt_account_id?: string
  'https://api.openai.com/auth'?: {
    chatgpt_account_id?: string
    chatgpt_plan_type?: string
  }
  'https://api.openai.com/profile'?: {
    email?: string
  }
}

type OpenAIChatGptOAuthStorage = {
  accessToken: string
  refreshToken: string | null
  expiresAt: number | null
  accountId?: string
  email?: string
  planType?: string
  idToken?: string
}

type OpenAIChatGptTokenResponse = {
  id_token?: string
  access_token: string
  refresh_token?: string
  expires_in?: number
}

type OpenAIChatGptAuthSnapshot = {
  accessToken: string
  accountId?: string
  email?: string
  planType?: string
  expiresAt: number | null
  source: 'OPENAI_AUTH_TOKEN' | 'stored OpenAI OAuth token'
}

type OpenAIChatGptLoginOptions = {
  reportProgress?: boolean
}

let cachedOpenAIChatGptTokens: OpenAIChatGptOAuthStorage | null | undefined
let openAIChatGptRefreshInFlight: Promise<
  OpenAIChatGptOAuthStorage | null
> | null = null

function getOpenAIChatGptClientId(): string {
  return process.env.OPENAI_AUTH_CLIENT_ID || OPENAI_CHATGPT_CLIENT_ID
}

export function getOpenAIChatGptIssuer(): string {
  return (
    process.env.OPENAI_OAUTH_ISSUER || OPENAI_CHATGPT_ISSUER
  ).replace(/\/$/, '')
}

export function getOpenAIChatGptOriginator(): string {
  return process.env.OPENAI_CHATGPT_ORIGINATOR || OPENAI_CHATGPT_ORIGINATOR
}

export function getOpenAIChatGptCodexBaseUrl(): string {
  return (
    process.env.OPENAI_CODEX_BASE_URL || OPENAI_CHATGPT_CODEX_BASE_URL
  )
    .replace(/\/$/, '')
    .replace(/\/responses$/, '')
}

export function getOpenAIChatGptResponsesUrl(): string {
  return `${getOpenAIChatGptCodexBaseUrl()}/responses`
}

function getOpenAIChatGptPort(): number {
  const raw = process.env.OPENAI_OAUTH_PORT
  if (!raw) return OPENAI_CHATGPT_DEFAULT_PORT
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : OPENAI_CHATGPT_DEFAULT_PORT
}

export function isOpenAIChatGptOAuthMode(): boolean {
  return isEnvTruthy(process.env.OPENAI_USE_CHATGPT_OAUTH)
}

function getStoredOpenAIChatGptTokens(): OpenAIChatGptOAuthStorage | null {
  if (isBareMode()) return null
  if (cachedOpenAIChatGptTokens !== undefined) {
    return cachedOpenAIChatGptTokens
  }
  try {
    const storageData = (getSecureStorage().read() || {}) as any
    cachedOpenAIChatGptTokens = storageData.openaiChatGptOauth || null
    return cachedOpenAIChatGptTokens
  } catch {
    cachedOpenAIChatGptTokens = null
    return null
  }
}

function clearOpenAIChatGptTokenCache(): void {
  cachedOpenAIChatGptTokens = undefined
  openAIChatGptRefreshInFlight = null
}

function saveStoredOpenAIChatGptTokens(
  tokens: OpenAIChatGptOAuthStorage,
): void {
  const storage = getSecureStorage()
  const storageData = (storage.read() || {}) as any
  storageData.openaiChatGptOauth = tokens
  const result = storage.update(storageData)
  clearOpenAIChatGptTokenCache()
  if (!result.success) {
    throw new Error('Failed to save OpenAI ChatGPT OAuth tokens')
  }
}

export function clearStoredOpenAIChatGptTokens(): boolean {
  try {
    const storage = getSecureStorage()
    const storageData = (storage.read() || {}) as any
    if (!storageData.openaiChatGptOauth) {
      clearOpenAIChatGptTokenCache()
      return false
    }
    delete storageData.openaiChatGptOauth
    const result = storage.update(storageData)
    clearOpenAIChatGptTokenCache()
    return result.success
  } catch {
    clearOpenAIChatGptTokenCache()
    return false
  }
}

function parseJwtClaims(token: string): OpenAIJwtClaims | undefined {
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) return undefined
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
}

function extractAccountIdFromClaims(
  claims: OpenAIJwtClaims | undefined,
): string | undefined {
  if (!claims) return undefined
  return (
    claims.chatgpt_account_id ||
    claims['https://api.openai.com/auth']?.chatgpt_account_id ||
    claims.organizations?.[0]?.id
  )
}

function extractEmailFromClaims(
  claims: OpenAIJwtClaims | undefined,
): string | undefined {
  if (!claims) return undefined
  return claims.email || claims['https://api.openai.com/profile']?.email
}

function extractPlanTypeFromClaims(
  claims: OpenAIJwtClaims | undefined,
): string | undefined {
  return claims?.['https://api.openai.com/auth']?.chatgpt_plan_type
}

function withDerivedOpenAIChatGptFields(
  tokens: OpenAIChatGptOAuthStorage,
): OpenAIChatGptOAuthStorage {
  const idClaims = tokens.idToken ? parseJwtClaims(tokens.idToken) : undefined
  const accessClaims = parseJwtClaims(tokens.accessToken)
  return {
    ...tokens,
    accountId:
      tokens.accountId ||
      extractAccountIdFromClaims(idClaims) ||
      extractAccountIdFromClaims(accessClaims),
    email:
      tokens.email ||
      extractEmailFromClaims(idClaims) ||
      extractEmailFromClaims(accessClaims),
    planType:
      tokens.planType ||
      extractPlanTypeFromClaims(idClaims) ||
      extractPlanTypeFromClaims(accessClaims),
  }
}

function shouldRefreshOpenAIChatGptToken(expiresAt: number | null): boolean {
  return (
    expiresAt !== null &&
    Date.now() + OPENAI_CHATGPT_REFRESH_BUFFER_MS >= expiresAt
  )
}

function buildOpenAIChatGptAuthorizeUrl(
  redirectUri: string,
  codeChallenge: string,
  state: string,
): string {
  const url = new URL(`${getOpenAIChatGptIssuer()}/oauth/authorize`)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', getOpenAIChatGptClientId())
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', 'openid profile email offline_access')
  url.searchParams.set('code_challenge', codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('id_token_add_organizations', 'true')
  url.searchParams.set('codex_cli_simplified_flow', 'true')
  url.searchParams.set('state', state)
  url.searchParams.set('originator', getOpenAIChatGptOriginator())
  return url.toString()
}

async function exchangeCodeForOpenAIChatGptTokens(input: {
  code: string
  redirectUri: string
  codeVerifier: string
}): Promise<OpenAIChatGptOAuthStorage> {
  const response = await fetch(`${getOpenAIChatGptIssuer()}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: getOpenAIChatGptClientId(),
      code_verifier: input.codeVerifier,
    }).toString(),
  })

  if (!response.ok) {
    const errorText = await response.text().catch(
      () => `HTTP ${response.status}`,
    )
    throw new Error(
      `OpenAI token exchange failed (${response.status}): ${errorText}`,
    )
  }

  const tokens =
    (await response.json()) as OpenAIChatGptTokenResponse

  return withDerivedOpenAIChatGptFields({
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token || null,
    expiresAt: tokens.expires_in
      ? Date.now() + tokens.expires_in * 1000
      : null,
    idToken: tokens.id_token,
  })
}

async function refreshStoredOpenAIChatGptTokens(
  forceRefresh: boolean,
): Promise<OpenAIChatGptOAuthStorage | null> {
  const current = getStoredOpenAIChatGptTokens()
  if (!current?.refreshToken) return current || null
  if (!forceRefresh && !shouldRefreshOpenAIChatGptToken(current.expiresAt)) {
    return current
  }
  if (openAIChatGptRefreshInFlight) {
    return openAIChatGptRefreshInFlight
  }

  openAIChatGptRefreshInFlight = (async () => {
    const response = await fetch(`${getOpenAIChatGptIssuer()}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: current.refreshToken!,
        client_id: getOpenAIChatGptClientId(),
      }).toString(),
    })

    if (!response.ok) {
      if (response.status === 401) {
        clearStoredOpenAIChatGptTokens()
      }
      const errorText = await response.text().catch(
        () => `HTTP ${response.status}`,
      )
      throw new Error(
        `OpenAI token refresh failed (${response.status}): ${errorText}`,
      )
    }

    const refreshed =
      (await response.json()) as OpenAIChatGptTokenResponse

    const next = withDerivedOpenAIChatGptFields({
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token || current.refreshToken,
      expiresAt: refreshed.expires_in
        ? Date.now() + refreshed.expires_in * 1000
        : current.expiresAt,
      accountId: current.accountId,
      email: current.email,
      planType: current.planType,
      idToken: refreshed.id_token || current.idToken,
    })
    saveStoredOpenAIChatGptTokens(next)
    return next
  })()

  try {
    return await openAIChatGptRefreshInFlight
  } finally {
    openAIChatGptRefreshInFlight = null
  }
}

export async function getOpenAIChatGptAuthSnapshot(
  forceRefresh: boolean = false,
): Promise<OpenAIChatGptAuthSnapshot | null> {
  if (!isOpenAIChatGptOAuthMode()) return null

  const envAccessToken = process.env.OPENAI_AUTH_TOKEN
  if (envAccessToken) {
    const claims = parseJwtClaims(envAccessToken)
    return {
      accessToken: envAccessToken,
      accountId:
        process.env.OPENAI_CHATGPT_ACCOUNT_ID ||
        extractAccountIdFromClaims(claims),
      email: extractEmailFromClaims(claims),
      planType: extractPlanTypeFromClaims(claims),
      expiresAt: null,
      source: 'OPENAI_AUTH_TOKEN',
    }
  }

  const stored = forceRefresh
    ? await refreshStoredOpenAIChatGptTokens(true)
    : await refreshStoredOpenAIChatGptTokens(false)
  if (!stored?.accessToken) return null
  return {
    accessToken: stored.accessToken,
    accountId: stored.accountId,
    email: stored.email,
    planType: stored.planType,
    expiresAt: stored.expiresAt,
    source: 'stored OpenAI OAuth token',
  }
}

export function getOpenAIChatGptAuthSnapshotSync():
  | Omit<OpenAIChatGptAuthSnapshot, 'source'> & {
      source: OpenAIChatGptAuthSnapshot['source']
    }
  | null {
  if (!isOpenAIChatGptOAuthMode()) return null

  const envAccessToken = process.env.OPENAI_AUTH_TOKEN
  if (envAccessToken) {
    const claims = parseJwtClaims(envAccessToken)
    return {
      accessToken: envAccessToken,
      accountId:
        process.env.OPENAI_CHATGPT_ACCOUNT_ID ||
        extractAccountIdFromClaims(claims),
      email: extractEmailFromClaims(claims),
      planType: extractPlanTypeFromClaims(claims),
      expiresAt: null,
      source: 'OPENAI_AUTH_TOKEN',
    }
  }

  const stored = getStoredOpenAIChatGptTokens()
  if (!stored?.accessToken) return null
  const normalized = withDerivedOpenAIChatGptFields(stored)
  return {
    accessToken: normalized.accessToken,
    accountId: normalized.accountId,
    email: normalized.email,
    planType: normalized.planType,
    expiresAt: normalized.expiresAt,
    source: 'stored OpenAI OAuth token',
  }
}

export function performOpenAIChatGptLogin(): Promise<OpenAIChatGptAuthSnapshot>
export async function performOpenAIChatGptLogin(
  options?: OpenAIChatGptLoginOptions,
): Promise<OpenAIChatGptAuthSnapshot> {
  if (isBareMode()) {
    throw new Error(
      'OpenAI ChatGPT OAuth is unavailable in --bare mode because secure credential storage is disabled.',
    )
  }

  const codeVerifier = generateCodeVerifier()
  const codeChallenge = generateCodeChallenge(codeVerifier)
  const state = generateState()
  const server = createServer()
  const requestedPort = getOpenAIChatGptPort()

  const port = await new Promise<number>((resolve, reject) => {
    const onError = (err: Error & { code?: string }) => {
      if (err.code === 'EADDRINUSE') {
        void tryCancelOpenAIChatGptLoginServer(requestedPort)
          .then(cancelled => {
            if (!cancelled) {
              reject(
                new Error(
                  `OpenAI OAuth callback port ${requestedPort} is already in use. Close the other process or set OPENAI_OAUTH_PORT to a free port.`,
                ),
              )
              return
            }

            server.listen(requestedPort, '127.0.0.1', () => {
              const address = server.address() as AddressInfo
              resolve(address.port)
            })
          })
          .catch(reject)
        return
      }
      reject(err)
    }

    server.once('error', onError)
    server.listen(requestedPort, '127.0.0.1', () => {
      const address = server.address() as AddressInfo
      resolve(address.port)
    })
  })

  const redirectUri = `http://localhost:${port}${OPENAI_CHATGPT_CALLBACK_PATH}`
  const authorizationUrl = buildOpenAIChatGptAuthorizeUrl(
    redirectUri,
    codeChallenge,
    state,
  )

  const loginResult = new Promise<OpenAIChatGptOAuthStorage>((resolve, reject) => {
    let settled = false
    const settle = (
      fn: (value: OpenAIChatGptOAuthStorage | Error) => void,
      value: OpenAIChatGptOAuthStorage | Error,
    ) => {
      if (settled) return
      settled = true
      fn(value)
    }

    const timeout = setTimeout(() => {
      settle(
        reject,
        new Error('OpenAI OAuth callback timed out. Try again.'),
      )
      server.close()
    }, OPENAI_CHATGPT_LOGIN_TIMEOUT_MS)

    server.on('request', (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(
        req.url || '/',
        `http://${req.headers.host || `localhost:${port}`}`,
      )

      if (url.pathname === '/cancel') {
        clearTimeout(timeout)
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Login cancelled')
        settle(reject, new Error('OpenAI OAuth login cancelled.'))
        server.close()
        return
      }

      if (url.pathname !== OPENAI_CHATGPT_CALLBACK_PATH) {
        res.writeHead(404)
        res.end('Not found')
        return
      }

      const error = url.searchParams.get('error')
      const errorDescription = url.searchParams.get('error_description')
      if (error) {
        const message = errorDescription || error
        clearTimeout(timeout)
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(renderOpenAIChatGptLoginErrorHtml(message))
        settle(reject, new Error(message))
        server.close()
        return
      }

      const code = url.searchParams.get('code')
      const returnedState = url.searchParams.get('state')

      if (!code || returnedState !== state) {
        const message = !code
          ? 'Missing authorization code.'
          : 'Invalid OAuth state. Try again.'
        clearTimeout(timeout)
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(renderOpenAIChatGptLoginErrorHtml(message))
        settle(reject, new Error(message))
        server.close()
        return
      }

      void exchangeCodeForOpenAIChatGptTokens({
        code,
        redirectUri,
        codeVerifier,
      })
        .then(tokens => {
          clearTimeout(timeout)
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(renderOpenAIChatGptLoginSuccessHtml())
          settle(resolve, tokens)
        })
        .catch(err => {
          clearTimeout(timeout)
          const message = err instanceof Error ? err.message : String(err)
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(renderOpenAIChatGptLoginErrorHtml(message))
          settle(reject, new Error(message))
        })
        .finally(() => {
          server.close()
        })
    })
  })

  const opened = await openBrowser(authorizationUrl)
  if (options?.reportProgress !== false) {
    process.stdout.write('Opening browser to sign in to OpenAI ChatGPT...\n')
    if (!opened) {
      process.stdout.write(
        'Browser did not open automatically. Open this URL yourself:\n',
      )
    } else {
      process.stdout.write(
        `If the browser did not open, visit: ${authorizationUrl}\n`,
      )
    }
  }

  const tokens = await loginResult
  saveStoredOpenAIChatGptTokens(tokens)

  const snapshot = await getOpenAIChatGptAuthSnapshot()
  if (!snapshot) {
    throw new Error('OpenAI OAuth login completed but no access token was stored.')
  }
  return snapshot
}

async function tryCancelOpenAIChatGptLoginServer(
  port: number,
): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/cancel`)
    return response.ok
  } catch {
    return false
  }
}

function renderOpenAIChatGptLoginSuccessHtml(): string {
  return `<!doctype html>
<html>
  <head>
    <title>${PRODUCT_NAME} - OpenAI Login Successful</title>
    <style>
      body {
        font-family: system-ui, -apple-system, sans-serif;
        display: flex;
        justify-content: center;
        align-items: center;
        height: 100vh;
        margin: 0;
        background: #111827;
        color: #f9fafb;
      }
      .box {
        max-width: 32rem;
        padding: 2rem;
        text-align: center;
      }
      h1 {
        color: #34d399;
      }
      p {
        color: #d1d5db;
      }
    </style>
  </head>
  <body>
    <div class="box">
      <h1>Login successful</h1>
      <p>You can close this window and return to ${PRODUCT_NAME}.</p>
    </div>
    <script>setTimeout(() => window.close(), 1500)</script>
  </body>
</html>`
}

function renderOpenAIChatGptLoginErrorHtml(message: string): string {
  const escaped = message
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

  return `<!doctype html>
<html>
  <head>
    <title>${PRODUCT_NAME} - OpenAI Login Failed</title>
    <style>
      body {
        font-family: system-ui, -apple-system, sans-serif;
        display: flex;
        justify-content: center;
        align-items: center;
        height: 100vh;
        margin: 0;
        background: #111827;
        color: #f9fafb;
      }
      .box {
        max-width: 36rem;
        padding: 2rem;
        text-align: center;
      }
      h1 {
        color: #f87171;
      }
      p {
        color: #d1d5db;
      }
      code {
        display: block;
        margin-top: 1rem;
        padding: 1rem;
        border-radius: 0.5rem;
        background: #1f2937;
        color: #fca5a5;
        white-space: pre-wrap;
        word-break: break-word;
      }
    </style>
  </head>
  <body>
    <div class="box">
      <h1>Login failed</h1>
      <p>OpenAI ChatGPT authorization did not complete successfully.</p>
      <code>${escaped}</code>
    </div>
  </body>
</html>`
}
