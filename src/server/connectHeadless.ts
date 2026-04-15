import { DirectConnectSessionManager, type DirectConnectConfig } from './directConnectManager.js'
import { jsonStringify } from '../utils/slowOperations.js'
import type { RemotePermissionResponse } from '../remote/RemoteSessionManager.js'

export async function runConnectHeadless(
  config: DirectConnectConfig,
  prompt: string,
  outputFormat: string,
  interactive: boolean,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const manager = new DirectConnectSessionManager(config, {
      onMessage(message) {
        if (outputFormat === 'stream-json') {
          process.stdout.write(jsonStringify(message) + '\n')
        } else if (message.type === 'assistant') {
          const text = Array.isArray(message.message.content)
            ? message.message.content
                .filter(block => block.type === 'text')
                .map(block => ('text' in block ? block.text : ''))
                .join('')
            : ''
          if (text) process.stdout.write(text)
        }
        if (message.type === 'result') {
          manager.disconnect()
          resolve()
        }
      },
      onPermissionRequest(request, requestId) {
        const deny: RemotePermissionResponse = {
          behavior: 'deny',
          message: interactive
            ? 'Interactive direct-connect headless permission flow is not implemented'
            : 'Permission denied in non-interactive direct-connect mode',
        }
        manager.respondToPermissionRequest(requestId, deny)
      },
      onConnected() {
        if (prompt) {
          manager.sendMessage(prompt)
        } else if (!interactive) {
          resolve()
        }
      },
      onDisconnected() {
        resolve()
      },
      onError(error) {
        reject(error)
      },
    })

    manager.connect()
  })
}
