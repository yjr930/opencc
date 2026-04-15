import { describe, expect, test } from 'bun:test'
import { BashTool } from '../../tools/BashTool/BashTool.js'
import {
  AMBIGUOUS_COMMAND_SEPARATOR_MESSAGE,
  getCommandInjectionDecisionForTest,
  getLegacyBashSafetyResultForTest,
  LANE_AMBIGUOUS_BASH_WARNING,
} from '../../tools/BashTool/bashPermissions.js'
import { MCPTool } from '../../tools/MCPTool/MCPTool.js'
import { getEmptyToolPermissionContext, type Tool } from '../../Tool.js'
import { getNextPermissionMode } from './getNextPermissionMode.js'
import {
  getLaneModeDecision,
  laneLowRiskNetworkReadDecisionForTest,
  laneNetworkOperationDecisionForTest,
} from './laneMode.js'

const AMBIGUOUS_BASH_COMMAND = 'echo {"hi":"hi;evil"}'
const MEMORY_READ_PATH =
  '/Users/jirong.you/.claude/projects/-Users-jirong-you-workspace-others-opencc/memory/MEMORY.md'
const USER_SETTINGS_PATH = '/Users/jirong.you/.claude/settings.json'

const MCP_SEARCH_TOOL = {
  ...MCPTool,
  name: 'mcp__codebase_memory__search_code',
  mcpInfo: { serverName: 'codebase-memory-mcp', toolName: 'search_code' },
  isMcp: true,
  searchHint: 'graph augmented code search',
} as Tool

function makeContext(mode: 'lane' | 'default' = 'lane') {
  return {
    ...getEmptyToolPermissionContext(),
    mode,
  }
}

function makeToolUseContext(context: ReturnType<typeof makeContext>) {
  return {
    getAppState() {
      return {
        toolPermissionContext: context,
      }
    },
  } as any
}

function makeTool(name: string): Tool {
  return {
    name,
    userFacingName() {
      return name
    },
  } as Tool
}

function makeBashInput(command: string) {
  return BashTool.inputSchema.parse({
    command,
    timeout: 1000,
    description: 'Run test command',
    run_in_background: false,
    dangerouslyDisableSandbox: false,
  })
}

async function expectLegacyAmbiguousSafety() {
  const safety = await getLegacyBashSafetyResultForTest(AMBIGUOUS_BASH_COMMAND)
  expect(safety.behavior).toBe('ask')
  expect(safety.message).toBe(AMBIGUOUS_COMMAND_SEPARATOR_MESSAGE)
}

async function getLaneInjectionDecision(mode: 'lane' | 'default') {
  return getCommandInjectionDecisionForTest(
    makeBashInput(AMBIGUOUS_BASH_COMMAND),
    makeContext(mode),
  )
}

describe('lane mode', () => {
  test('cycles from default to lane', () => {
    const context = getEmptyToolPermissionContext()
    expect(getNextPermissionMode(context)).toBe('lane')
  })

  test('allows ambiguous bash syntax in lane mode with warning metadata', async () => {
    await expectLegacyAmbiguousSafety()
    const decision = await getLaneInjectionDecision('lane')
    expect(decision?.behavior).toBe('allow')
    expect(decision?.decisionReason?.type).toBe('mode')
    expect(
      decision?.decisionReason?.type === 'mode'
        ? decision.decisionReason.mode
        : null,
    ).toBe('lane')
    expect(decision?.behavior === 'allow' ? decision.warnings?.[0] : null).toBe(
      LANE_AMBIGUOUS_BASH_WARNING,
    )
  })

  test('keeps ambiguous bash syntax approval outside lane mode', async () => {
    await expectLegacyAmbiguousSafety()
    const decision = await getLaneInjectionDecision('default')
    expect(decision?.behavior).toBe('ask')
    expect(decision?.decisionReason?.type).toBe('other')
    expect(
      decision?.decisionReason?.type === 'other'
        ? decision.decisionReason.reason
        : null,
    ).toBe(AMBIGUOUS_COMMAND_SEPARATOR_MESSAGE)
  })

  test('allows project-local read in lane mode', () => {
    const decision = getLaneModeDecision(
      makeTool('Read'),
      { file_path: '/Users/jirong.you/workspace/others/opencc/opencc/package.json' },
      makeToolUseContext(makeContext('lane')),
    )

    expect(decision?.behavior).toBe('allow')
    expect(decision?.decisionReason?.type).toBe('mode')
  })

  test('asks for external read in lane mode', () => {
    const decision = getLaneModeDecision(
      makeTool('Read'),
      { file_path: '/tmp/lane-mode-test.txt' },
      makeToolUseContext(makeContext('lane')),
    )

    expect(decision?.behavior).toBe('ask')
    expect(decision?.decisionReason?.type).toBe('workingDir')
  })

  test('allows memory reads in lane mode', () => {
    const decision = getLaneModeDecision(
      makeTool('Read'),
      { file_path: MEMORY_READ_PATH },
      makeToolUseContext(makeContext('lane')),
    )

    expect(decision?.behavior).toBe('allow')
  })

  test('allows ~/.claude reads in lane mode', () => {
    const decision = getLaneModeDecision(
      makeTool('Read'),
      { file_path: USER_SETTINGS_PATH },
      makeToolUseContext(makeContext('lane')),
    )

    expect(decision?.behavior).toBe('allow')
  })

  test('allows ~/.claude writes in lane mode', () => {
    const decision = getLaneModeDecision(
      makeTool('Write'),
      { file_path: USER_SETTINGS_PATH },
      makeToolUseContext(makeContext('lane')),
    )

    expect(decision?.behavior).toBe('allow')
  })

  test('asks first time for MCP tools in lane mode', () => {
    const decision = getLaneModeDecision(
      MCP_SEARCH_TOOL,
      {
        pattern: 'compat',
        project: 'Users-jirong.you-workspace-others-opencc-opencc',
        file_pattern: '*.{ts,tsx}',
        path_filter: '^src/',
        mode: 'compact',
        context: 2,
        regex: false,
        limit: 20,
      },
      makeToolUseContext(makeContext('lane')),
    )

    expect(decision?.behavior).toBe('ask')
  })

  test('allows MCP tools after server grant in lane mode', () => {
    const decision = getLaneModeDecision(
      MCP_SEARCH_TOOL,
      {
        pattern: 'compat',
        project: 'Users-jirong.you-workspace-others-opencc-opencc',
      },
      makeToolUseContext({
        ...makeContext('lane'),
        alwaysAllowRules: {
          session: ['mcp__codebase-memory-mcp'],
        },
      }),
    )

    expect(decision?.behavior).toBe('allow')
  })

  test('asks first time for non-read MCP tools with session suggestion', () => {
    const tool = {
      ...MCP_SEARCH_TOOL,
      name: 'mcp__google_docs__appendText',
      mcpInfo: { serverName: 'google-docs', toolName: 'appendText' },
      searchHint: 'append text to document',
    } as Tool
    const decision = getLaneModeDecision(
      tool,
      { documentId: 'doc', text: 'hello' },
      makeToolUseContext(makeContext('lane')),
    )

    expect(decision?.behavior).toBe('ask')
    expect(
      decision?.behavior === 'ask'
        ? decision.suggestions?.some(
            suggestion =>
              suggestion.type === 'addRules' &&
              suggestion.destination === 'session' &&
              suggestion.rules.some(rule => rule.toolName === 'mcp__google-docs'),
          )
        : false,
    ).toBe(true)
  })

  test('allows non-read MCP tools after server grant without repeating ask', () => {
    const tool = {
      ...MCP_SEARCH_TOOL,
      name: 'mcp__google_docs__appendText',
      mcpInfo: { serverName: 'google-docs', toolName: 'appendText' },
      searchHint: 'append text to document',
    } as Tool
    const decision = getLaneModeDecision(
      tool,
      { documentId: 'doc', text: 'hello' },
      makeToolUseContext({
        ...makeContext('lane'),
        alwaysAllowRules: {
          session: ['mcp__google-docs'],
        },
      }),
    )

    expect(decision?.behavior).toBe('allow')
  })

  test('allows WebSearch in lane mode', () => {
    const tool = {
      name: 'WebSearch',
      userFacingName() {
        return 'Web Search'
      },
    } as Tool
    const decision = laneLowRiskNetworkReadDecisionForTest(tool, { query: 'opencc lane mode' })
    expect(decision?.behavior).toBe('allow')
  })

  test('keeps WebFetch allowed in lane mode per latest design', () => {
    const tool = {
      name: 'WebFetch',
      userFacingName() {
        return 'Fetch'
      },
    } as Tool
    const decision = laneNetworkOperationDecisionForTest(tool, { url: 'https://example.com' })
    expect(decision?.behavior).toBe('allow')
  })

  test('allows memory path reads from internal Claude project directory', () => {
    const decision = getLaneModeDecision(
      makeTool('Read'),
      {
        file_path:
          '/Users/jirong.you/.claude/projects/-Users-jirong-you-workspace-others-opencc-opencc/memory/MEMORY.md',
      },
      makeToolUseContext(makeContext('lane')),
    )

    expect(decision?.behavior).toBe('allow')
  })

  test('keeps unrelated external reads asking in lane mode', () => {
    const decision = getLaneModeDecision(
      makeTool('Read'),
      { file_path: '/tmp/lane-mode-test.txt' },
      makeToolUseContext(makeContext('lane')),
    )

    expect(decision?.behavior).toBe('ask')
  })

  test('allows internal Claude config writes carved out by filesystem rules', () => {
    const decision = getLaneModeDecision(
      makeTool('Write'),
      {
        file_path:
          '/Users/jirong.you/.claude/projects/-Users-jirong-you-workspace-others-opencc/opencc/memory/lane-test.txt',
      },
      makeToolUseContext(makeContext('lane')),
    )

    expect(decision?.behavior).toBe('allow')
  })

  test('continues asking for system-level writes in lane mode', () => {
    const decision = getLaneModeDecision(
      makeTool('Write'),
      { file_path: '/etc/hosts' },
      makeToolUseContext(makeContext('lane')),
    )

    expect(decision?.behavior).toBe('ask')
  })

  test('classifies non-read MCP tool by session grant after first ask', () => {
    const tool = {
      ...MCP_SEARCH_TOOL,
      name: 'mcp__lane_test__appendText',
      mcpInfo: { serverName: 'lane-test', toolName: 'appendText' },
      searchHint: 'append text to document',
    } as Tool

    const first = getLaneModeDecision(
      tool,
      { documentId: 'doc', text: 'hello' },
      makeToolUseContext(makeContext('lane')),
    )
    expect(first?.behavior).toBe('ask')

    const granted = getLaneModeDecision(
      tool,
      { documentId: 'doc', text: 'hello again' },
      makeToolUseContext({
        ...makeContext('lane'),
        alwaysAllowRules: { session: [tool.name] },
      }),
    )
    expect(granted?.behavior).toBe('allow')
  })

  test('allows direct MCP code search in lane CLI policy model', () => {
    const tool = {
      ...MCP_SEARCH_TOOL,
      name: 'mcp__lane_test__search_code',
      mcpInfo: { serverName: 'lane-test', toolName: 'search_code' },
      searchHint: 'graph augmented code search',
    } as Tool
    const decision = getLaneModeDecision(
      tool,
      { pattern: 'compat', project: 'demo' },
      makeToolUseContext(makeContext('lane')),
    )
    expect(decision?.behavior).toBe('allow')
  })

  test('asks for MCP network-like tools in lane mode', () => {
    const tool = {
      ...MCP_SEARCH_TOOL,
      name: 'mcp__lane_test__webfetch',
      mcpInfo: { serverName: 'lane-test', toolName: 'webfetch' },
      searchHint: 'http url fetch tool',
    } as Tool
    const decision = getLaneModeDecision(
      tool,
      { url: 'https://example.com' },
      makeToolUseContext(makeContext('lane')),
    )
    expect(decision?.behavior).toBe('ask')
  })

  test('asks for unknown MCP tools in lane mode', () => {
    const tool = {
      ...MCP_SEARCH_TOOL,
      name: 'mcp__lane_test__mystery',
      mcpInfo: { serverName: 'lane-test', toolName: 'mystery' },
      searchHint: 'custom opaque action',
    } as Tool
    const decision = getLaneModeDecision(
      tool,
      { payload: 'x' },
      makeToolUseContext(makeContext('lane')),
    )
    expect(decision?.behavior).toBe('ask')
  })

  test('allows low-risk network read tools in lane mode', () => {
    const tool = {
      name: 'WebSearch',
      searchHint: 'search the web for current information',
      userFacingName() {
        return 'Web Search'
      },
    } as Tool
    const decision = laneLowRiskNetworkReadDecisionForTest(tool, { query: 'opencc lane mode' })
    expect(decision?.behavior).toBe('allow')
  })

  test('asks for explicit network fetch tools in lane mode', () => {
    const tool = {
      name: 'WebFetch',
      searchHint: 'fetch and extract content from a URL',
      userFacingName() {
        return 'Fetch'
      },
    } as Tool
    const decision = laneNetworkOperationDecisionForTest(tool, { url: 'https://example.com' })
    expect(decision?.behavior).toBe('ask')
  })

  test('deduplicates MCP tool allow suggestion on repeated lane ask wrapping', () => {
    const tool = {
      ...MCP_SEARCH_TOOL,
      name: 'mcp__lane_test__appendText_dupe',
      mcpInfo: { serverName: 'lane-test', toolName: 'appendText' },
      searchHint: 'append text to document',
    } as Tool
    const decision = getLaneModeDecision(
      tool,
      { documentId: 'doc', text: 'hello' },
      makeToolUseContext(makeContext('lane')),
    )
    expect(decision?.behavior).toBe('ask')
    expect(
      decision?.behavior === 'ask'
        ? decision.suggestions?.filter(suggestion => suggestion.type === 'addRules')
            .length
        : 0,
    ).toBe(1)
  })
})
