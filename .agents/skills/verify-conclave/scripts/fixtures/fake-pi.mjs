#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

if (process.argv.includes('--version')) {
  console.log('1.3.0')
  process.exit(0)
}

const { servers } = JSON.parse(process.env.CONCLAVE_PI ?? '{}')
const models = [
  { id: 'local', provider: 'fixture', name: 'Fixture model', contextWindow: 128_000 },
  { id: 'alternate', provider: 'fixture', name: 'Alternate fixture model', contextWindow: 128_000 }
]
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

async function prompt(request) {
  const controller = new AbortController()
  active = controller
  reply(request, { disposition: 'started' })
  if (!existsSync(sessionFile)) sessionRow({ type: 'session', version: 3, id: sessionId, cwd: process.cwd() })
  const user = { role: 'user', content: [{ type: 'text', text: request.message }] }
  sessionRow({ id: randomUUID(), type: 'message', message: user })
  emit({ type: 'message_end', message: user })
  if (process.env.CONCLAVE_FIXTURE_TOOL_IMAGE) {
    const tool = { toolCallId: randomUUID(), toolName: 'mcp__playwright__screenshot' }
    emit({ type: 'tool_execution_start', ...tool, args: {} })
    const data = readFileSync(process.env.CONCLAVE_FIXTURE_TOOL_IMAGE).toString('base64')
    emit({ type: 'tool_execution_end', ...tool, result: { content: [{ type: 'image', mimeType: 'image/png', data }] }, isError: false })
  }
  const assistant = { role: 'assistant', provider: model.provider, model: model.id, content: [], stopReason: 'stop' }
  emit({ type: 'message_start', message: assistant })
  let text = ''
  try {
    for (const delta of ['Pi: ', request.message]) {
      if (controller.signal.aborted) break
      text += delta
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta } })
      // Give Core time to forward the increment before the final snapshot.
      await delay(75)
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
