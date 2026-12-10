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
assert.deepEqual(args, ['acp', '--stdio', '--include-default-customizations=false'])
const profile = process.env.GEMINI_HOME
const root = path.join(profile, 'antigravity-cli')
const id = randomUUID()
const force = existsSync(path.join(profile, 'ignore-term'))
const record = (event) => appendFileSync(path.join(profile, 'probe-events.jsonl'), JSON.stringify({ id, pid: process.pid, at: Date.now(), event }) + '\n')
record('launch')
let stopping = false
process.on('SIGTERM', () => {
  record('SIGTERM')
  if (force || stopping) return
  stopping = true
  // Let the verifier inspect the live process and durable job before acknowledging termination.
  setInterval(() => {
    if (existsSync(path.join(profile, id + '.stop'))) { record('exit'); process.exit(0) }
  }, 20)
})

createInterface({ input: process.stdin }).on('line', line => {
  const { id: requestId, method } = JSON.parse(line)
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
    result = {
      sessionId: id, configOptions: [
        { id: 'model', type: 'select', name: 'Model', category: 'model', currentValue: id, options: [{ value: id, name: 'Fixture model' }] },
        { id: 'mode', type: 'select', name: 'Mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] }
      ]
    }
  } else throw new Error('Unexpected catalog request ' + method)
  console.log(JSON.stringify({ jsonrpc: '2.0', id: requestId, result }))
})
