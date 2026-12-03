import readline from 'node:readline'
import { stat } from 'node:fs/promises'
import { extname, isAbsolute } from 'node:path'
import { z } from 'zod'
import { isPreviewImage, PREVIEW_EXTENSIONS, RpcError, SHOW_PREVIEW_TOOL, spaceIdOf, type Conversation, type PeerBinding, type RpcConnection } from '@conclave/protocol'
import { withMcpCore } from './mcp-core-connection'
import { peerToolsOverCore } from './mcp-peer-tools'
import { HISTORY_ARGUMENTS, HISTORY_TOOL_SPECS, historyToolsOverCore, type HistoryTools } from './mcp-history-tools'
import { TERMINAL_ARGUMENTS, TERMINAL_TOOL_SPECS, terminalToolsOverCore, type TerminalTools } from './mcp-terminal-tools'
import { workbenchViewToolsOverCore } from './mcp-workbench-view-tools'
import { workbenchViewPermission } from './workbench-view-permissions'

export type ToolOutcome = {
  text: string
  isError?: boolean
  image?: { data: string; mimeType: string }
}

// A tools-only MCP server over stdio, giving an agent Conclave's own tools: showing a file it wrote in
// the chat, terminals of its own in the app's panel, and, unless the user turned it off, reading their
// history in Conclave.
// Messages are newline-delimited JSON-RPC 2.0; stdout is the channel, so logs go to stderr.

const Message = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.unknown().optional()
})
const InitializeParams = z.object({ protocolVersion: z.string() })
const CallParams = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).optional() })
const PreviewArguments = z.object({ path: z.string().trim().min(1), title: z.string().trim().max(200).optional() })

// Tools and basic lifecycle are the same in every published MCP revision.
const FALLBACK_PROTOCOL_VERSION = '2025-06-18'

const PREVIEW_TOOL = {
  name: SHOW_PREVIEW_TOOL,
  title: '在对话里展示网页或图片',
  description:
    '把磁盘上的文件直接展示在用户的对话里：HTML 或 SVG 渲染成页面，用户能看到、能点；' +
    'PNG、JPEG、GIF、WebP 显示成图片，用户点开能放大。做完样稿、原型、图表，或截了图想让用户看时调用；中间产物不要调。' +
    '文件要已经写到磁盘上，用绝对路径。HTML 里可以用相对路径引用同目录的样式和图片；页面跟随用户的浅色/深色主题，不能访问网络。' +
    '要给用户看截图就用它，不要只在回复里写文件路径。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件的绝对路径：.html / .htm / .svg，或 .png / .jpg / .jpeg / .gif / .webp' },
      title: { type: 'string', description: '给用户看的标题，可选' }
    },
    required: ['path'],
    additionalProperties: false
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
} as const

export type McpTools = {
  peer?: ReturnType<typeof peerToolsOverCore>
  workbenchViews?: ReturnType<typeof workbenchViewToolsOverCore>
  planOnly?: boolean
  initialized?: () => Promise<void>
  // The client has its tools: an agent that loads the server alongside its session (OpenCode) can
  // offer them only from then on.
  listed?: () => Promise<void>
  // Checks the file may be shown (it exists, and is a page, an SVG or a picture); throws with the reason if not.
  preview: (path: string) => Promise<void>
  // Terminals of the conversation's own in the app's panel.
  terminal?: TerminalTools
  // The user's conversations and tasks, read-only; there unless turned off.
  history?: HistoryTools
}

export type McpResponse = {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string }
}

type McpResult = { content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>; isError: boolean }

function textResult(text: string, isError = false): McpResult {
  return { content: [{ type: 'text', text }], isError }
}

function outcomeResult(outcome: ToolOutcome): McpResult {
  return {
    content: [...(outcome.image ? [{ type: 'image' as const, data: outcome.image.data, mimeType: outcome.image.mimeType }] : []), { type: 'text', text: outcome.text }],
    isError: outcome.isError ?? false
  }
}

const describe = (error: unknown) => error instanceof RpcError && error.reason
  ? `${error.reason}: ${error.message}` : error instanceof Error ? error.message : String(error)

// What the model may call: the tool as listed, and what a call with its arguments does. Bad
// arguments are the model's to fix, so they come back as a tool error it can read.
type ToolEntry = { spec: object & { name: string }; run(args: Record<string, unknown>): Promise<McpResult> }

function toolTable({ preview, terminal, history, peer, workbenchViews, planOnly }: McpTools): ToolEntry[] {
  const entries: ToolEntry[] = [
    {
      spec: PREVIEW_TOOL,
      run: async (raw) => {
        const args = PreviewArguments.safeParse(raw)
        if (!args.success) return textResult('path 需要是文件的绝对路径。', true)
        try {
          await preview(args.data.path)
          return textResult(isPreviewImage(args.data.path)
            ? '已在对话里展示给用户。用户会在这一条下面看到这张图片。'
            : '已在对话里展示给用户，不用再截图。用户会在这一条下面看到页面。')
        } catch (error) {
          return textResult(`没能展示：${describe(error)}`, true)
        }
      }
    }
  ]
  const viewTools = (workbenchViews ?? []).filter(tool => !planOnly || tool.readOnly)
  for (const tool of [...(peer ?? []), ...viewTools]) {
    const spec = {
      name: tool.name, description: tool.description, inputSchema: z.toJSONSchema(tool.input, { io: 'input' }),
      ...('readOnly' in tool ? { annotations: { readOnlyHint: tool.readOnly } } : {})
    }
    entries.push({
      spec,
      run: async (raw) => {
        try {
          tool.input.parse(raw)
          return textResult(JSON.stringify(await tool.call(raw)))
        } catch (error) {
          return textResult(describe(error), true)
        }
      }
    })
  }
  if (terminal) {
    for (const { kind, ...spec } of TERMINAL_TOOL_SPECS) {
      if (planOnly && !spec.annotations.readOnlyHint) continue
      entries.push({
        spec,
        run: async (raw) => {
          const args = TERMINAL_ARGUMENTS[kind].safeParse(raw)
          if (!args.success) return textResult(`参数不对：${args.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, true)
          return outcomeResult(await terminal.call(kind, args.data))
        }
      })
    }
  }
  if (history) {
    for (const { kind, ...spec } of HISTORY_TOOL_SPECS) {
      entries.push({
        spec,
        run: async (raw) => {
          const args = HISTORY_ARGUMENTS[kind].safeParse(raw)
          if (!args.success) return textResult(`参数不对：${args.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, true)
          return outcomeResult(await history.call(kind, args.data))
        }
      })
    }
  }
  return entries
}

export function createMcpHandler(tools: McpTools) {
  const table = toolTable(tools)
  const specs = table.map((entry) => entry.spec)
  return async (line: string): Promise<McpResponse | null> => {
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }
    }
    const message = Message.safeParse(raw)
    if (!message.success) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request' } }
    }
    const { id, method, params } = message.data
    // Notifications (no id), such as notifications/initialized, need no answer.
    if (id === undefined) {
      return null
    }
    const reply = (result: unknown): McpResponse => ({ jsonrpc: '2.0', id, result })
    switch (method) {
      case 'initialize': {
        const requested = InitializeParams.safeParse(params)
        await tools.initialized?.()
        return reply({
          protocolVersion: requested.success ? requested.data.protocolVersion : FALLBACK_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'conclave', version: '0.0.0' }
        })
      }
      case 'ping':
        return reply({})
      case 'tools/list': {
        const listed = reply({ tools: specs })
        void tools.listed?.()
        return listed
      }
      case 'tools/call': {
        const call = CallParams.safeParse(params)
        const entry = call.success ? table.find((candidate) => candidate.spec.name === call.data.name) : undefined
        if (!call.success || !entry) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool` } }
        }
        return reply(await entry.run(call.data.arguments ?? {}))
      }
      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } }
    }
  }
}

// A file the agent wants shown: it exists, is a file, and is the kind the desktop renders.
export async function checkPreviewFile(path: string): Promise<void> {
  if (!isAbsolute(path)) throw new Error('要用绝对路径')
  const extension = extname(path).slice(1).toLowerCase()
  if (!PREVIEW_EXTENSIONS.has(extension)) throw new Error('只能展示 .html、.htm、.svg，或 .png、.jpg、.jpeg、.gif、.webp 图片')
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) throw new Error(`文件不存在：${path}`)
}

// A group chat member only talks: like a read-only workspace it gets no tool that acts.
export function conversationToolLimits(conversation: Pick<Conversation, 'workspaceReadOnly' | 'discussionId' | 'parentConversationId'>): { readOnly: boolean } {
  const member = Boolean(conversation.discussionId)
  return { readOnly: Boolean(conversation.workspaceReadOnly) || member }
}

// A server started for a conversation has the terminal tools, acting for that conversation alone;
// one without has the preview tool alone. `history` adds the tools that read the user's history.
// Each call connects anew, so a core restart between calls is harmless.
export async function serveMcp(home: string | undefined, conversationId?: string, planOnly = false, initialized?: () => Promise<void>, history = false, listed?: () => Promise<void>, peer?: PeerBinding): Promise<void> {
  const withCore = <T>(work: (rpc: RpcConnection) => Promise<T>) => withMcpCore(home, work)
  const scope = conversationId ? await withCore(async (rpc) => {
    const conversation = await rpc.call('conversations.get', { id: conversationId })
    const automated = Boolean(conversation.taskId || conversation.parentConversationId || conversation.discussionId || conversation.squadRunId || conversation.routineId)
    return {
      ...conversationToolLimits(conversation),
      automated,
      spaceId: spaceIdOf(conversation),
      workbenchPermission: workbenchViewPermission(conversation)
    }
  }) : null
  const boundPeer = peer && peer.conversationId === conversationId &&
    await withCore(rpc => rpc.call('peer.list', peer)).then(() => true, () => false)
  const handle = createMcpHandler({
    planOnly: planOnly || scope?.readOnly,
    initialized,
    ...(listed ? { listed } : {}),
    preview: checkPreviewFile,
    ...(boundPeer && peer ? { peer: peerToolsOverCore(withCore, peer) } : {}),
    ...(conversationId && scope && scope.workbenchPermission !== 'none' ? {
      workbenchViews: workbenchViewToolsOverCore(withCore, { conversationId, spaceId: scope.spaceId }, !planOnly && scope.workbenchPermission === 'write')
    } : {}),
    ...(conversationId ? {
      terminal: terminalToolsOverCore(withCore, conversationId)
    } : {}),
    ...(history && !scope?.automated ? { history: historyToolsOverCore(withCore, conversationId ?? null) } : {})
  })
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY })
  for await (const line of lines) {
    if (line.trim()) {
      const response = await handle(line)
      if (response) {
        process.stdout.write(`${JSON.stringify(response)}\n`)
      }
    }
  }
}
