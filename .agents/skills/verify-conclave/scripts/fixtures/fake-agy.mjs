#!/usr/bin/env node
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'

const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('agy 1.5.6'); process.exit(0) }
if (args.includes('--help')) {
  console.log(args.includes('acp') ? '  --include-default-customizations  Include defaults' : '  acp   Start ACP')
  process.exit(0)
}
const catalog = args.includes('--include-default-customizations=false')
assert.deepEqual(args, catalog ? ['acp', '--stdio', '--include-default-customizations=false'] : ['acp', '--stdio'])
const profile = process.env.GEMINI_HOME
const root = path.join(profile, 'antigravity-cli')
const id = randomUUID()
const force = existsSync(path.join(profile, 'ignore-term'))
const record = (event, details) => appendFileSync(path.join(profile, 'probe-events.jsonl'), JSON.stringify({ id, pid: process.pid, at: Date.now(), event, ...details }) + '\n')
record('launch', { args })
let stopping = false
process.on('SIGTERM', () => {
  record('SIGTERM')
  if (!catalog) process.exit(0)
  if (force || stopping) return
  stopping = true
  // Let the verifier inspect the live process and durable job before acknowledging termination.
  setInterval(() => {
    if (existsSync(path.join(profile, id + '.stop'))) { record('exit'); process.exit(0) }
  }, 20)
})

const configOptions = [
  { id: 'model', type: 'select', name: 'Model', category: 'model', currentValue: id, options: [{ value: id, name: 'Fixture model' }] },
  { id: 'mode', type: 'select', name: 'Mode', category: 'mode', currentValue: 'default', options: [
    { value: 'default', name: 'Default' }, { value: 'accept-edits', name: 'Accept Edits' },
    { value: 'plan', name: 'Plan' }, { value: 'auto', name: 'Auto' }
  ] }
]
const emit = frame => console.log(JSON.stringify({ jsonrpc: '2.0', ...frame }))
const update = update => emit({ method: 'session/update', params: { sessionId: id, update } })
let promptId
let turn = 0

createInterface({ input: process.stdin }).on('line', line => {
  const { id: requestId, method, params, result: permission } = JSON.parse(line)
  if (!method && requestId === 'search-' + turn) {
    assert.equal(permission.outcome.optionId, 'once')
    update({ sessionUpdate: 'usage_update', used: 2048, size: 8192 })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fixture search completed (' + turn + ').' } })
    emit({ id: promptId, result: { stopReason: 'end_turn' } })
    return
  }
  record(method)
  let result
  if (method === 'initialize') result = { protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }] }
  else if (method === 'authenticate') result = {}
  else if (method === 'session/new') {
    mkdirSync(path.join(root, 'brain', id), { recursive: true })
    mkdirSync(path.join(root, 'conversations'), { recursive: true })
    writeFileSync(path.join(root, 'conversations', id + '.db'), 'fixture')
    const db = new DatabaseSync(path.join(root, 'conversation_summaries.db'))
    try {
      db.exec('CREATE TABLE IF NOT EXISTS conversation_summaries(conversation_id TEXT PRIMARY KEY)')
      db.prepare('INSERT INTO conversation_summaries VALUES (?)').run(id)
    } finally { db.close() }
    result = { sessionId: id, configOptions }
  } else if (method === 'session/set_config_option') {
    const option = configOptions.find(option => option.id === params.configId)
    assert.ok(option?.options.some(entry => entry.value === params.value))
    option.currentValue = params.value
    result = { configOptions }
  } else if (method === 'session/prompt') {
    assert.equal(configOptions.find(option => option.id === 'mode').currentValue, 'auto')
    promptId = requestId
    turn++
    emit({ id: 'search-' + turn, method: 'session/request_permission', params: {
      sessionId: id, toolCall: { toolCallId: 'web-' + turn, kind: 'search', title: 'search_web' },
      options: [{ kind: 'allow_once', optionId: 'once', name: 'Allow once' }, { kind: 'reject_once', optionId: 'deny', name: 'Deny' }]
    } })
    return
  } else throw new Error('Unexpected ACP request ' + method)
  emit({ id: requestId, result })
})
