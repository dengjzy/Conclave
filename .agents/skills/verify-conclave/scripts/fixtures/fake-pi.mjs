#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'

if (process.argv.includes('--version')) {
  console.log('1.3.0')
  process.exit(0)
}

const { servers, provider } = JSON.parse(process.env.CONCLAVE_PI ?? '{}')
const key = process.env.CONCLAVE_MODEL_PROVIDER_KEY
delete process.env.CONCLAVE_MODEL_PROVIDER_KEY
const models = provider
  ? provider.models.map((model) => ({ ...model, provider: provider.name }))
  : [{ id: 'local', provider: 'fixture', name: 'Local fixture model', contextWindow: 128_000 }]
let model = models[0]
let thinkingLevel = 'off'
let active = null
const sessionId = randomUUID()
const sessionArg = process.argv.indexOf('--session')
const root = path.join(homedir(), '.pi', 'agent', 'sessions', 'fixture')
const sessionFile = sessionArg >= 0 ? process.argv[sessionArg + 1] : path.join(root, `${sessionId}.jsonl`)

function sessionRow(row) {
  mkdirSync(path.dirname(sessionFile), { recursive: true })
  appendFileSync(sessionFile, JSON.stringify({ timestamp: new Date().toISOString(), ...row }) + '\n')
}

const mcp = []
for (const server of Object.values(servers ?? {})) {
  if (!server.command || !server.args.includes('--ready-on-list')) continue
  const child = spawn(server.command, server.args, {
    env: { ...process.env, ...server.env },
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const send = (frame) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (JSON.parse(line).id !== 1) return
    send({ method: 'notifications/initialized' })
    send({ id: 2, method: 'tools/list', params: {} })
  })
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fixture-pi', version: '1' } } })
  mcp.push(child)
}

const emit = (frame) => console.log(JSON.stringify(frame))
const reply = (request, data) => emit({ id: request.id, type: 'response', command: request.type, success: true, data })

async function* completion(prompt, signal) {
  if (!provider) {
    yield 'Local Pi: '
    yield prompt
    return
  }
  const response = await fetch(provider.baseUrl + '/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: model.id, messages: [{ role: 'user', content: prompt }], stream: true }),
    signal
  })
  if (!response.ok) throw new Error(`fixture completion returned ${response.status}`)
  let buffer = ''
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      if (!line.startsWith('data: ') || line === 'data: [DONE]') continue
      const text = JSON.parse(line.slice(6)).choices?.[0]?.delta?.content
      if (text) yield text
    }
  }
}

async function prompt(request) {
  const controller = new AbortController()
  active = controller
  reply(request, { disposition: 'started' })
  if (!existsSync(sessionFile)) sessionRow({ type: 'session', version: 3, id: sessionId, cwd: process.cwd() })
  const user = { role: 'user', content: [{ type: 'text', text: request.message }] }
  sessionRow({ id: randomUUID(), type: 'message', message: user })
  emit({ type: 'message_end', message: user })
  const assistant = { role: 'assistant', provider: model.provider, model: model.id, content: [], stopReason: 'stop' }
  emit({ type: 'message_start', message: assistant })
  let text = ''
  try {
    for await (const delta of completion(request.message, controller.signal)) {
      text += delta
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta } })
    }
  } catch (error) {
    assistant.stopReason = 'error'
    assistant.errorMessage = error.message
  }
  assistant.content = [{ type: 'text', text }]
  sessionRow({ id: randomUUID(), type: 'message', message: assistant })
  emit({ type: 'message_end', message: assistant })
  emit({ type: 'agent_settled' })
  active = null
}

createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  const request = JSON.parse(line)
  switch (request.type) {
    case 'get_state': {
      const messageCount = existsSync(sessionFile) ? readFileSync(sessionFile, 'utf8').split('\n').filter((row) => row.includes('"type":"message"')).length : 0
      reply(request, { model, thinkingLevel, sessionFile, messageCount })
      break
    }
    case 'get_available_models': reply(request, { models }); break
    case 'get_commands': reply(request, { commands: [] }); break
    case 'set_model': {
      const selected = models.find((item) => item.provider === request.provider && item.id === request.modelId)
      if (selected) { model = selected; reply(request, model) }
      else emit({ id: request.id, type: 'response', command: request.type, success: false, error: 'Unknown fixture model' })
      break
    }
    case 'set_thinking_level': thinkingLevel = request.level; reply(request); break
    case 'prompt':
      if (request.message.startsWith('/conclave-mode')) reply(request, { disposition: 'handled' })
      else void prompt(request)
      break
    case 'abort': active?.abort(); reply(request); break
    default: reply(request)
  }
}).on('close', () => {
  for (const child of mcp) child.kill()
})
