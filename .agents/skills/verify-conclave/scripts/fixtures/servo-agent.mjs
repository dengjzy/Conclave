#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { appendFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const file = (name) => path.join(process.env.CONCLAVE_HOME, name)
const emit = (value) => console.log(JSON.stringify(value))
if (process.argv.includes('--servo-test-service')) {
  for await (const line of createInterface({ input: process.stdin })) {
    const request = JSON.parse(line)
    let result
    if (request.method === 'tools/list') result = { tools: [{ name: 'uart_read' }, { name: 'os_flash' }] }
    else {
      await appendFile(file('servo-actual-calls'), JSON.stringify(request.params) + '\n')
      result = { called: request.params.name }
    }
    emit({ jsonrpc: '2.0', id: request.id, result })
  }
} else if (process.argv.includes('--version')) {
  console.log('2.1.282 (Claude Code)')
} else if (!process.argv.includes('--mcp-config')) {
  emit({ type: 'result', subtype: 'success', result: 'Servo workflow' })
} else {
  const config = JSON.parse(process.argv[process.argv.indexOf('--mcp-config') + 1])
  const server = config.mcpServers['servo-rig-01_servo-gui']
  const child = spawn(server.command, server.args, {
    env: { ...process.env, ...server.env },
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function call(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
    const reply = await replies.next()
    if (reply.done) throw new Error('Servo MCP launcher closed')
    return JSON.parse(reply.value)
  }
  const uart = (args) => call('tools/call', { name: 'uart_read', arguments: args })
  async function save(name, value) {
    const destination = file(name)
    await writeFile(destination + '.tmp', JSON.stringify(value))
    await rename(destination + '.tmp', destination)
  }
  try {
    for await (const line of createInterface({ input: process.stdin })) {
      const frame = JSON.parse(line)
      if (frame.type === 'control_request') {
        emit({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: {} } })
      }
      if (frame.type !== 'user') continue
      const list = await call('tools/list', {})
      const allowed = await uart({})
      const forbidden = await uart({ enableLogging: false })
      await save('servo-first.json', { list, allowed, forbidden })
      while (!existsSync(file('servo-paused'))) await delay(50)
      await save('servo-revoked.json', await uart({}))
      break
    }
  } finally {
    child.stdin.end()
    child.kill()
  }
}
