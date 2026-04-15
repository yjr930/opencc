import type { Tool, ToolPermissionContext, ToolUseContext } from '../../Tool.js'
import { getOriginalCwd } from '../../bootstrap/state.js'
import { FILE_EDIT_TOOL_NAME } from '../../tools/FileEditTool/constants.js'
import { FILE_READ_TOOL_NAME } from '../../tools/FileReadTool/prompt.js'
import { FILE_WRITE_TOOL_NAME } from '../../tools/FileWriteTool/prompt.js'
import { GLOB_TOOL_NAME } from '../../tools/GlobTool/prompt.js'
import { GREP_TOOL_NAME } from '../../tools/GrepTool/prompt.js'
import { LSP_TOOL_NAME } from '../../tools/LSPTool/prompt.js'
import { NOTEBOOK_EDIT_TOOL_NAME } from '../../tools/NotebookEditTool/constants.js'
import { normalizeNameForMCP } from '../../services/mcp/normalization.js'
import { expandPath, getDirectoryForPath } from '../path.js'
import type {
  PermissionAskDecision,
  PermissionDecision,
} from './PermissionResult.js'
import {
  checkEditableInternalPath,
  checkReadableInternalPath,
  pathInAllowedWorkingPath,
} from './filesystem.js'

const LANE_MODE_READ_TOOLS = new Set([
  FILE_READ_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  LSP_TOOL_NAME,
])

const LANE_MODE_WRITE_TOOLS = new Set([
  FILE_EDIT_TOOL_NAME,
  FILE_WRITE_TOOL_NAME,
  NOTEBOOK_EDIT_TOOL_NAME,
])

const LANE_MODE_DELETE_TOOL_INPUT_KEYS = ['delete_file_path', 'deleteFilePath']

const LANE_LOW_RISK_NETWORK_READ_TOOLS = new Set(['WebSearch', 'WebFetch'])

const USER_SYSTEM_LEVEL_EXACT_PATHS = [
  '.zshrc',
  '.bashrc',
  '.bash_profile',
  '.profile',
  '.gitconfig',
  '.npmrc',
].map(name => expandPath(`~/${name}`))

const USER_SYSTEM_LEVEL_DIRECTORIES = ['.ssh', '.gnupg'].map(name =>
  expandPath(`~/${name}`),
)

const LANE_DEFAULT_ALLOWED_DIRECTORIES = ['.claude'].map(name =>
  expandPath(`~/${name}`),
)

const SYSTEM_LEVEL_PREFIXES = [
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/System',
  '/Library',
  '/Applications',
  '/dev',
  '/proc',
  '/sys',
]

function normalizeLanePath(path: string): string {
  return expandPath(path).replaceAll('\\', '/').replace(/\/+$/, '')
}

function isPathWithin(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

function getCandidatePaths(tool: Tool, input: Record<string, unknown>): string[] {
  const candidates: string[] = []

  const maybePush = (value: unknown) => {
    if (typeof value === 'string' && value.trim().length > 0) {
      candidates.push(value)
    }
  }

  maybePush(input.file_path)
  maybePush(input.filePath)
  maybePush(input.notebook_path)
  maybePush(input.path)

  if (candidates.length === 0) {
    if (tool.name === GLOB_TOOL_NAME || tool.name === GREP_TOOL_NAME) {
      candidates.push(getOriginalCwd())
    }
  }

  return candidates
}

function isLaneDeleteOperation(input: Record<string, unknown>): boolean {
  return LANE_MODE_DELETE_TOOL_INPUT_KEYS.some(
    key => typeof input[key] === 'string' && input[key]!.toString().trim() !== '',
  )
}

function isLaneReadLikeTool(tool: Tool): boolean {
  return LANE_MODE_READ_TOOLS.has(tool.name)
}

function isLaneWriteLikeTool(tool: Tool): boolean {
  return LANE_MODE_WRITE_TOOLS.has(tool.name)
}

function shouldCheckWorkingDirectory(tool: Tool): boolean {
  return !tool.isMcp
}

function getUpdatedInput(
  tool: Tool,
  input: Record<string, unknown>,
): Record<string, unknown> {
  if (
    (tool.name === GLOB_TOOL_NAME || tool.name === GREP_TOOL_NAME) &&
    typeof input.path !== 'string'
  ) {
    return {
      ...input,
      path: getOriginalCwd(),
    }
  }

  return input
}

function getInternalReadAllow(
  candidatePaths: string[],
  input: Record<string, unknown>,
): PermissionDecision | null {
  for (const candidatePath of candidatePaths) {
    const result = checkReadableInternalPath(expandPath(candidatePath), input)
    if (result.behavior === 'allow') {
      return result
    }
  }

  return null
}

function getInternalEditAllow(
  candidatePaths: string[],
  input: Record<string, unknown>,
): PermissionDecision | null {
  for (const candidatePath of candidatePaths) {
    const result = checkEditableInternalPath(expandPath(candidatePath), input)
    if (result.behavior === 'allow') {
      return result
    }
  }

  return null
}

export function isLaneDefaultAllowedDirectory(path: string): boolean {
  const normalized = normalizeLanePath(path)
  return LANE_DEFAULT_ALLOWED_DIRECTORIES.some(prefix =>
    isPathWithin(normalized, prefix),
  )
}

function buildOutsideWorkingDirAsk(
  tool: Tool,
  directories: string[],
): PermissionAskDecision {
  return {
    behavior: 'ask',
    message: `This ${tool.name} action targets a directory outside the allowed working directories and requires approval.`,
    suggestions:
      directories.length > 0
        ? [
            {
              type: 'addDirectories',
              destination: 'session',
              directories,
            },
          ]
        : undefined,
    decisionReason: {
      type: 'workingDir',
      reason: 'Path is outside allowed working directories',
    },
  }
}

function buildProtectedWriteAsk(
  tool: Tool,
  reason: string,
): PermissionAskDecision {
  return {
    behavior: 'ask',
    message: `This ${tool.name} action ${reason} and requires approval.`,
    decisionReason: {
      type: 'other',
      reason,
    },
  }
}

function buildMcpServerRule(tool: Tool): string | null {
  if (!tool.mcpInfo) {
    return null
  }

  return `mcp__${normalizeNameForMCP(tool.mcpInfo.serverName)}`
}

function hasLaneMcpServerGrant(
  tool: Tool,
  toolPermissionContext: ToolPermissionContext,
): boolean {
  const serverRule = buildMcpServerRule(tool)
  if (!serverRule) {
    return false
  }

  return Object.values(toolPermissionContext.alwaysAllowRules).some(
    rules => rules?.includes(serverRule),
  )
}

function buildLaneMcpServerSuggestion(tool: Tool) {
  const serverRule = buildMcpServerRule(tool)
  if (!serverRule) {
    return []
  }

  return [
    {
      type: 'addRules' as const,
      destination: 'session' as const,
      behavior: 'allow' as const,
      rules: [{ toolName: serverRule }],
    },
  ]
}

function buildLaneMcpAsk(tool: Tool): PermissionAskDecision {
  return {
    behavior: 'ask',
    message: `This ${tool.name} action is an MCP tool awaiting first-use authorization and requires approval.`,
    decisionReason: {
      type: 'other',
      reason: 'Lane mode requires first-use MCP server authorization',
    },
    suggestions: buildLaneMcpServerSuggestion(tool),
  }
}

function getLaneMcpDecision(
  tool: Tool,
  input: Record<string, unknown>,
  toolPermissionContext: ToolPermissionContext,
): PermissionDecision | null {
  if (!tool.isMcp) {
    return null
  }

  if (hasLaneMcpServerGrant(tool, toolPermissionContext)) {
    return {
      behavior: 'allow',
      updatedInput: input,
      decisionReason: {
        type: 'mode',
        mode: 'lane',
      },
    }
  }

  return buildLaneMcpAsk(tool)
}

function getLaneNetworkReadDecision(
  tool: Tool,
  input: Record<string, unknown>,
): PermissionDecision | null {
  if (!LANE_LOW_RISK_NETWORK_READ_TOOLS.has(tool.name)) {
    return null
  }

  return {
    behavior: 'allow',
    updatedInput: input,
    decisionReason: {
      type: 'mode',
      mode: 'lane',
    },
  }
}

function getLaneFileLikeDecision(
  tool: Tool,
  input: Record<string, unknown>,
  toolPermissionContext: ToolPermissionContext,
): PermissionDecision | null {
  const isRead = isLaneReadLikeTool(tool)
  const isWrite = isLaneWriteLikeTool(tool)
  if (!isRead && !isWrite) {
    return null
  }

  const candidatePaths = getCandidatePaths(tool, input)
  if (candidatePaths.length === 0) {
    return {
      behavior: 'allow',
      updatedInput: getUpdatedInput(tool, input),
      decisionReason: {
        type: 'mode',
        mode: 'lane',
      },
    }
  }

  if (isRead) {
    const internalReadAllow = getInternalReadAllow(candidatePaths, input)
    if (internalReadAllow !== null) {
      return internalReadAllow
    }
  }

  if (isWrite) {
    if (isLaneDeleteOperation(input)) {
      return buildProtectedWriteAsk(tool, 'performs a deletion')
    }

    const internalEditAllow = getInternalEditAllow(candidatePaths, input)
    if (internalEditAllow !== null) {
      return internalEditAllow
    }

    if (candidatePaths.some(isLaneGitMetadataPath)) {
      return buildProtectedWriteAsk(tool, 'writes inside .git metadata')
    }

    if (
      candidatePaths.some(
        candidatePath =>
          isLaneSystemLevelPath(candidatePath) &&
          !isLaneDefaultAllowedDirectory(candidatePath),
      )
    ) {
      return buildProtectedWriteAsk(tool, 'writes to system-level files')
    }
  }

  if (shouldCheckWorkingDirectory(tool)) {
    const outsideDirectories = getLaneOutsideDirectories(
      candidatePaths,
      toolPermissionContext,
    )
    if (outsideDirectories.length > 0) {
      return buildOutsideWorkingDirAsk(tool, outsideDirectories)
    }
  }

  return {
    behavior: 'allow',
    updatedInput: getUpdatedInput(tool, input),
    decisionReason: {
      type: 'mode',
      mode: 'lane',
    },
  }
}

function getLaneToolBehaviorDecision(
  tool: Tool,
  input: Record<string, unknown>,
  toolPermissionContext: ToolPermissionContext,
): PermissionDecision | null {
  const networkReadDecision = getLaneNetworkReadDecision(tool, input)
  if (networkReadDecision !== null) {
    return networkReadDecision
  }

  const mcpDecision = getLaneMcpDecision(tool, input, toolPermissionContext)
  if (mcpDecision !== null) {
    return mcpDecision
  }

  return getLaneFileLikeDecision(tool, input, toolPermissionContext)
}

export function isLaneSystemLevelPath(path: string): boolean {
  const normalized = normalizeLanePath(path)

  if (SYSTEM_LEVEL_PREFIXES.some(prefix => isPathWithin(normalized, prefix))) {
    return true
  }

  if (USER_SYSTEM_LEVEL_EXACT_PATHS.includes(normalized)) {
    return true
  }

  return USER_SYSTEM_LEVEL_DIRECTORIES.some(prefix =>
    isPathWithin(normalized, prefix),
  )
}

export function isLaneGitMetadataPath(path: string): boolean {
  return normalizeLanePath(path).split('/').includes('.git')
}

export function getLaneOutsideDirectories(
  paths: string[],
  toolPermissionContext: ToolPermissionContext,
): string[] {
  const directories = [...new Set(paths.map(path => getDirectoryForPath(path)))]
  return directories.filter(
    directory =>
      !isLaneDefaultAllowedDirectory(directory) &&
      !pathInAllowedWorkingPath(directory, toolPermissionContext),
  )
}

export function getLaneModeDecision(
  tool: Tool,
  input: Record<string, unknown>,
  toolUseContext: ToolUseContext,
): PermissionDecision | null {
  const toolPermissionContext = toolUseContext.getAppState().toolPermissionContext
  if (toolPermissionContext.mode !== 'lane') {
    return null
  }

  return getLaneToolBehaviorDecision(tool, input, toolPermissionContext)
}

export function laneLowRiskNetworkReadDecisionForTest(
  tool: Tool,
  input: Record<string, unknown>,
): PermissionDecision | null {
  return getLaneNetworkReadDecision(tool, input)
}

export function laneMcpDecisionForTest(
  tool: Tool,
  input: Record<string, unknown>,
  toolPermissionContext: ToolPermissionContext,
): PermissionDecision | null {
  return getLaneMcpDecision(tool, input, toolPermissionContext)
}
