import type { McpToolFilterRule } from '@conclave/protocol'

// Stands between an agent and one of the user's MCP servers for an agent that may only read (a group
// chat member): the tool list keeps only the tools the server marks read-only, and a call to any other
// is answered here without reaching the server. A tool with no annotations counts as one that acts.

type Message = Record<string, unknown>

// JSON-RPC ids are strings or numbers; 1 and '1' are different requests.
const key = (id: unknown) => `${typeof id}:${String(id)}`

const isObject = (value: unknown): value is Message => typeof value === 'object' && value !== null && !Array.isArray(value)

function readOnly(tool: unknown): boolean {
  return isObject(tool) && isObject(tool.annotations) && tool.annotations.readOnlyHint === true
}

export function permitsToolCall(rule: McpToolFilterRule, supplied: unknown): boolean {
  const args = supplied === undefined ? {} : supplied
  if (!isObject(args)) return false
  const constraints = rule.args ?? {}
  if (rule.strictArgs && Object.keys(args).some(key => !Object.hasOwn(constraints, key))) return false
  return Object.entries(constraints).every(([key, constraint]) => {
    if (!Object.hasOwn(args, key)) return constraint.allowOmitted
    const value = args[key]
    if (typeof value !== 'string' && typeof value !== 'boolean' && typeof value !== 'number') return false
    return (!constraint.allowedValues || constraint.allowedValues.includes(value)) && !constraint.forbiddenValues?.includes(value)
  })
}

export class ReadOnlyToolFilter {
  constructor(private readonly rules?: readonly McpToolFilterRule[]) {}

  private listed(tool: unknown): boolean {
    return this.rules ? isObject(tool) && this.rules.some(rule => rule.tool === tool.name) : readOnly(tool)
  }

  private readonly listing = new Set<string>()
  private readonly allowed = new Set<string>()

  // A message from the agent: passed on to the server, or answered straight back.
  fromAgent(message: Message): { forward: Message } | { reply: Message } {
    if (message.method === 'tools/list' && message.id !== undefined) this.listing.add(key(message.id))
    if (message.method === 'tools/call') {
      const name = isObject(message.params) ? message.params.name : undefined
      const args = isObject(message.params) ? message.params.arguments : undefined
      if (typeof name !== 'string' || !this.allowed.has(name) ||
          (this.rules && !this.rules.some(rule => rule.tool === name && permitsToolCall(rule, args)))) {
        return { reply: { jsonrpc: '2.0', id: message.id, error: { code: -32602, message: `这里只能用只读工具，${String(name)} 不在其中` } } }
      }
    }
    return { forward: message }
  }

  // A message from the server: a tool list answering the agent loses the tools that act.
  fromServer(message: Message): Message {
    if (message.method !== undefined || message.id === undefined || !this.listing.delete(key(message.id))) return message
    const result = message.result
    if (!isObject(result) || !Array.isArray(result.tools)) return message
    const tools = result.tools.filter(tool => this.listed(tool))
    for (const tool of result.tools) {
      const name = isObject(tool) ? tool.name : undefined
      if (typeof name !== 'string') continue
      if (this.listed(tool)) this.allowed.add(name)
      else this.allowed.delete(name)
    }
    return { ...message, result: { ...result, tools } }
  }
}
