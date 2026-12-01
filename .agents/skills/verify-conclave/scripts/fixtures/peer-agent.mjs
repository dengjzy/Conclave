#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline'

if (process.argv.includes('--version')) {
  console.log('2.1.282 (Claude Code)')
  process.exit(0)
}
if (!process.argv.includes('--mcp-config')) {
  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Peer workflow' }))
  process.exit(0)
}
const option = (key) => process.argv[process.argv.indexOf(key) + 1]
const config = JSON.parse(option('--mcp-config')).mcpServers.conclave
const binding = JSON.parse(config.args[config.args.indexOf('--peer') + 1])
const session = option('--session-id')
const child = spawn(config.command, config.args, {
  env: { ...process.env, ...config.env },
  stdio: ['pipe', 'pipe', 'inherit']
})
const replies = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]()
let seq = 0
async function rpc(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }) + '\n')
  const reply = JSON.parse((await replies.next()).value)
  assert.equal(reply.id, seq)
  assert.equal(reply.error, undefined)
  return reply.result
}
async function send(toPeer, body, outputName, data) {
  const file = path.resolve(outputName)
  await writeFile(file, data)
  const result = await rpc('tools/call', {
    name: 'conclave_peer_send',
    arguments: {
      toPeer,
      body,
      idempotencyKey: body,
      outputs: [{ outputName, path: file, kind: 'file', title: outputName }]
    }
  })
  assert.equal(result.isError, false, JSON.stringify(result))
}
const emit = (frame) => console.log(JSON.stringify(frame))
try {
  await rpc('initialize', { protocolVersion: '2025-06-18' })
  const tools = await rpc('tools/list', {})
  assert.deepEqual(
    tools.tools
      .filter((t) => t.name.startsWith('conclave_peer_'))
      .map((t) => t.name)
      .sort(),
    ['conclave_peer_done', 'conclave_peer_list', 'conclave_peer_send']
  )
  const listed = await rpc('tools/call', { name: 'conclave_peer_list', arguments: {} })
  assert.deepEqual(
    JSON.parse(listed.content[0].text)
      .map((p) => p.peerId)
      .sort(),
    ['dev', 'tester']
  )
  for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const frame = JSON.parse(line)
    if (frame.type === 'control_request') {
      emit({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: {} } })
      continue
    }
    if (frame.type !== 'user') continue
    const text = frame.message.content
    let message
    try {
      message = JSON.parse(text)
    } catch {
      /* initial lane instruction */
    }
    emit({
      type: 'assistant',
      uuid: randomUUID(),
      message: { id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: 'received' }] },
      parent_tool_use_id: null
    })
    if (binding.peerId === 'dev' && !message) {
      await send('tester', 'first build', 'image', 'revision one')
    } else if (message) {
      const [artifact] = message.artifacts
      const bytes = await readFile(artifact.uriOrPath, 'utf8')
      if (binding.peerId === 'dev') {
        assert.equal(bytes, 'failed first image')
        await send('tester', 'fixed build', 'image', 'revision two')
      } else if (bytes === 'revision one') {
        await send('dev', 'test failed', 'log', 'failed first image')
      } else {
        assert.equal(bytes, 'revision two')
      }
    }
    emit({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 5,
      num_turns: 1,
      terminal_reason: 'completed',
      session_id: session
    })
  }
} finally {
  child.stdin.end()
  child.kill()
}
