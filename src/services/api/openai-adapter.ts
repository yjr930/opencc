/**
 * OpenAI-Compatible API Adapter
 *
 * This module provides a fetch-level adapter that translates Anthropic SDK requests
 * into OpenAI-compatible API format, and converts the responses back. This allows
 * the entire codebase to continue using the Anthropic SDK types while actually
 * hitting an OpenAI-compatible endpoint (e.g., vLLM, Ollama, LiteLLM, OpenRouter, etc.)
 *
 * Environment variables:
 * - CLAUDE_CODE_USE_OPENAI=1           — Enable OpenAI-compatible mode
 * - OPENAI_API_KEY                      — API key for the OpenAI-compatible service
 * - OPENAI_AUTH_TOKEN                   — OAuth/bearer token for the OpenAI-compatible service
 * - OPENAI_BASE_URL                     — Base URL (e.g., http://localhost:8000/v1)
 * - OPENAI_MODEL                        — Model name to use (e.g., gpt-4o, deepseek-chat)
 */

import {
  getOpenAIChatGptAuthSnapshot,
  getOpenAIChatGptOriginator,
  getOpenAIChatGptResponsesUrl,
  isOpenAIChatGptOAuthMode,
} from '../oauth/openaiChatgpt.js'
import {
  getCurrentOpenAICompatibleBackendConfig,
  getCurrentOpenAIEndpointCapabilities,
  mapEffortToResponsesReasoning,
  pruneOpenAIRequestByCapabilities,
  type OpenAICompatibleBackendConfig,
} from '../../utils/inferencePreferences.js'

// ============================================================================
// Types — minimal subset of the OpenAI Chat Completion API
// ============================================================================

interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | OpenAIContentPart[] | null
  name?: string
  tool_calls?: OpenAIToolCall[]
  tool_call_id?: string
}

interface OpenAIContentPart {
  type: 'text' | 'image_url'
  text?: string
  image_url?: { url: string; detail?: string }
}

interface OpenAIToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

interface OpenAITool {
  type: 'function'
  function: {
    name: string
    description?: string
    parameters?: Record<string, unknown>
  }
}

interface OpenAIResponsesInputTextPart {
  type: 'input_text'
  text: string
}

interface OpenAIResponsesInputImagePart {
  type: 'input_image'
  image_url: string
}

interface OpenAIResponsesUserMessage {
  role: 'user'
  content: Array<OpenAIResponsesInputTextPart | OpenAIResponsesInputImagePart>
}

interface OpenAIResponsesAssistantMessage {
  role: 'assistant'
  content: Array<{ type: 'output_text'; text: string }>
}

interface OpenAIResponsesFunctionCall {
  type: 'function_call'
  call_id: string
  name: string
  arguments: string
}

interface OpenAIResponsesFunctionCallOutput {
  type: 'function_call_output'
  call_id: string
  output: string
}

interface OpenAIResponsesTool {
  type: 'function'
  name: string
  description?: string
  parameters?: Record<string, unknown>
}

interface OpenAIStreamChunk {
  id: string
  object: string
  created: number
  model: string
  choices: Array<{
    index: number
    delta: {
      role?: string
      content?: string | null
      tool_calls?: Array<{
        index: number
        id?: string
        type?: string
        function?: { name?: string; arguments?: string }
      }>
    }
    finish_reason: string | null
  }>
  usage?: {
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
  }
}

// ============================================================================
// Anthropic → OpenAI request conversion
// ============================================================================

function convertAnthropicToolToOpenAI(tool: any): OpenAITool {
  // Anthropic tool format: { name, description, input_schema }
  // OpenAI tool format: { type: 'function', function: { name, description, parameters } }

  // Handle the beta tool union — strip `type`, `cache_control`, etc.
  const name = tool.name
  const description = tool.description || ''
  const parameters = tool.input_schema || {}

  return {
    type: 'function',
    function: { name, description, parameters },
  }
}

function convertAnthropicToolToOpenAIResponses(tool: any): OpenAIResponsesTool {
  return {
    type: 'function',
    name: tool.name,
    description: tool.description || '',
    parameters: tool.input_schema || {},
  }
}

function getAnthropicSystemText(system?: any): string {
  if (!system) return ''
  if (typeof system === 'string') return system
  if (!Array.isArray(system)) return ''
  return system
    .filter((block: any) => block.type === 'text')
    .map((block: any) => block.text)
    .join('\n\n')
}

function convertAnthropicContentToOpenAI(
  content: any,
): string | OpenAIContentPart[] {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''

  const parts: OpenAIContentPart[] = []
  for (const block of content) {
    if (block.type === 'text') {
      parts.push({ type: 'text', text: block.text })
    } else if (block.type === 'image') {
      // Anthropic: { type: 'image', source: { type: 'base64', media_type, data } }
      const mediaType = block.source?.media_type || 'image/png'
      const data = block.source?.data || ''
      parts.push({
        type: 'image_url',
        image_url: { url: `data:${mediaType};base64,${data}` },
      })
    } else if (block.type === 'tool_use') {
      // tool_use blocks are handled separately
    } else if (block.type === 'tool_result') {
      // tool_result blocks are handled in message conversion
    }
  }

  if (parts.length === 0) return ''
  if (parts.length === 1 && parts[0]!.type === 'text') return parts[0]!.text!
  return parts
}

function convertAnthropicContentToOpenAIResponses(
  content: any,
): Array<OpenAIResponsesInputTextPart | OpenAIResponsesInputImagePart> {
  if (typeof content === 'string') {
    return [{ type: 'input_text', text: content }]
  }
  if (!Array.isArray(content)) return []

  const parts: Array<OpenAIResponsesInputTextPart | OpenAIResponsesInputImagePart> = []
  for (const block of content) {
    if (block.type === 'text') {
      parts.push({ type: 'input_text', text: block.text })
    } else if (block.type === 'image') {
      const mediaType = block.source?.media_type || 'image/png'
      const data = block.source?.data || ''
      parts.push({
        type: 'input_image',
        image_url: `data:${mediaType};base64,${data}`,
      })
    }
  }

  return parts
}

function convertAnthropicMessagesToOpenAI(
  messages: any[],
  system?: any,
): OpenAIMessage[] {
  const openAIMessages: OpenAIMessage[] = []

  // System prompt
  if (system) {
    let systemText = ''
    if (typeof system === 'string') {
      systemText = system
    } else if (Array.isArray(system)) {
      systemText = system
        .filter((b: any) => b.type === 'text')
        .map((b: any) => b.text)
        .join('\n\n')
    }
    if (systemText) {
      openAIMessages.push({ role: 'system', content: systemText })
    }
  }

  for (const msg of messages) {
    if (msg.role === 'user') {
      // User messages may contain text + images + tool_results
      const toolResults = Array.isArray(msg.content)
        ? msg.content.filter((b: any) => b.type === 'tool_result')
        : []

      if (toolResults.length > 0) {
        // Emit tool result messages for OpenAI
        for (const tr of toolResults) {
          let resultContent = ''
          if (typeof tr.content === 'string') {
            resultContent = tr.content
          } else if (Array.isArray(tr.content)) {
            resultContent = tr.content
              .filter((b: any) => b.type === 'text')
              .map((b: any) => b.text)
              .join('\n')
          }
          if (tr.is_error) {
            resultContent = `[ERROR] ${resultContent}`
          }
          openAIMessages.push({
            role: 'tool',
            tool_call_id: tr.tool_use_id,
            content: resultContent,
          })
        }

        // Also add any non-tool-result content as a user message
        const otherContent = Array.isArray(msg.content)
          ? msg.content.filter((b: any) => b.type !== 'tool_result')
          : []
        if (otherContent.length > 0) {
          openAIMessages.push({
            role: 'user',
            content: convertAnthropicContentToOpenAI(otherContent),
          })
        }
      } else {
        openAIMessages.push({
          role: 'user',
          content: convertAnthropicContentToOpenAI(msg.content),
        })
      }
    } else if (msg.role === 'assistant') {
      // Assistant messages may contain text + tool_use blocks
      const toolUseBlocks = Array.isArray(msg.content)
        ? msg.content.filter((b: any) => b.type === 'tool_use')
        : []

      const textContent = Array.isArray(msg.content)
        ? msg.content
            .filter((b: any) => b.type === 'text' || b.type === 'thinking')
            .map((b: any) => b.text)
            .join('')
        : typeof msg.content === 'string'
          ? msg.content
          : ''

      if (toolUseBlocks.length > 0) {
        const toolCalls: OpenAIToolCall[] = toolUseBlocks.map((tb: any) => ({
          id: tb.id,
          type: 'function' as const,
          function: {
            name: tb.name,
            arguments:
              typeof tb.input === 'string'
                ? tb.input
                : JSON.stringify(tb.input || {}),
          },
        }))
        openAIMessages.push({
          role: 'assistant',
          content: textContent || null,
          tool_calls: toolCalls,
        })
      } else {
        openAIMessages.push({
          role: 'assistant',
          content: textContent || null,
        })
      }
    }
  }

  return openAIMessages
}

function convertAnthropicMessagesToOpenAIResponses(
  messages: any[],
): Array<
  | OpenAIResponsesUserMessage
  | OpenAIResponsesAssistantMessage
  | OpenAIResponsesFunctionCall
  | OpenAIResponsesFunctionCallOutput
> {
  const input: Array<
    | OpenAIResponsesUserMessage
    | OpenAIResponsesAssistantMessage
    | OpenAIResponsesFunctionCall
    | OpenAIResponsesFunctionCallOutput
  > = []

  for (const msg of messages) {
    if (msg.role === 'user') {
      const toolResults = Array.isArray(msg.content)
        ? msg.content.filter((block: any) => block.type === 'tool_result')
        : []

      for (const tr of toolResults) {
        let output = ''
        if (typeof tr.content === 'string') {
          output = tr.content
        } else if (Array.isArray(tr.content)) {
          output = tr.content
            .filter((block: any) => block.type === 'text')
            .map((block: any) => block.text)
            .join('\n')
        }
        input.push({
          type: 'function_call_output',
          call_id: tr.tool_use_id,
          output: tr.is_error ? `[ERROR] ${output}` : output,
        })
      }

      const content = convertAnthropicContentToOpenAIResponses(
        Array.isArray(msg.content)
          ? msg.content.filter((block: any) => block.type !== 'tool_result')
          : msg.content,
      )
      if (content.length > 0) {
        input.push({ role: 'user', content })
      }
      continue
    }

    if (msg.role === 'assistant') {
      const text = Array.isArray(msg.content)
        ? msg.content
            .filter((block: any) => block.type === 'text' || block.type === 'thinking')
            .map((block: any) => block.text)
            .join('')
        : typeof msg.content === 'string'
          ? msg.content
          : ''

      if (text) {
        input.push({
          role: 'assistant',
          content: [{ type: 'output_text', text }],
        })
      }

      const toolUseBlocks = Array.isArray(msg.content)
        ? msg.content.filter((block: any) => block.type === 'tool_use')
        : []
      for (const block of toolUseBlocks) {
        input.push({
          type: 'function_call',
          call_id: block.id,
          name: block.name,
          arguments:
            typeof block.input === 'string'
              ? block.input
              : JSON.stringify(block.input || {}),
        })
      }
    }
  }

  return input
}

function convertAnthropicRequestToOpenAI(
  body: any,
  options?: {
    responsesMode?: boolean
    requestDefaults?: Record<string, unknown>
  },
): any {
  const useResponsesMode = options?.responsesMode || isOpenAIChatGptOAuthMode()
  if (useResponsesMode) {
    const effort = mapEffortToResponsesReasoning(body.output_config?.effort)
    const instructions =
      getAnthropicSystemText(body.system) || 'You are a helpful AI coding assistant.'
    const openAIRequest: any = {
      ...(options?.requestDefaults || {}),
      model:
        process.env.OPENAI_MODEL ||
        (typeof body.model === 'string' && !body.model.startsWith('claude')
          ? body.model
          : 'gpt-5.4'),
      instructions,
      input: convertAnthropicMessagesToOpenAIResponses(body.messages),
      stream: body.stream ?? false,
      store: false,
    }

    if (effort) {
      openAIRequest.reasoning = {
        ...(openAIRequest.reasoning || {}),
        effort,
      }
    }

    if (body.temperature !== undefined) {
      openAIRequest.temperature = body.temperature
    }

    if (body.tools && body.tools.length > 0) {
      openAIRequest.tools = body.tools
        .filter((tool: any) => tool.name)
        .map(convertAnthropicToolToOpenAIResponses)

      if (body.tool_choice) {
        if (body.tool_choice.type === 'auto') {
          openAIRequest.tool_choice = 'auto'
        } else if (body.tool_choice.type === 'any') {
          openAIRequest.tool_choice = 'required'
        } else if (body.tool_choice.type === 'tool') {
          openAIRequest.tool_choice = {
            type: 'function',
            name: body.tool_choice.name,
          }
        }
      }
    }

    return openAIRequest
  }

  const messages = convertAnthropicMessagesToOpenAI(body.messages, body.system)

  const openAIRequest: any = {
    ...(options?.requestDefaults || {}),
    model:
      process.env.OPENAI_MODEL ||
      (typeof body.model === 'string' && !body.model.startsWith('claude')
        ? body.model
        : 'gpt-4o'),
    messages,
    stream: body.stream ?? false,
    max_completion_tokens: body.max_tokens || 4096,
  }

  // Temperature
  if (body.temperature !== undefined) {
    openAIRequest.temperature = body.temperature
  }

  // Tools
  if (body.tools && body.tools.length > 0) {
    openAIRequest.tools = body.tools
      .filter((t: any) => t.name) // filter out any non-standard tool types
      .map(convertAnthropicToolToOpenAI)

    // Tool choice
    if (body.tool_choice) {
      if (body.tool_choice.type === 'auto') {
        openAIRequest.tool_choice = 'auto'
      } else if (body.tool_choice.type === 'any') {
        openAIRequest.tool_choice = 'required'
      } else if (body.tool_choice.type === 'tool') {
        openAIRequest.tool_choice = {
          type: 'function',
          function: { name: body.tool_choice.name },
        }
      }
    }
  }

  // Stream options — request usage in stream
  if (openAIRequest.stream) {
    openAIRequest.stream_options = { include_usage: true }
  }

  return openAIRequest
}

// ============================================================================
// OpenAI → Anthropic response conversion (streaming SSE)
// ============================================================================

function generateId(): string {
  return 'msg_' + Math.random().toString(36).substring(2, 15)
}

function generateToolUseId(): string {
  return 'toolu_' + Math.random().toString(36).substring(2, 15)
}

/**
 * Transforms an OpenAI-format SSE stream into an Anthropic-format SSE stream.
 *
 * Anthropic streaming events:
 * - message_start { message: { id, type, role, content: [], model, stop_reason, usage } }
 * - content_block_start { index, content_block: { type: 'text', text: '' } }
 * - content_block_delta { index, delta: { type: 'text_delta', text: '...' } }
 * - content_block_stop { index }
 * - message_delta { delta: { stop_reason, ... }, usage: { output_tokens } }
 * - message_stop
 */
function createOpenAIToAnthropicStreamTransformer(
  model: string,
): TransformStream<Uint8Array, Uint8Array> {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  const messageId = generateId()
  let headerSent = false
  let contentBlockIndex = 0
  let currentTextBlockOpen = false
  let currentToolCalls: Map<
    number,
    { id: string; name: string; arguments: string }
  > = new Map()
  let inputTokens = 0
  let outputTokens = 0
  let buffer = ''

  function emitSSE(event: string, data: any): Uint8Array {
    return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  return new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split('\n')
      // Keep the last incomplete line in the buffer
      buffer = lines.pop() || ''

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue
        const data = line.slice(6).trim()
        if (data === '[DONE]') {
          // Close any open content blocks
          if (currentTextBlockOpen) {
            controller.enqueue(
              emitSSE('content_block_stop', { index: contentBlockIndex - 1 }),
            )
            currentTextBlockOpen = false
          }
          // Close any open tool call blocks
          for (const [idx] of currentToolCalls) {
            controller.enqueue(
              emitSSE('content_block_stop', { index: idx }),
            )
          }
          // message_delta with stop_reason
          controller.enqueue(
            emitSSE('message_delta', {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn' },
              usage: { output_tokens: outputTokens },
            }),
          )
          controller.enqueue(emitSSE('message_stop', { type: 'message_stop' }))
          return
        }

        let parsed: OpenAIStreamChunk
        try {
          parsed = JSON.parse(data)
        } catch {
          continue
        }

        // Send message_start on the first chunk
        if (!headerSent) {
          headerSent = true
          controller.enqueue(
            emitSSE('message_start', {
              type: 'message_start',
              message: {
                id: messageId,
                type: 'message',
                role: 'assistant',
                content: [],
                model,
                stop_reason: null,
                stop_sequence: null,
                usage: {
                  input_tokens: 0,
                  output_tokens: 0,
                  cache_creation_input_tokens: 0,
                  cache_read_input_tokens: 0,
                },
              },
            }),
          )
        }

        // Track usage
        if (parsed.usage) {
          inputTokens = parsed.usage.prompt_tokens || 0
          outputTokens = parsed.usage.completion_tokens || 0
        }

        const choice = parsed.choices?.[0]
        if (!choice) continue

        const delta = choice.delta

        // Handle text content
        if (delta.content) {
          if (!currentTextBlockOpen) {
            controller.enqueue(
              emitSSE('content_block_start', {
                type: 'content_block_start',
                index: contentBlockIndex,
                content_block: { type: 'text', text: '' },
              }),
            )
            currentTextBlockOpen = true
          }
          controller.enqueue(
            emitSSE('content_block_delta', {
              type: 'content_block_delta',
              index: contentBlockIndex,
              delta: { type: 'text_delta', text: delta.content },
            }),
          )
        }

        // Handle tool calls
        if (delta.tool_calls) {
          // Close text block before tool calls
          if (currentTextBlockOpen) {
            controller.enqueue(
              emitSSE('content_block_stop', {
                type: 'content_block_stop',
                index: contentBlockIndex,
              }),
            )
            contentBlockIndex++
            currentTextBlockOpen = false
          }

          for (const tc of delta.tool_calls) {
            const tcIndex = tc.index
            let existing = currentToolCalls.get(tcIndex)

            if (tc.id && tc.function?.name && !existing) {
              // New tool call — start a content block
              const toolUseId = tc.id || generateToolUseId()
              existing = { id: toolUseId, name: tc.function.name, arguments: '' }
              currentToolCalls.set(tcIndex, existing)
              const blockIndex = contentBlockIndex + tcIndex
              controller.enqueue(
                emitSSE('content_block_start', {
                  type: 'content_block_start',
                  index: blockIndex,
                  content_block: {
                    type: 'tool_use',
                    id: toolUseId,
                    name: tc.function.name,
                    input: {},
                  },
                }),
              )
            }

            if (tc.function?.arguments && existing) {
              existing.arguments += tc.function.arguments
              const blockIndex = contentBlockIndex + tcIndex
              controller.enqueue(
                emitSSE('content_block_delta', {
                  type: 'content_block_delta',
                  index: blockIndex,
                  delta: {
                    type: 'input_json_delta',
                    partial_json: tc.function.arguments,
                  },
                }),
              )
            }
          }
        }

        // Handle finish reason
        if (choice.finish_reason) {
          // Close open text block
          if (currentTextBlockOpen) {
            controller.enqueue(
              emitSSE('content_block_stop', {
                type: 'content_block_stop',
                index: contentBlockIndex,
              }),
            )
            currentTextBlockOpen = false
          }

          // Close all tool call blocks
          for (const [tcIdx] of currentToolCalls) {
            const blockIndex = contentBlockIndex + tcIdx
            controller.enqueue(
              emitSSE('content_block_stop', {
                type: 'content_block_stop',
                index: blockIndex,
              }),
            )
          }

          // Map finish reasons
          let stopReason: string
          switch (choice.finish_reason) {
            case 'stop':
              stopReason = 'end_turn'
              break
            case 'tool_calls':
              stopReason = 'tool_use'
              break
            case 'length':
              stopReason = 'max_tokens'
              break
            default:
              stopReason = 'end_turn'
          }

          controller.enqueue(
            emitSSE('message_delta', {
              type: 'message_delta',
              delta: { stop_reason: stopReason },
              usage: { output_tokens: outputTokens },
            }),
          )
          controller.enqueue(emitSSE('message_stop', { type: 'message_stop' }))
        }
      }
    },

    flush(controller) {
      // Handle any remaining data in the buffer
      if (buffer.trim()) {
        // Try to process any remaining data
      }
    },
  })
}

function createOpenAIResponsesToAnthropicStreamTransformer(
  model: string,
): TransformStream<Uint8Array, Uint8Array> {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  const messageId = generateId()
  let headerSent = false
  let nextContentBlockIndex = 0
  let currentTextBlockIndex: number | null = null
  let toolUseSeen = false
  let outputTokens = 0
  let buffer = ''
  let streamFinished = false
  const functionBlocks = new Map<
    number,
    { blockIndex: number; callId: string; name: string }
  >()

  function emitSSE(event: string, data: any): Uint8Array {
    return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  function ensureMessageStart(controller: TransformStreamDefaultController<Uint8Array>) {
    if (headerSent) return
    headerSent = true
    controller.enqueue(
      emitSSE('message_start', {
        type: 'message_start',
        message: {
          id: messageId,
          type: 'message',
          role: 'assistant',
          content: [],
          model,
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
        },
      }),
    )
  }

  function ensureTextBlock(controller: TransformStreamDefaultController<Uint8Array>) {
    ensureMessageStart(controller)
    if (currentTextBlockIndex !== null) return
    currentTextBlockIndex = nextContentBlockIndex++
    controller.enqueue(
      emitSSE('content_block_start', {
        type: 'content_block_start',
        index: currentTextBlockIndex,
        content_block: { type: 'text', text: '' },
      }),
    )
  }

  function closeTextBlock(controller: TransformStreamDefaultController<Uint8Array>) {
    if (currentTextBlockIndex === null) return
    controller.enqueue(
      emitSSE('content_block_stop', {
        type: 'content_block_stop',
        index: currentTextBlockIndex,
      }),
    )
    currentTextBlockIndex = null
  }

  function finishStream(controller: TransformStreamDefaultController<Uint8Array>) {
    if (streamFinished) return
    streamFinished = true
    closeTextBlock(controller)
    for (const { blockIndex } of functionBlocks.values()) {
      controller.enqueue(
        emitSSE('content_block_stop', {
          type: 'content_block_stop',
          index: blockIndex,
        }),
      )
    }
    functionBlocks.clear()
    controller.enqueue(
      emitSSE('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: toolUseSeen ? 'tool_use' : 'end_turn' },
        usage: { output_tokens: outputTokens },
      }),
    )
    controller.enqueue(emitSSE('message_stop', { type: 'message_stop' }))
  }

  return new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue
        const data = line.slice(6).trim()
        if (!data || data === '[DONE]') {
          finishStream(controller)
          continue
        }

        let parsed: any
        try {
          parsed = JSON.parse(data)
        } catch {
          continue
        }

        switch (parsed.type) {
          case 'response.created':
          case 'response.in_progress':
            ensureMessageStart(controller)
            break
          case 'response.content_part.added':
            if (parsed.part?.type === 'output_text') {
              ensureTextBlock(controller)
            }
            break
          case 'response.output_text.delta':
            ensureTextBlock(controller)
            controller.enqueue(
              emitSSE('content_block_delta', {
                type: 'content_block_delta',
                index: currentTextBlockIndex,
                delta: { type: 'text_delta', text: parsed.delta || '' },
              }),
            )
            break
          case 'response.output_item.added':
            if (parsed.item?.type === 'function_call') {
              closeTextBlock(controller)
              ensureMessageStart(controller)
              const blockIndex = nextContentBlockIndex++
              const callId = parsed.item.call_id || parsed.item.id || generateToolUseId()
              functionBlocks.set(parsed.output_index, {
                blockIndex,
                callId,
                name: parsed.item.name,
              })
              toolUseSeen = true
              controller.enqueue(
                emitSSE('content_block_start', {
                  type: 'content_block_start',
                  index: blockIndex,
                  content_block: {
                    type: 'tool_use',
                    id: callId,
                    name: parsed.item.name,
                    input: {},
                  },
                }),
              )
            }
            break
          case 'response.function_call_arguments.delta': {
            const block = functionBlocks.get(parsed.output_index)
            if (!block) break
            controller.enqueue(
              emitSSE('content_block_delta', {
                type: 'content_block_delta',
                index: block.blockIndex,
                delta: {
                  type: 'input_json_delta',
                  partial_json: parsed.delta || '',
                },
              }),
            )
            break
          }
          case 'response.output_item.done':
            if (parsed.item?.type === 'message') {
              closeTextBlock(controller)
            }
            if (parsed.item?.type === 'function_call') {
              const block = functionBlocks.get(parsed.output_index)
              if (!block) break
              controller.enqueue(
                emitSSE('content_block_stop', {
                  type: 'content_block_stop',
                  index: block.blockIndex,
                }),
              )
              functionBlocks.delete(parsed.output_index)
            }
            break
          case 'response.completed':
          case 'response.incomplete':
            outputTokens = parsed.response?.usage?.output_tokens || 0
            finishStream(controller)
            break
        }
      }
    },
    flush(controller) {
      finishStream(controller)
    },
  })
}

// ============================================================================
// The core adapter fetch function
// ============================================================================

/**
 * Creates a fetch function that intercepts Anthropic SDK requests and
 * translates them to OpenAI-compatible API format.
 *
 * Usage in client.ts:
 *   const client = new Anthropic({
 *     apiKey: 'dummy',  // SDK requires a key, but we use OPENAI_API_KEY / OPENAI_AUTH_TOKEN
 *     baseURL: process.env.OPENAI_BASE_URL,
 *     fetch: createOpenAIAdapterFetch(),
 *   })
 */
export function createOpenAIAdapterFetch(
  innerFetch?: typeof globalThis.fetch,
): typeof globalThis.fetch {
  // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
  const baseFetch = innerFetch ?? globalThis.fetch

  return async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    // Determine the URL
    // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
    const url = input instanceof Request ? input.url : String(input)

    // Only intercept messages API calls — pass through everything else
    // The Anthropic SDK calls /v1/messages (or /v1/beta/messages)
    if (!url.includes('/messages') && !url.includes('/chat/completions')) {
      // For non-messages endpoints (e.g., /v1/models), proxy directly
      return baseFetch(input, init)
    }

    // Parse the Anthropic request body
    let anthropicBody: any
    try {
      const bodyStr =
        typeof init?.body === 'string'
          ? init.body
          : init?.body instanceof ArrayBuffer
            ? new TextDecoder().decode(init.body)
            : init?.body instanceof Uint8Array
              ? new TextDecoder().decode(init.body)
              : ''
      anthropicBody = JSON.parse(bodyStr)
    } catch {
      // If we can't parse the body, pass through
      return baseFetch(input, init)
    }

    const configuredBackend = isOpenAIChatGptOAuthMode()
      ? null
      : getCurrentOpenAICompatibleBackendConfig()
    const useResponsesMode =
      isOpenAIChatGptOAuthMode() || configuredBackend?.wireApi === 'responses'

    // Convert to OpenAI format
    const endpointCapabilities = getCurrentOpenAIEndpointCapabilities()
    const openAIBody = pruneOpenAIRequestByCapabilities(
      convertAnthropicRequestToOpenAI(anthropicBody, {
        responsesMode: useResponsesMode,
        requestDefaults: configuredBackend?.requestDefaults,
      }),
      endpointCapabilities,
    )
    const isStreaming = openAIBody.stream

    // Build the target URL based on the active OpenAI backend/protocol.
    const targetUrl = isOpenAIChatGptOAuthMode()
      ? getOpenAIChatGptResponsesUrl()
      : configuredBackend
        ? getConfiguredOpenAITargetUrl(configuredBackend)
      : `${(
          process.env.OPENAI_BASE_URL || 'http://localhost:8000/v1'
        ).replace(/\/$/, '')}/chat/completions`

    // Build headers
    const chatGptAuth = isOpenAIChatGptOAuthMode()
      ? await getOpenAIChatGptAuthSnapshot()
      : null
    const authToken = chatGptAuth?.accessToken || process.env.OPENAI_AUTH_TOKEN || ''
    const apiKey = process.env.OPENAI_API_KEY || ''
    // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
    const headers = new Headers()
    headers.set('Content-Type', 'application/json')
    const configuredCredential = configuredBackend?.auth?.type === 'none'
      ? ''
      : configuredBackend?.auth && 'envVar' in configuredBackend.auth
        ? process.env[configuredBackend.auth.envVar] || ''
        : authToken || apiKey
    const credential = isOpenAIChatGptOAuthMode()
      ? authToken
      : configuredCredential
    if (credential) {
      // Standard OpenAI-compatible providers expect a bearer token.
      // OPENAI_AUTH_TOKEN is intended for
      // short-lived OAuth access tokens; OPENAI_API_KEY remains the fallback.
      headers.set('Authorization', `Bearer ${credential}`)
    }
    if (isOpenAIChatGptOAuthMode()) {
      headers.set('originator', getOpenAIChatGptOriginator())
      if (chatGptAuth?.accountId) {
        headers.set('ChatGPT-Account-ID', chatGptAuth.accountId)
      }
    }
    if (configuredBackend?.headers) {
      for (const [key, value] of Object.entries(configuredBackend.headers)) {
        headers.set(key, value)
      }
    }
    // Forward custom headers if any
    if (init?.headers) {
      // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
      const initHeaders = new Headers(init.headers as HeadersInit)
      // Preserve specific headers
      for (const key of [
        'x-client-request-id',
        'x-app',
        'User-Agent',
      ]) {
        const val = initHeaders.get(key)
        if (val) headers.set(key, val)
      }
    }

    const makeRequest = () =>
      baseFetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(openAIBody),
        signal: init?.signal,
      })

    let response = await makeRequest()

    if (
      isOpenAIChatGptOAuthMode() &&
      response.status === 401 &&
      chatGptAuth?.source === 'stored OpenAI OAuth token'
    ) {
      const refreshedAuth = await getOpenAIChatGptAuthSnapshot(true)
      if (
        refreshedAuth?.accessToken &&
        refreshedAuth.accessToken !== authToken
      ) {
        headers.set('Authorization', `Bearer ${refreshedAuth.accessToken}`)
        if (refreshedAuth.accountId) {
          headers.set('ChatGPT-Account-ID', refreshedAuth.accountId)
        }
        response = await makeRequest()
      }
    }

    if (!response.ok) {
      // Try to return a meaningful error in Anthropic format
      let errorBody: string
      try {
        errorBody = await response.text()
      } catch {
        errorBody = `HTTP ${response.status}`
      }

      const anthropicError = {
        type: 'error',
        error: {
          type: 'api_error',
          message: `OpenAI-compatible API error (${response.status}): ${errorBody}`,
        },
      }

      return new Response(JSON.stringify(anthropicError), {
        status: response.status,
        headers: {
          'Content-Type': 'application/json',
          // Add fake Anthropic headers so the SDK doesn't break
          'x-request-id': `openai-compat-${Date.now()}`,
        },
      })
    }

    if (!isStreaming) {
      // Non-streaming: convert OpenAI response to Anthropic format
      const openAIResponse = await response.json()
      const anthropicResponse = isOpenAIChatGptOAuthMode() || useResponsesMode
        ? convertOpenAIResponsesNonStreamingToAnthropic(
            openAIResponse,
            openAIBody.model,
          )
        : convertOpenAINonStreamingToAnthropic(openAIResponse, openAIBody.model)
      return new Response(JSON.stringify(anthropicResponse), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'x-request-id': `openai-compat-${Date.now()}`,
        },
      })
    }

    // Streaming: transform the SSE stream from OpenAI format to Anthropic format
    if (!response.body) {
      return new Response('No response body', { status: 500 })
    }

    const transformedStream = response.body.pipeThrough(
      isOpenAIChatGptOAuthMode() || useResponsesMode
        ? createOpenAIResponsesToAnthropicStreamTransformer(openAIBody.model)
        : createOpenAIToAnthropicStreamTransformer(openAIBody.model),
    )

    return new Response(transformedStream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'x-request-id': `openai-compat-${Date.now()}`,
      },
    })
  }
}

// ============================================================================
// Non-streaming response conversion
// ============================================================================

function convertOpenAINonStreamingToAnthropic(
  openAIResponse: any,
  model: string,
): any {
  const choice = openAIResponse.choices?.[0]
  if (!choice) {
    return {
      id: generateId(),
      type: 'message',
      role: 'assistant',
      content: [],
      model,
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    }
  }

  const content: any[] = []

  // Text content
  if (choice.message?.content) {
    content.push({ type: 'text', text: choice.message.content })
  }

  // Tool calls
  if (choice.message?.tool_calls) {
    for (const tc of choice.message.tool_calls) {
      let parsedArgs: any = {}
      try {
        parsedArgs = JSON.parse(tc.function.arguments || '{}')
      } catch {
        parsedArgs = {}
      }
      content.push({
        type: 'tool_use',
        id: tc.id || generateToolUseId(),
        name: tc.function.name,
        input: parsedArgs,
      })
    }
  }

  // Map finish reason
  let stopReason: string
  switch (choice.finish_reason) {
    case 'stop':
      stopReason = 'end_turn'
      break
    case 'tool_calls':
      stopReason = 'tool_use'
      break
    case 'length':
      stopReason = 'max_tokens'
      break
    default:
      stopReason = 'end_turn'
  }

  return {
    id: openAIResponse.id || generateId(),
    type: 'message',
    role: 'assistant',
    content,
    model: openAIResponse.model || model,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: openAIResponse.usage?.prompt_tokens || 0,
      output_tokens: openAIResponse.usage?.completion_tokens || 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
  }
}

function convertOpenAIResponsesNonStreamingToAnthropic(
  openAIResponse: any,
  model: string,
): any {
  const content: any[] = []
  let stopReason = 'end_turn'

  for (const item of openAIResponse.output || []) {
    if (item.type === 'message') {
      for (const part of item.content || []) {
        if (part.type === 'output_text') {
          content.push({ type: 'text', text: part.text || '' })
        }
      }
      continue
    }

    if (item.type === 'function_call') {
      stopReason = 'tool_use'
      let parsedArgs: any = {}
      try {
        parsedArgs = JSON.parse(item.arguments || '{}')
      } catch {
        parsedArgs = {}
      }
      content.push({
        type: 'tool_use',
        id: item.call_id || item.id || generateToolUseId(),
        name: item.name,
        input: parsedArgs,
      })
    }
  }

  return {
    id: openAIResponse.id || generateId(),
    type: 'message',
    role: 'assistant',
    content,
    model: openAIResponse.model || model,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: openAIResponse.usage?.input_tokens || 0,
      output_tokens: openAIResponse.usage?.output_tokens || 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
  }
}

function getConfiguredOpenAITargetUrl(
  backend: OpenAICompatibleBackendConfig,
): string {
  const baseUrl = backend.baseUrl.replace(/\/$/, '')
  if (backend.wireApi === 'responses') {
    return baseUrl.endsWith('/responses') ? baseUrl : `${baseUrl}/responses`
  }
  return baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : `${baseUrl}/chat/completions`
}
