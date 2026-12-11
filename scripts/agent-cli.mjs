import { randomUUID } from 'node:crypto'
import { connectLocalCore, readLocalCore } from './local-core-rpc.mjs'

const WAIT_FLAGS = ['stream', 'progress', 'timeout']
const LAUNCH_FLAGS = ['node', 'dir', 'mode', 'model', 'effort']
const COMMAND_FLAGS = new Map([
  ['agents', ['node', 'refresh', 'all-nodes']],
  ['ls', ['node', 'all']],
  ['ask', ['agent', ...LAUNCH_FLAGS, 'no-wait', ...WAIT_FLAGS]],
  ['send', ['no-wait', ...WAIT_FLAGS]],
  ['read', ['limit']],
  ['handoff', ['to', ...LAUNCH_FLAGS, 'stop', 'no-wait', ...WAIT_FLAGS]],
  ['wait', WAIT_FLAGS],
  ['stop', []]
])
const SWITCHES = new Set(['json', 'refresh', 'all', 'all-nodes', 'no-wait', 'stream', 'progress', 'stop'])
const MODES = new Set(['readOnly', 'plan', 'ask', 'autoEdit', 'bypass'])
const TERMINAL_TURNS = new Set(['completed', 'failed', 'interrupted'])
const PENDING_INITIAL_PHASES = new Set(['accepted', 'starting', 'sending'])
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const AGENT_COLUMNS = 'AGENT\tINSTALLED\tREADY\tVERSION'
const DEFAULT_TIMEOUT = 180
const MAX_TIMER = 2 ** 31 - 1

export function parseAgentCliArgs(argv) {
  const [command, ...tokens] = argv
  const flags = COMMAND_FLAGS.get(command)
  if (!flags) throw new Error(`Unknown agent command: ${command ?? '(missing)'}.`)
  const args = { positionals: [] }
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token === '--') {
      args.positionals.push(...tokens.slice(index + 1))
      break
    }
    if (!token.startsWith('-') || token === '-') {
      args.positionals.push(token)
      continue
    }
    const equals = token.indexOf('=')
    const flag = equals === -1 ? token.slice(2) : token.slice(2, equals)
    if (token.startsWith('--') && flag === 'provider') throw new Error('--provider has been retired. Configure the agent natively.')
    if (!token.startsWith('--') || (flag !== 'json' && !flags.includes(flag))) {
      throw new Error(`Unknown option for ${command}: ${token}.`)
    }
    if (SWITCHES.has(flag)) {
      if (equals !== -1) throw new Error(`--${flag} does not take a value.`)
      args[flag === 'no-wait' ? 'noWait' : flag] = true
      continue
    }
    const value = equals === -1 ? tokens[++index] : token.slice(equals + 1)
    if (!value?.trim() || (equals === -1 && value.startsWith('--'))) {
      throw new Error(`--${flag} requires a value.`)
    }
    if (flag === 'dir') (args.dir ??= []).push(value)
    else args[flag] = value
  }

  if (command === 'ask' && !args.agent) throw new Error('ask requires --agent.')
  if (command === 'handoff' && !args.to) throw new Error('handoff requires --to.')
  if (['send', 'read', 'handoff', 'wait', 'stop'].includes(command) && (!args.positionals[0]?.trim() || args.positionals[0] === '-')) {
    throw new Error(`${command} requires a conversation ID.`)
  }
  const maxPositionals = ['agents', 'ls'].includes(command) ? 0 : ['read', 'wait', 'stop'].includes(command) ? 1 : Infinity
  if (args.positionals.length > maxPositionals) throw new Error(`Unexpected positional arguments for ${command}.`)
  if (args.mode && !MODES.has(args.mode)) throw new Error(`Invalid --mode: ${args.mode}. Choose ${[...MODES].join(', ')}.`)
  if (args.timeout !== undefined) {
    args.timeout = Number(args.timeout)
    if (!(args.timeout > 0 && args.timeout * 1000 <= MAX_TIMER)) throw new Error('--timeout requires a positive number of seconds within the timer range.')
  }
  if (args.limit !== undefined) {
    args.limit = Number(args.limit)
    if (!Number.isSafeInteger(args.limit) || args.limit <= 0) throw new Error('--limit requires a positive integer.')
  }
  return { command, args }
}

async function promptText(words, stdin) {
  let text = words.join(' ')
  if ((!words.length && !stdin.isTTY) || (words.length === 1 && words[0] === '-')) {
    const chunks = []
    for await (const chunk of stdin) chunks.push(Buffer.from(chunk))
    text = Buffer.concat(chunks).toString('utf8')
  }
  if (!text.trim()) throw new Error('Provide a message as an argument or on stdin.')
  return text.trim()
}

function launchOptions(args) {
  return {
    nodeId: args.node,
    projectPaths: args.dir,
    permissionMode: args.mode === 'autoEdit' ? 'acceptEdits' : args.mode,
    model: args.model,
    effort: args.effort,
    // Match Web conversations so a running child Line can still switch to bypass from the UI
    // while starting in the requested or agent-default mode.
    allowBypass: true,
    ...(args.mode === 'bypass' ? { clientBypass: true } : {})
  }
}

function initialMessageFailure(conversation, ref) {
  const initial = conversation.initialMessage
  if (ref && initial?.ref && initial.ref !== ref) return
  if (initial?.phase === 'failed' || initial?.phase === 'uncertain') {
    return new Error(initial.error || `Initial message delivery ${initial.phase}.`)
  }
}

function itemKey(item) {
  return JSON.stringify([item.stageId ?? '', item.itemId ?? item.id])
}

function terminalTurn(item) {
  return item.kind === 'turn' && TERMINAL_TURNS.has(item.state)
}

function isStarting(conversation) {
  return conversation.starting || PENDING_INITIAL_PHASES.has(conversation.initialMessage?.phase)
}

function progressWriter(stderr) {
  let previous
  return conversation => {
    const state = conversation.chat?.turn === 'running' ? 'running' : isStarting(conversation) ? 'starting' : undefined
    const doing = conversation.chat?.doing
    const detail = [doing?.tool, doing?.title].map(value => value?.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' — ')
    const line = state && `[conclave] ${state}${detail ? `: ${detail}` : ''}\n`
    if (line && line !== previous) stderr.write(line)
    previous = line
  }
}

function watchTurn(id, { initial, ref, history = [], handoffAgent, current, stream, progress, remaining }) {
  const done = Promise.withResolvers()
  const oldItems = new Set(history.map(itemKey))
  const oldStages = new Set(history.map(item => item.stageId).filter(Boolean))
  const knownItems = new Map(history.map(item => [item.id, item]))
  const itemText = new Map()
  let running = current?.chat?.turn === 'running'
  let streamed = false

  function write(append) {
    if (stream && append) {
      stream(append)
      streamed = true
    }
  }

  function items(updates) {
    for (const item of updates ?? []) {
      knownItems.set(item.id, item)
      if (handoffAgent && oldStages.has(item.stageId)) continue
      const key = itemKey(item)
      if (oldItems.has(key)) continue
      if (terminalTurn(item)) {
        done.resolve(item.state)
      }
      if (stream && item.kind === 'assistant') {
        const previous = itemText.get(key) ?? ''
        if (item.text.startsWith(previous)) {
          write(item.text.slice(previous.length))
          itemText.set(key, item.text)
        }
      }
    }
  }

  function conversationChanged(conversation, receipt = false) {
    if (conversation.id !== id || (handoffAgent && handoffAgent !== conversation.agent)) return
    if (!receipt) progress?.(conversation)
    const failure = initial && initialMessageFailure(conversation, ref)
    if (failure) return done.resolve(failure)
    const phase = initial && conversation.initialMessage?.phase
    // Core publishes idle during startup and can repeat an acceptance receipt after a remote turn starts.
    if (phase === 'accepted' || phase === 'starting') return
    if (conversation.chat?.turn === 'running') running = true
    if (running && !receipt && !isStarting(conversation) && (conversation.chat?.turn === 'idle' || (current && !conversation.chat))) {
      done.resolve('completed')
    }
  }

  function notify(method, params) {
    if (method === 'conversations.changed') return conversationChanged(params.conversation)
    if (params?.conversationId !== id) return
    if (method === 'conversations.chatItems' || method === 'conversations.chatReplay') {
      items(params.items)
    } else if (method === 'conversations.chatDelta' && stream) {
      const known = knownItems.get(params.itemId)
      const stageId = params.stageId ?? known?.stageId
      if (handoffAgent && oldStages.has(stageId)) return
      if (known?.stageId === stageId && known?.kind === 'reasoning') return
      const key = itemKey({ ...params, stageId })
      if (oldItems.has(key)) return
      write(params.append)
      itemText.set(key, (itemText.get(key) ?? '') + params.append)
    }
  }

  return {
    notify,
    receipt: conversation => conversationChanged(conversation, true),
    replay: page => items(page.items),
    get streamed() { return streamed },
    async wait() {
      const timer = setTimeout(() => done.resolve(new Error(`Timed out waiting for conversation ${id}.`)), remaining())
      try {
        const status = await done.promise
        if (status instanceof Error) throw status
        return status
      } finally {
        clearTimeout(timer)
      }
    }
  }
}

function printConversation(io, args, conversation, status, { messages = [], reply = '', streamed = false } = {}) {
  const result = { conversationId: conversation.id, nodeId: conversation.nodeId ?? args.node ?? 'local', agent: conversation.agent ?? args.agent ?? args.to, status, reply, messages }
  if (args.json) io.stdout.write(`${JSON.stringify(result)}\n`)
  else {
    io.stderr.write(`[conclave] conversation: ${conversation.id}\n`)
    if (!streamed && reply) io.stdout.write(`${reply}\n`)
  }
}

function readPeerTargets(value) {
  if (!value) return null
  const message = 'CONCLAVE_PEER_TARGETS must be a JSON array of targets with string nodeId and agent fields.'
  let targets
  try {
    targets = JSON.parse(value)
  } catch (cause) {
    throw new Error(message, { cause })
  }
  if (!Array.isArray(targets) || !targets.every(target => typeof target?.nodeId === 'string' && typeof target?.agent === 'string')) {
    throw new Error(message)
  }
  return targets
}

function peerTargetAllowed(allowlist, nodeId, agent) {
  return allowlist === null || allowlist.some(target => target.nodeId === nodeId && target.agent === agent)
}

function assertTargetAllowed(allowlist, nodeId, agent) {
  if (peerTargetAllowed(allowlist, nodeId, agent)) return
  const allowed = allowlist.map(target => `${target.nodeId}:${target.agent}`).join(', ') || '(none)'
  throw new Error(`Peer CLI target ${nodeId}:${agent} is not allowed. Allowed targets: ${allowed}.`)
}

function filterAgentEnvironment(environment, nodeId, allowlist) {
  if (allowlist === null) return environment
  return { ...environment, checks: environment.checks.filter(check => peerTargetAllowed(allowlist, nodeId, check.tool)) }
}

function agentRows(environment, nodeId) {
  return environment.checks.filter(check => check.tool !== 'git').map(check => {
    const installed = check.status !== 'missing'
    let ready = check.problem ?? 'unknown'
    if (!installed || check.status === 'ok' && check.signedIn === false) ready = check.problem ?? 'no'
    if (check.status === 'ok' && check.signedIn === true) ready = check.problem ?? 'yes'
    const columns = [check.tool, installed ? 'yes' : 'no', ready, check.version ?? '']
    if (nodeId) columns.unshift(nodeId)
    return columns.join('\t')
  })
}

async function allAgentEnvironments(request, local, allowlist) {
  const [environment, nodes] = await Promise.all([local, request('nodes.list', {})])
  const localLabel = nodes.find(node => node.id === 'local')?.label ?? 'Local'
  const remote = await Promise.all(nodes.filter(node => node.status === 'online' && node.transport?.kind === 'core').map(async node => {
    const inspection = await request('nodes.inspect', { id: node.id }, 60_000).catch(() => null)
    const environment = inspection?.core?.environment
    if (environment) return { nodeId: node.id, label: node.label, environment: filterAgentEnvironment(environment, node.id, allowlist) }
  }))
  return [{ nodeId: 'local', label: localLabel, environment: filterAgentEnvironment(environment, 'local', allowlist) }, ...remote.filter(Boolean)]
}

async function peerOrigin(callerId, request) {
  if (!CONVERSATION_ID.test(callerId ?? '')) return
  const caller = await request('conversations.get', { id: callerId }).catch(() => null)
  return {
    source: 'conclave://line',
    externalId: callerId,
    ...(caller?.title ? { label: caller.title.slice(0, 300) } : {}),
    ...(caller?.nodeId && caller.nodeId.length <= 120 ? { nodeId: caller.nodeId } : {})
  }
}

async function connectConfiguredCore(home, notify) {
  return connectLocalCore(await readLocalCore(home), notify)
}

export async function runAgentCli(home, command, input, io = {}) {
  const args = Array.isArray(input) ? parseAgentCliArgs([command, ...input]).args : input
  const { stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, env = process.env, connect = connectConfiguredCore } = io
  const [id, ...rest] = args.positionals
  const allowlist = ['agents', 'ask', 'handoff'].includes(command) ? readPeerTargets(env.CONCLAVE_PEER_TARGETS) : null
  if (command === 'ask') assertTargetAllowed(allowlist, args.node ?? 'local', args.agent)
  const timed = ['ask', 'send', 'handoff', 'wait'].includes(command)
  const text = command === 'ask' ? await promptText(args.positionals, stdin) : command === 'send' ? await promptText(rest, stdin) : undefined
  const output = (value, display) => stdout.write(`${args.json ? JSON.stringify(value) : display}\n`)
  let notify = () => {}
  const rpc = await connect(home, (method, params) => notify(method, params))
  const deadline = performance.now() + 1000 * (args.timeout ?? DEFAULT_TIMEOUT)
  const remaining = () => Math.max(1, Math.ceil(deadline - performance.now()))
  const request = (method, params, timeout) => rpc.request(method, params, timeout ?? (timed ? remaining() : undefined))
  const stream = args.stream && !args.json && !args.noWait ? append => stdout.write(append) : undefined
  const progress = args.progress ? progressWriter(stderr) : undefined

  async function reply(turn, conversation, previousCount = 0) {
    if (args.noWait) return printConversation({ stdout, stderr }, args, conversation, 'submitted')
    const status = turn ? await turn.wait() : 'idle'
    const messages = await request('conversations.messages', { id: conversation.id })
    const latest = messages.slice(previousCount).findLast(message => message.role === 'assistant')?.text ?? ''
    printConversation({ stdout, stderr }, args, conversation, status, { messages, reply: latest, streamed: turn?.streamed })
  }

  try {
    switch (command) {
      case 'agents': {
        const { 'all-nodes': allNodes } = args
        const localEnvironment = () => request('system.environment', { refresh: Boolean(args.refresh) }, 60_000)
        if (allNodes) {
          const nodes = await allAgentEnvironments(request, localEnvironment(), allowlist)
          output({ nodes }, args.json ? '' : [`NODE\t${AGENT_COLUMNS}`, ...nodes.flatMap(node => agentRows(node.environment, node.nodeId))].join('\n'))
          break
        }
        const nodeId = args.node ?? 'local'
        const environment = nodeId === 'local'
          ? await localEnvironment()
          : (await request('nodes.inspect', { id: nodeId }, 60_000)).core?.environment
        if (!environment) throw new Error(`Agent environment is unavailable on node ${args.node}.`)
        const filtered = filterAgentEnvironment(environment, nodeId, allowlist)
        output(filtered, args.json ? '' : [AGENT_COLUMNS, ...agentRows(filtered)].join('\n'))
        break
      }
      case 'ls': {
        const rows = (await request('conversations.list', args.node ? { nodeId: args.node } : {}))
          .filter(conversation => args.all || conversation.archivedAt == null)
        if (rows.length || args.json) output(rows, rows.map(conversation => [
          conversation.id, conversation.nodeId ?? 'local', conversation.agent, conversation.chat?.turn ?? 'idle',
          conversation.title.replace(/\s+/g, ' ')
        ].join('\t')).join('\n'))
        break
      }
      case 'ask': {
        const options = launchOptions(args)
        const projectPaths = options.projectPaths ?? (!args.node || args.node === 'local' ? [process.cwd()] : [])
        const origin = await peerOrigin(env.CONCLAVE_CONVERSATION_ID, request)
        const conversation = await request('conversations.create', { ...options, agent: args.agent, projectPaths, deferStart: true, ...(origin ? { origin } : {}) })
        const target = { id: conversation.id }
        const page = await request('conversations.watchChat', target)
        const ref = randomUUID()
        const turn = watchTurn(target.id, { initial: true, ref, history: page.items, stream, progress, remaining })
        notify = turn.notify
        const started = await request('conversations.submit', { ...target, text, ref })
        const failure = initialMessageFailure(started, ref)
        if (failure) throw failure
        turn.receipt(started)
        await reply(turn, started)
        break
      }
      case 'send': {
        const target = { id }
        if (progress) {
          notify = (method, params) => {
            if (method === 'conversations.changed' && params.conversation.id === id) progress(params.conversation)
          }
        }
        let conversation = await request('conversations.get', target)
        if (!conversation.sessionId) conversation = await request('conversations.continue', target)
        const page = await request('conversations.watchChat', target)
        const previous = await request('conversations.messages', target)
        const turn = watchTurn(id, { history: page.items, stream, progress, remaining })
        notify = turn.notify
        await request('conversations.send', { ...target, text, ref: randomUUID() })
        await reply(turn, conversation, previous.length)
        break
      }
      case 'wait': {
        const target = { id }
        const conversation = await request('conversations.get', target)
        const active = isStarting(conversation) || conversation.chat?.turn === 'running'
        const events = []
        const terminalUpdates = new Set()
        notify = (method, params) => {
          if (params?.conversationId === id || (method === 'conversations.changed' && params.conversation.id === id)) {
            events.push([method, params])
            if (method === 'conversations.chatItems') {
              for (const item of params.items.filter(terminalTurn)) terminalUpdates.add(itemKey(item))
            }
          }
        }
        const page = await request('conversations.watchChat', target)
        if (!active) {
          await reply(null, conversation)
          break
        }
        // A turn ending during watch can appear in both its page and live updates.
        const historyEnd = page.items.findLastIndex(item => terminalTurn(item) && !terminalUpdates.has(itemKey(item))) + 1
        const turn = watchTurn(id, {
          initial: PENDING_INITIAL_PHASES.has(conversation.initialMessage?.phase),
          current: conversation, history: page.items.slice(0, historyEnd), stream, progress, remaining
        })
        notify = turn.notify
        turn.replay({ items: page.items.slice(historyEnd) })
        for (const event of events) notify(...event)
        await reply(turn, conversation)
        break
      }
      case 'read': {
        const messages = (await request('conversations.messages', { id })).slice(-(args.limit ?? 20))
        if (messages.length || args.json) output(messages, messages.map(message => `${message.role}: ${message.text}`).join('\n\n'))
        break
      }
      case 'handoff': {
        const target = { id }
        if (allowlist !== null) {
          const nodeId = args.node ?? (await request('conversations.get', target)).nodeId ?? 'local'
          assertTargetAllowed(allowlist, nodeId, args.to)
        }
        const params = { ...target, ...launchOptions(args), agent: args.to, stopRunning: Boolean(args.stop), note: rest.join(' ') }
        const page = args.noWait ? undefined : await request('conversations.watchChat', target)
        const previous = args.noWait ? [] : await request('conversations.messages', target)
        const events = []
        notify = (method, params) => {
          if (params?.conversationId === id || (method === 'conversations.changed' && params.conversation.agent === args.to)) {
            events.push([method, params])
          }
        }
        const conversation = await request('conversations.handoff', params)
        const same = conversation.id === id
        const turn = watchTurn(conversation.id, {
          initial: !same, history: same ? page?.items : [], handoffAgent: same ? args.to : undefined, stream, progress, remaining
        })
        notify = turn.notify
        for (const event of events) notify(...event)
        turn.receipt(conversation)
        if (!same && !args.noWait) turn.replay(await request('conversations.watchChat', { id: conversation.id }))
        await reply(turn, conversation, same ? previous.length : 0)
        break
      }
      case 'stop': {
        const conversation = await request('conversations.stop', { id })
        output(conversation, `[conclave] stopped: ${conversation.id}`)
        break
      }
      default:
        throw new Error(`Unknown agent command: ${command}.`)
    }
  } finally {
    rpc.close()
  }
}
