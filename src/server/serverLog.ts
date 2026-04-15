export type ServerLogger = {
  info(message: string): void
  error(message: string): void
  debug(message: string): void
}

export function createServerLogger(verbose = false): ServerLogger {
  return {
    info(message: string) {
      process.stderr.write(`${message}\n`)
    },
    error(message: string) {
      process.stderr.write(`${message}\n`)
    },
    debug(message: string) {
      if (verbose) {
        process.stderr.write(`[server:debug] ${message}\n`)
      }
    },
  }
}
