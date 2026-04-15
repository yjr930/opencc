import type { ServerConfig } from './types.js'

export function buildConnectUrl(
  config: Pick<ServerConfig, 'host' | 'unix'>,
  authToken: string,
  port: number,
): string {
  if (config.unix) {
    return `cc+unix://${encodeURIComponent(config.unix)}?token=${encodeURIComponent(authToken)}`
  }
  return `cc://${config.host}:${port}?token=${encodeURIComponent(authToken)}`
}

export function printBanner(
  config: Pick<ServerConfig, 'host' | 'unix'>,
  authToken: string,
  port: number,
): void {
  const httpUrl = config.unix
    ? `unix:${config.unix}`
    : `http://${config.host}:${port}`
  const connectUrl = buildConnectUrl(config, authToken, port)

  process.stderr.write(`opencc server listening on ${httpUrl}\n`)
  process.stderr.write(`Connect URL: ${connectUrl}\n`)
}
