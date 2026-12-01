import type { McpToolFilterRule, WorkflowMcpBinding } from '@conclave/protocol'
import { withMcpCore } from './mcp-core-connection'
import { spawn } from 'node:child_process'
import { nodeCommand, nodeUrl, headers } from './node-transport'
import readline from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { conclavePaths, planLaunch } from '@conclave/protocol/node'
import { CredentialStore } from './credential-store'
import { McpHttpSession } from './mcp-http'
import { ReadOnlyToolFilter } from './mcp-read-only-filter'
import { McpServerStore, type ResolvedMcpServer } from './mcp-servers'
import { PROVIDER_KEY_ENV, PROVIDER_MARK_ENV } from './provider-launch'

// What an agent starts in place of one of the user's MCP servers (mcp-main --run): it reads the
// server and its secrets from Conclave's files, so neither the agent's configuration, its command line
// nor Conclave's logs ever hold them. A command is started with its env added and the agent's stdio
// handed straight to it; an address is reached over HTTP, this process carrying the messages.
// readOnly: the agent sees and calls only the server's read-only tools (see ReadOnlyToolFilter), so
// this process carries a command's messages too.
export async function runUserMcp(home: string, name: string, readOnly = false, rules?: readonly McpToolFilterRule[], authorize?: () => Promise<void>): Promise<void> {
  const paths = conclavePaths(home)
  const credentials = new CredentialStore(paths.credentials)
  await credentials.load()
  const store = new McpServerStore(paths.mcpServers, credentials)
  await store.load()
  const server = store.resolve(name)
  if (!server) throw new Error(`Conclave 里没有名为 ${name} 的 MCP 服务器`)
  const filter = guardedFilter(readOnly ? new ReadOnlyToolFilter(rules) : null, authorize)
  if (server.transport.type === 'stdio') await runCommand(server.transport, filter)
  else await bridge(server.transport, filter)
}

type AgentMessage = Record<string,unknown>
type Pass = {forward:AgentMessage} | {reply:AgentMessage}
type McpFilter = {fromAgent(message:AgentMessage): Pass | Promise<Pass>; fromServer(message:AgentMessage):AgentMessage}

function guardedFilter(filter: ReadOnlyToolFilter | null, authorize?: () => Promise<void>): McpFilter | null {
  if (!authorize) return filter
  return {
    async fromAgent(message) {
      if (message.method === 'tools/call') {
        try { await authorize() } catch {
          return {reply:{jsonrpc:'2.0',id:message.id,error:{code:-32602,message:'workflow-mcp-inactive'}}}
        }
      }
      return filter?.fromAgent(message) ?? {forward:message}
    },
    fromServer(message) { return filter?.fromServer(message) ?? message }
  }
}

async function boundConfig<T>(resolve: () => Promise<T>) {
  const config = await resolve()
  const signature = JSON.stringify(config)
  return {config, authorize: async () => {
    if (JSON.stringify(await resolve()) !== signature) throw new Error('workflow-mcp-configuration-changed')
  }}
}

export async function runResourceMcp(home: string, id: string, binding: WorkflowMcpBinding, readOnly: boolean): Promise<void> {
  const {config,authorize} = await boundConfig(() => withMcpCore(home,rpc => rpc.call('resources.resolveMcp',{id,...binding})))
  const {resource,node} = config
  const connector = resource.connector
  if (!connector) throw new Error('resource-connector-missing')
  const restricted = readOnly || config.readOnly
  const filter = guardedFilter(restricted ? new ReadOnlyToolFilter(connector.readOnlyRules) : null,authorize)
  if (connector.mcpStdio) {
    const { command, args, envKeys } = connector.mcpStdio
    const launch = nodeCommand(node, [command, ...args])
    const cleanEnv = serverEnv(process.env)
    const env = Object.fromEntries(envKeys.flatMap(key => cleanEnv[key] === undefined ? [] : [[key, cleanEnv[key]]]))
    return runCommand({ type: 'stdio', command: launch.command, args: launch.args, cwd: launch.cwd ?? null, env }, filter)
  }
  if (connector.mcpHttpUrl) return bridge({ type: 'http', url: connector.mcpHttpUrl, headers: {} }, filter)
  if (connector.mcpServerName) return runUserMcp(home, connector.mcpServerName, restricted, connector.readOnlyRules,authorize)
  throw new Error('resource-mcp-unavailable')
}

export async function runNodeMcp(home: string, nodeId: string, serviceId: string, binding: WorkflowMcpBinding, readOnly: boolean): Promise<void> {
  const paths = conclavePaths(home)
  const {config,authorize} = await boundConfig(() => withMcpCore(home,rpc => rpc.call('nodes.resolveMcp',{id:nodeId,...binding})))
  const {node} = config
  const service = node.mcpServices.find(s => s.id === serviceId)
  if (!service) throw new Error('node-service-not-found')
  const filter = guardedFilter(readOnly || config.readOnly ? new ReadOnlyToolFilter(service.readOnlyRules) : null,authorize)
  if (service.stdioCommand) {
    const launch = nodeCommand(node,service.stdioCommand)
    return runCommand({type:'stdio',command:launch.command,args:launch.args,cwd:launch.cwd ?? null,env:{}},filter)
  }
  if (!service.httpPath || node.transport.kind !== 'http') throw new Error('node-service-needs-http-transport')
  const credentials = new CredentialStore(paths.credentials)
  await credentials.load()
  return bridge({type:'http',url:nodeUrl(node,service.httpPath).href,
    headers:headers(node,key => credentials.get('node',key)?.payload.token)},filter)
}

const writeLine = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`)

// One line from the agent as a message, or null for one that is not a JSON-RPC message.
function agentMessage(line: string): Record<string, unknown> | null {
  let message: unknown
  try {
    message = JSON.parse(line)
  } catch {
    console.error('conclave mcp: 收到的不是 JSON-RPC 消息，已忽略')
    return null
  }
  return message && typeof message === 'object' && !Array.isArray(message) ? Object.fromEntries(Object.entries(message)) : null
}

// What the user's server starts with of this launcher's environment. ELECTRON_RUN_AS_NODE is set
// where the launcher runs as Conclave's bundled Node, which the server is not. An agent on a model
// provider passes its environment on, the provider's key with it, which the server is not given;
// nor where ZCode's file with the key is (zcode-provider.ts).
export function serverEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { ELECTRON_RUN_AS_NODE: _ours, ...rest } = env
  if (!rest[PROVIDER_MARK_ENV]) return rest
  const {
    [PROVIDER_KEY_ENV]: _key, [PROVIDER_MARK_ENV]: _mark, ANTHROPIC_AUTH_TOKEN: _token, ANTHROPIC_API_KEY: _apiKey,
    ZCODE_DATA_BASE_DIR: _data, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: _providers, ZCODE_CLI_CREDENTIALS_FILE: _credentials,
    ...clean
  } = rest
  return clean
}

function runCommand(transport: Extract<ResolvedMcpServer['transport'], { type: 'stdio' }>, filter: McpFilter | null): Promise<void> {
  const env = serverEnv(process.env)
  const cwd = transport.cwd ?? process.cwd()
  const launch = planLaunch(transport.command, transport.args, cwd, { ...env, ...transport.env })
  const child = spawn(launch.file, launch.args, { cwd, env: launch.env, stdio: filter ? ['pipe', 'pipe', 'inherit'] : 'inherit', windowsHide: true })
  if (filter && child.stdin && child.stdout) {
    relay(child.stdin, child.stdout, filter)
    // Once the server is gone and its last words passed on, so is this end: the agent sees it exit.
    child.on('close', () => process.stdin.destroy())
  }
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => child.kill(signal))
  return new Promise((resolve, reject) => {
    child.on('error', (error) => reject(new Error(`启动不了 ${transport.command}：${error.message}`)))
    child.on('exit', (code, signal) => {
      process.exitCode = code ?? (signal ? 1 : 0)
      resolve()
    })
  })
}

// Carries a command's messages line by line through the filter. Anything that is not one message (a
// batch, a stray line) does not reach the server, so nothing gets past the filter that way.
function relay(input: Writable, output: Readable, filter: McpFilter): void {
  output.on('error', () => {})
  input.on('error', () => {})
  void (async () => {
    for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
      if (!line.trim()) continue
      const message = agentMessage(line)
      if (!message) continue
      const passed = await filter.fromAgent(message)
      if ('reply' in passed) writeLine(passed.reply)
      else input.write(`${JSON.stringify(passed.forward)}\n`)
    }
    input.end()
  })()
  void (async () => {
    for await (const line of readline.createInterface({ input: output, crlfDelay: Infinity })) {
      if (!line.trim()) continue
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        process.stdout.write(`${line}\n`)
        continue
      }
      writeLine(message && typeof message === 'object' && !Array.isArray(message) ? filter.fromServer(Object.fromEntries(Object.entries(message))) : message)
    }
  })()
}

// The agent's side is newline-delimited JSON-RPC on stdio, as for any command; each message goes
// out as a request of its own, so a slow tool call holds up nothing else.
async function bridge(transport: Extract<ResolvedMcpServer['transport'], { type: 'http' }>, filter: McpFilter | null): Promise<void> {
  const session = new McpHttpSession(transport.url, transport.headers)
  const write = (message: Record<string, unknown>) => writeLine(filter ? filter.fromServer(message) : message)
  const inFlight = new Set<Promise<void>>()
  for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim()) continue
    const message = agentMessage(line)
    if (!message) continue
    const passed = filter ? await filter.fromAgent(message) : { forward: message }
    if ('reply' in passed) {
      writeLine(passed.reply)
      continue
    }
    const sent = session.send(passed.forward, write).catch((error: unknown) => {
      console.error(`conclave mcp: ${error instanceof Error ? error.message : String(error)}`)
    })
    inFlight.add(sent)
    void sent.finally(() => inFlight.delete(sent))
  }
  await Promise.all(inFlight)
  await session.close()
}
