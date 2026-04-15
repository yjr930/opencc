export type ParsedConnectUrl = {
  serverUrl: string
  authToken?: string
}

export function parseConnectUrl(ccUrl: string): ParsedConnectUrl {
  if (ccUrl.startsWith('cc+unix://')) {
    throw new Error('cc+unix URLs are not supported in this build')
  }
  if (!ccUrl.startsWith('cc://')) {
    throw new Error(`Invalid connect URL: ${ccUrl}`)
  }

  const normalized = new URL(`http://${ccUrl.slice('cc://'.length)}`)
  return {
    serverUrl: `${normalized.protocol}//${normalized.host}`,
    authToken: normalized.searchParams.get('token') ?? undefined,
  }
}
