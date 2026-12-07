#!/usr/bin/env node
import { mkdir, open, readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import { normalizeWebhookEvent, submitIntake } from '../src/entry.mjs'
import { httpUrl, postJson, readJson } from '../src/http.mjs'
import { createBridgeServer, DEFAULT_HOST, DEFAULT_PORT } from '../src/server.mjs'
import { openStore } from '../src/store.mjs'

const usage = `Usage:
  conclave-bridge start [--port PORT] [--host HOST] [--config FILE] [--state FILE]
  conclave-bridge intake --dir PATH --title TITLE [--source SOURCE] [--external-id ID]
                         [--body TEXT] [--conclave-url URL] [--state FILE]
  conclave-bridge receipts [--state FILE]
  conclave-bridge exit [--bridge-url URL]   Relay an Exit payload from stdin
  conclave-bridge help`

const flags = new Map([
  ['start', ['port', 'host', 'config', 'state']],
  ['intake', ['dir', 'title', 'source', 'external-id', 'body', 'conclave-url', 'state']],
  ['receipts', ['state']],
  ['exit', ['bridge-url']],
])

async function loadConfig(path) {
  try {
    return JSON.parse(await readFile(path ?? 'bridge.json', 'utf8'))
  } catch (error) {
    if (path === undefined && error.code === 'ENOENT') return {}
    throw error
  }
}

async function openState(path = process.env.CONCLAVE_BRIDGE_STATE ?? '.conclave-bridge/state.sqlite') {
  if (path === ':memory:') return openStore()
  const filename = resolve(path)
  await mkdir(dirname(filename), { recursive: true, mode: 0o700 })
  try {
    const handle = await open(filename, 'wx', 0o600)
    await handle.close()
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  return openStore(filename)
}

async function start(values) {
  const host = values.host ?? DEFAULT_HOST
  const port = Number(values.port ?? DEFAULT_PORT)
  if ((values.port !== undefined && !/^\d+$/.test(values.port)) || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('port must be an integer from 0 to 65535')
  }
  const config = await loadConfig(values.config)
  const store = await openState(values.state)
  let server
  try {
    server = createBridgeServer({ config, store })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
  } catch (error) {
    store.close()
    throw error
  }
  const shutdown = () => server.close()
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, shutdown)
  server.once('close', () => {
    for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, shutdown)
    store.close()
  })
  const address = server.address()
  const hostname = address.family === 'IPv6' ? `[${address.address}]` : address.address
  console.log(`Conclave Bridge listening at http://${hostname}:${address.port}`)
}

async function relay(values) {
  const token = process.env.CONCLAVE_BRIDGE_TOKEN
  if (!token) throw new Error('Set CONCLAVE_BRIDGE_TOKEN to relay an Exit payload')
  const url = httpUrl(values['bridge-url'] ?? `http://${DEFAULT_HOST}:${DEFAULT_PORT}`, 'Bridge URL')
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/hooks/conclave/exit`
  url.search = url.hash = ''
  const payload = await readJson(process.stdin)
  const response = await postJson(url, payload, { token })
  if (response.body) await pipeline(response.body, process.stdout, { end: false })
  process.stdout.write('\n')
  if (!response.ok) process.exitCode = 1
}

async function main([command = 'help', ...args]) {
  if (['help', '--help', '-h'].includes(command) || args.includes('--help')) return console.log(usage)
  if (!flags.has(command)) throw new Error(`Unknown command: ${command}. Run conclave-bridge help.`)
  const options = Object.fromEntries(flags.get(command).map((flag) => [flag, { type: 'string' }]))
  const { values } = parseArgs({ args, options })
  if (command === 'start') return start(values)
  if (command === 'exit') return relay(values)
  if (command === 'intake' && (!values.dir || !values.title)) throw new Error('intake requires --dir and --title')
  const store = await openState(values.state)
  try {
    if (command === 'receipts') return console.log(JSON.stringify(store.listReceipts(), null, 2))
    const event = normalizeWebhookEvent({
      dir: resolve(values.dir), title: values.title, body: values.body,
      source: values.source ?? 'cli', externalId: values['external-id'],
    })
    const result = await submitIntake(event, {
      store, conclaveUrl: values['conclave-url'] ?? process.env.CONCLAVE_URL, conclaveToken: process.env.CONCLAVE_TOKEN,
    })
    console.log(JSON.stringify(result, null, 2))
    if (result.item.status === 'failed') process.exitCode = 1
  } finally {
    store.close()
  }
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  console.error(`conclave-bridge: ${error.message}`)
  process.exitCode = 1
}
