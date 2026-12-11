import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { normalizeWebhookEvent, parseFeedItems } from '../src/entry.mjs'
import { readJson } from '../src/http.mjs'
import { createBridgeServer } from '../src/server.mjs'
import { openStore } from '../src/store.mjs'

const bin = fileURLToPath(new URL('../bin/conclave-bridge.mjs', import.meta.url))
const secret = () => randomBytes(24).toString('hex')

async function listening(t, server) {
  const stop = () => new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections()
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(stop)
  return { url: `http://127.0.0.1:${server.address().port}`, stop }
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'conclave-bridge-test-'))
  const workspace = join(root, 'workspace')
  const state = join(root, 'state.sqlite')
  const stores = new Set()
  t.after(async () => {
    for (const store of stores) store.close()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(workspace)
  const token = secret()
  return {
    root, workspace, token, state,
    async bridge(config) {
      const store = openStore(state)
      stores.add(store)
      const server = await listening(t, createBridgeServer({ store, config: { token, conclaveHome: join(root, 'core-home'), ...config } }))
      return {
        url: server.url,
        async stop() {
          await server.stop()
          store.close()
          stores.delete(store)
        },
      }
    },
  }
}

async function request(base, path, { token, data, raw } = {}) {
  const response = await fetch(`${base}${path}`, {
    ...(data !== undefined || raw !== undefined ? {
      method: 'POST', body: raw ?? JSON.stringify(data),
    } : {}),
    headers: { ...(token && { Authorization: `Bearer ${token}` }), 'Content-Type': 'application/json' },
  })
  return { status: response.status, value: await response.json() }
}

async function mockConclave(t, respond = (response, calls) => response.end(JSON.stringify({ lineId: `line-${calls.length}` }))) {
  const calls = []
  const { url } = await listening(t, createServer(async (request, response) => {
    if (request.method !== 'POST') return response.writeHead(404).end()
    calls.push({ path: request.url, method: request.method, token: request.headers.authorization, body: await readJson(request) })
    respond(response, calls)
  }))
  return { url, calls }
}

function cli(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
      env: { ...process.env, ...options.env }, stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
    child.once('error', reject)
    child.stdin.on('error', reject)
    child.stdin.end(options.input)
    child.once('close', (code) => resolve({ code, stdout, stderr }))
  })
}

test('webhook and GitHub intake write Markdown, honor trusted routing, and create one Line per ID', async (t) => {
  const f = await fixture(t)
  const core = await mockConclave(t, (response, calls) => {
    response.end(JSON.stringify({ conversation: { id: `line-${calls.length}` }, duplicate: false }))
  })
  const connectorToken = secret()
  const conclaveToken = secret()
  const config = {
    conclaveUrl: core.url, conclaveToken,
    connectors: {
      webhook: { dir: f.workspace, token: connectorToken, agent: 'codex', nodeId: 'bridge-node' },
      github: { dir: f.workspace, autoStart: true },
    },
  }
  const { url, stop } = await f.bridge(config)
  assert.deepEqual(await request(url, '/health'), { status: 200, value: { ok: true } })
  const intakePath = '/hooks/intake/webhook'
  const data = {
    externalId: 'ticket:42', title: '../Fix: "reconnect"\n---\nagent: surprise', body: 'Ticket details.',
    url: 'https://example.com/tickets/42', dir: f.root, source: 'wrong', agent: 'wrong',
    autoStart: true, nodeId: 'wrong',
  }
  assert.equal((await request(url, intakePath, { token: f.token, data })).status, 401)
  assert.equal((await request(url, '/api/intake', { token: connectorToken })).status, 401)
  assert.equal(core.calls.length, 0)
  const first = await request(url, intakePath, { token: connectorToken, data })
  assert.equal(first.status, 201)
  const { item } = first.value
  assert.equal(first.value.duplicate, false)
  assert.equal(item.status, 'created')
  assert.equal(item.source, 'webhook')
  assert.equal(item.line_id, 'line-1')
  assert.match(item.entry_file, /^\.conclave\/inbox\/[a-z0-9-]+\.md$/)
  assert.deepEqual(core.calls[0], {
    path: '/api/lines', method: 'POST', token: `Bearer ${conclaveToken}`,
    body: {
      nodeId: 'bridge-node', dir: f.workspace, title: data.title, entryFile: item.entry_file,
      origin: { source: 'bridge://webhook/ticket%3A42', externalId: 'ticket:42', url: data.url },
      agent: 'codex', permissionMode: 'ask', autoStart: false,
    },
  })
  assert.equal(await readFile(join(f.workspace, item.entry_file), 'utf8'), [
    '---', `title: ${JSON.stringify(data.title)}`, 'origin: "bridge://webhook/ticket%3A42"',
    'externalId: "ticket:42"', `url: "${data.url}"`, 'agent: "codex"', '---', '', data.body, '',
  ].join('\n'))
  const again = await request(url, intakePath, { token: connectorToken, data: { ...data, title: 'New title' } })
  assert.deepEqual(again, { status: 200, value: { duplicate: true, item } })

  const issue = { title: 'Fix GitHub issue', body: 'Issue details.', number: 142, html_url: 'https://github.com/Owner/Repo/issues/142' }
  const githubPath = '/hooks/intake/github'
  const opened = await request(url, githubPath, {
    token: f.token, data: { action: 'opened', issue, repository: { full_name: 'Owner/Repo' } },
  })
  assert.equal(opened.status, 201)
  assert.equal(opened.value.item.external_id, 'github:owner/repo#142')
  assert.deepEqual(core.calls[1].body, {
    nodeId: 'local', dir: f.workspace, title: issue.title, entryFile: opened.value.item.entry_file,
    origin: { source: 'bridge://github/owner/repo#142', externalId: 'github:owner/repo#142', url: issue.html_url },
    permissionMode: 'ask', autoStart: true,
  })
  assert.match(await readFile(join(f.workspace, opened.value.item.entry_file), 'utf8'), /---\n\nIssue details\.\n$/)
  const apiIssue = await request(url, githubPath, { token: f.token, data: issue })
  assert.deepEqual(apiIssue, { status: 200, value: { duplicate: true, item: opened.value.item } })
  const listed = await request(url, '/api/intake', { token: f.token })
  assert.deepEqual(listed.value.intake, [opened.value.item, item])

  await stop()
  const restarted = await f.bridge(config)
  assert.deepEqual(await request(restarted.url, intakePath, { token: connectorToken, data }), again)
  assert.equal(core.calls.length, 2)
  assert.equal((await readdir(join(f.workspace, '.conclave', 'inbox'))).length, 2)
})

test('a pending intake claim deduplicates concurrent requests and a failed POST is not replayed', { timeout: 10_000 }, async (t) => {
  const f = await fixture(t)
  const arrived = Promise.withResolvers()
  const core = await mockConclave(t, (response) => arrived.resolve(response))
  const { url } = await f.bridge({ conclaveUrl: core.url, connectors: { webhook: { dir: f.workspace } } })
  const send = () => request(url, '/hooks/intake/webhook', { token: f.token, data: { externalId: 'pending', title: 'Pending' } })
  const initial = send()
  const coreResponse = await arrived.promise
  const concurrent = await send()
  assert.equal(concurrent.status, 202)
  assert.equal(concurrent.value.duplicate, true)
  assert.equal(concurrent.value.item.status, 'pending')
  coreResponse.writeHead(503).end()
  const failed = await initial
  assert.equal(failed.status, 502)
  assert.equal(failed.value.item.status, 'failed')
  assert.match(failed.value.item.error, /503/)
  assert.deepEqual(await send(), { status: 502, value: { duplicate: true, item: failed.value.item } })
  assert.equal(core.calls.length, 1)
})

test('intake rejects malformed and oversized JSON and refuses a symlinked inbox parent', async (t) => {
  const f = await fixture(t)
  const core = await mockConclave(t)
  const { url } = await f.bridge({ conclaveUrl: core.url, connectors: { webhook: { dir: f.workspace } } })
  const send = (body) => request(url, '/hooks/intake/webhook', { token: f.token, ...body })
  assert.equal((await send({ raw: '{bad' })).status, 400)
  assert.equal((await send({ data: [] })).status, 400)
  assert.equal((await send({ data: { title: '\ud800' } })).status, 400)
  assert.equal((await send({ raw: 'x'.repeat(1024 * 1024 + 1) })).status, 413)
  const chunked = await fetch(`${url}/hooks/intake/webhook`, {
    method: 'POST', headers: { Authorization: `Bearer ${f.token}` }, duplex: 'half',
    body: (async function* () {
      yield Buffer.alloc(1024 * 1024, 0x78)
      yield Buffer.from('x')
    })(),
  })
  assert.equal(chunked.status, 413)
  assert.match((await chunked.json()).error, /exceeds 1 MiB/)
  const outside = join(f.root, 'outside')
  await mkdir(outside)
  await symlink(outside, join(f.workspace, '.conclave'), process.platform === 'win32' ? 'junction' : 'dir')
  const result = await send({ data: { externalId: '../../outside', title: '../../escape' } })
  assert.equal(result.status, 502)
  assert.match(result.value.item.error, /not a real directory/i)
  assert.deepEqual(await readdir(outside), [])
  assert.equal(core.calls.length, 0)
})

test('RSS and Atom adapters extract IDs, titles, links, entity references and CDATA', () => {
  const rss = `<rss><channel>
    <!-- <item><title>ignore this</title></item> -->
    <item><title>Maintenance &amp; alerts &#x1f680;</title><guid>notice-1</guid>
      <link>https://example.com/status?q=a&amp;p=b</link>
      <description><![CDATA[Literal </item> &amp; text]]></description></item>
    <item><title>Link as ID</title><link>https://example.com/notice/2</link></item>
    <item><description>untitled</description></item>
    </channel></rss>`
  const atom = `<atom:feed xmlns:atom="http://www.w3.org/2005/Atom">
    <atom:entry><atom:id>urn:updates:34</atom:id><atom:title>New &#65;tom entry</atom:title>
      <atom:link rel="self" href="https://example.com/feed/34" />
      <atom:link href='https://example.com/34' rel='alternate'/>
      <atom:summary>&lt;b&gt;Ready&lt;/b&gt;</atom:summary></atom:entry></atom:feed>`
  const fields = ({ source, externalId, title, url, body, autoStart }) => ({ source, externalId, title, url, body, autoStart })
  assert.deepEqual(parseFeedItems(rss).map(fields), [
    { source: 'rss', externalId: 'notice-1', title: 'Maintenance & alerts 🚀', url: 'https://example.com/status?q=a&p=b', body: 'Literal </item> &amp; text', autoStart: false },
    { source: 'rss', externalId: 'https://example.com/notice/2', title: 'Link as ID', url: 'https://example.com/notice/2', body: '', autoStart: false },
  ])
  assert.deepEqual(parseFeedItems(atom, { source: 'atom' }).map(fields), [
    { source: 'atom', externalId: 'urn:updates:34', title: 'New Atom entry', url: 'https://example.com/34', body: '<b>Ready</b>', autoStart: false },
  ])
  assert.equal(normalizeWebhookEvent({ title: 'Stable' }).externalId, normalizeWebhookEvent({ title: 'Stable' }).externalId)
})

async function seedArtifacts(workspace) {
  const lineIndex = '.conclave/lines/example.md'
  const outputsDir = '.conclave/outputs/example'
  await mkdir(join(workspace, '.conclave', 'lines'), { recursive: true })
  await mkdir(join(workspace, outputsDir, 'nested'), { recursive: true })
  await writeFile(join(workspace, lineIndex), '# Line index\n')
  await writeFile(join(workspace, outputsDir, 'nested', 'result.txt'), 'Result\n')
  return { lineIndex, outputsDir }
}

const exitPath = '/hooks/conclave/exit'

test('Exit dispatches authenticated webhook, command and archive deliveries once per commit across restart', async (t) => {
  const f = await fixture(t)
  const webhooks = []
  const webhookToken = secret()
  const hook = await listening(t, createServer(async (request, response) => {
    webhooks.push({ key: request.headers['idempotency-key'], token: request.headers.authorization, payload: await readJson(request) })
    response.writeHead(201, { Location: '/receipts/42' }).end()
  }))
  const commandLog = join(f.root, 'command.log')
  const archive = join(f.root, 'archive')
  const literalArg = 'literal; | $(not-a-command)'
  const config = {
    workspaceRoots: [f.workspace],
    exitTargets: [
      { id: 'hook', kind: 'webhook', url: `${hook.url}/event`, token: webhookToken },
      { id: 'command', kind: 'command', argv: [process.execPath, '--input-type=module', '-e', String.raw`
        import { appendFile } from 'node:fs/promises'
        const input = []
        for await (const chunk of process.stdin) input.push(chunk)
        await appendFile(process.argv[1], 'once\n')
        console.log(JSON.stringify({ arg: process.argv[2], payload: JSON.parse(Buffer.concat(input)) }))
      `, '--', commandLog, literalArg] },
      { id: 'archive', kind: 'archive', root: archive },
    ],
  }
  const payload = {
    event: 'line.completed', timestamp: 1796650000000, lineId: 'line-142',
    origin: { source: 'bridge://github/owner/repo#142', externalId: 'github:owner/repo#142' },
    location: { nodeId: 'local', dir: f.workspace, branch: 'main', commits: { from: 'old', to: 'new', count: 1 } },
    artifacts: await seedArtifacts(f.workspace),
  }
  const { url, stop } = await f.bridge(config)
  assert.equal((await request(url, exitPath, { data: payload })).status, 401)
  assert.equal((await request(url, exitPath, { token: secret(), data: payload })).status, 401)
  assert.equal((await request(url, '/api/receipts')).status, 401)
  assert.deepEqual((await request(url, '/api/receipts', { token: f.token })).value, { receipts: [] })
  assert.equal(webhooks.length, 0)

  const sent = await request(url, exitPath, { token: f.token, data: payload })
  assert.equal(sent.status, 200, JSON.stringify(sent.value))
  const receipts = new Map()
  for (const { duplicate, receipt } of sent.value.deliveries) {
    assert.equal(duplicate, false)
    assert.equal(receipt.status, 'delivered')
    assert.equal(receipt.origin, payload.origin.source)
    assert.equal(receipt.line_id, payload.lineId)
    assert.equal(receipt.idempotency_key, createHash('sha256').update(payload.lineId + receipt.target + 'new').digest('hex'))
    assert.deepEqual(JSON.parse(receipt.payload_json), payload)
    receipts.set(receipt.target, receipt)
  }
  const hookReceipt = receipts.get('hook')
  assert.deepEqual(webhooks, [{ key: hookReceipt.idempotency_key, token: `Bearer ${webhookToken}`, payload }])
  assert.equal(hookReceipt.receipt_url, `${hook.url}/receipts/42`)
  const commandResult = JSON.parse(receipts.get('command').result_json)
  assert.equal(commandResult.exitCode, 0)
  assert.deepEqual(JSON.parse(commandResult.stdout), { arg: literalArg, payload })
  const archived = fileURLToPath(receipts.get('archive').receipt_url)
  assert.equal(archived, join(await realpath(archive), receipts.get('archive').idempotency_key))
  assert.equal(await readFile(join(archived, 'line-index.md'), 'utf8'), '# Line index\n')
  assert.equal(await readFile(join(archived, 'outputs', 'nested', 'result.txt'), 'utf8'), 'Result\n')

  await stop()
  const restarted = await f.bridge(config)
  const again = await request(restarted.url, exitPath, { token: f.token, data: { ...payload, timestamp: payload.timestamp + 1 } })
  assert.deepEqual(again, { status: 200, value: { deliveries: sent.value.deliveries.map((item) => ({ ...item, duplicate: true })) } })
  const inspected = await request(restarted.url, '/api/receipts', { token: f.token })
  assert.deepEqual(new Map(inspected.value.receipts.map((r) => [r.target, r])), receipts)
  assert.equal(webhooks.length, 1)
  assert.equal(await readFile(commandLog, 'utf8'), 'once\n')
  assert.equal((await readdir(archive)).length, 1)
})

test('Exit uses stable timestamps without commits and preserves pending and failed receipts without rerunning', { timeout: 10_000 }, async (t) => {
  const f = await fixture(t)
  const arrived = Promise.withResolvers()
  const seen = []
  const hook = await listening(t, createServer(async (req, res) => {
    seen.push(req.headers['idempotency-key'])
    await readJson(req)
    if (seen.length === 1) arrived.resolve(res)
    else res.writeHead(204).end()
  }))
  const { url } = await f.bridge({ exitTargets: [{ id: 'hook', kind: 'webhook', url: hook.url }] })
  const send = (fields) => request(url, exitPath, { token: f.token, data: { event: 'line.exit', lineId: 'line', ...fields } })
  assert.equal((await send({})).status, 400)
  assert.equal((await send({ timestamp: 0, location: { commits: { to: 0 } } })).status, 400)
  const initial = send({ timestamp: 0 })
  const response = await arrived.promise
  const concurrent = await send({ timestamp: 0 })
  assert.equal(concurrent.status, 202)
  assert.equal(concurrent.value.deliveries[0].receipt.status, 'pending')
  assert.equal(concurrent.value.deliveries[0].duplicate, true)
  response.writeHead(503).end()
  const failed = await initial
  assert.equal(failed.status, 502)
  assert.equal(failed.value.deliveries[0].receipt.status, 'failed')
  assert.deepEqual(JSON.parse(failed.value.deliveries[0].receipt.result_json), { httpStatus: 503 })
  const retry = await send({ timestamp: 0 })
  assert.deepEqual(retry.value.deliveries[0], { duplicate: true, receipt: failed.value.deliveries[0].receipt })
  assert.equal(seen.length, 1)
  assert.equal((await send({ timestamp: 1 })).status, 200)
  assert.notEqual(seen[0], seen[1])
})

test('Archive rejects path traversal, off-root workspaces and nested symlinks without publishing files', async (t) => {
  const f = await fixture(t)
  const archive = join(f.root, 'archive')
  const { url } = await f.bridge({
    workspaceRoots: [f.workspace],
    exitTargets: [
      { id: 'archive', kind: 'archive', root: archive },
      { id: 'fail', kind: 'command', argv: [process.execPath, '-e', 'console.log("failed"); process.exitCode = 7'] },
    ],
  })
  const artifacts = await seedArtifacts(f.workspace)
  const outside = join(f.root, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, 'private.txt'), 'Private')
  await symlink(outside, join(f.workspace, artifacts.outputsDir, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  const cases = [
    { dir: f.workspace, artifacts: { lineIndex: '../outside/private.txt' }, error: /without traversal/ },
    { dir: outside, artifacts: { lineIndex: 'private.txt' }, error: /outside the allowed roots/ },
    { dir: f.workspace, artifacts, error: /no symlinks/ },
  ]
  for (const [timestamp, scenario] of cases.entries()) {
    const data = { event: 'line.exit', timestamp, lineId: 'line', location: { dir: scenario.dir }, artifacts: scenario.artifacts }
    const exit = await request(url, exitPath, { token: f.token, data })
    assert.equal(exit.status, 502)
    const [archiveDelivery, commandDelivery] = exit.value.deliveries
    assert.equal(archiveDelivery.receipt.status, 'failed')
    assert.equal(archiveDelivery.receipt.receipt_url, null)
    assert.match(JSON.parse(archiveDelivery.receipt.result_json).error, scenario.error)
    assert.equal(commandDelivery.receipt.status, 'failed')
    const result = JSON.parse(commandDelivery.receipt.result_json)
    assert.equal(result.exitCode, 7)
    assert.equal(result.stdout, 'failed\n')
  }
  assert.deepEqual(await readdir(archive), [])
  assert.equal(await readFile(join(outside, 'private.txt'), 'utf8'), 'Private')
})

test('CLI intake, Exit relay, and receipt inspection share persistent state', async (t) => {
  const f = await fixture(t)
  const core = await mockConclave(t)
  const { code, stdout, stderr } = await cli([
    'intake', '--dir', f.workspace, '--title', 'CLI Entry', '--source', 'cli-test',
    '--external-id', 'cli:test', '--body', 'From CLI', '--conclave-url', core.url, '--state', f.state,
  ])
  assert.equal(code, 0, stderr)
  const intake = JSON.parse(stdout).item
  assert.equal(intake.external_id, 'cli:test')
  assert.equal(core.calls.length, 1)
  assert.match(await readFile(join(f.workspace, intake.entry_file), 'utf8'), /From CLI/)
  const bridge = await f.bridge({ exitTargets: [{ id: 'cmd', kind: 'command', argv: [process.execPath, '-e', 'process.stdin.resume()'] }] })
  const listed = await request(bridge.url, '/api/intake', { token: f.token })
  assert.deepEqual(listed.value.intake, [intake])
  const relay = await cli(['exit', '--bridge-url', bridge.url], {
    env: { CONCLAVE_BRIDGE_TOKEN: f.token }, input: JSON.stringify({ event: 'line.exit', lineId: intake.line_id, timestamp: 10 }),
  })
  assert.equal(relay.code, 0, relay.stderr)
  const receipts = await cli(['receipts', '--state', f.state])
  assert.equal(receipts.code, 0, receipts.stderr)
  assert.deepEqual(JSON.parse(receipts.stdout), JSON.parse(relay.stdout).deliveries.map(({ receipt }) => receipt))
  assert.match((await cli(['help'])).stdout, /conclave-bridge start/)
})

test('CLI start loads a config file, resolves its token from the environment, and serves on loopback', { timeout: 10_000 }, async (t) => {
  const f = await fixture(t)
  const config = join(f.root, 'bridge.json')
  await writeFile(config, JSON.stringify({ tokenEnv: 'BRIDGE_TEST_TOKEN' }))
  const child = spawn(process.execPath, [bin, 'start', '--host', '127.0.0.1', '--port', '0', '--config', config, '--state', f.state], {
    env: { ...process.env, BRIDGE_TEST_TOKEN: f.token }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const closed = new Promise((resolve) => child.once('close', (code) => resolve(code)))
  t.after(async () => {
    child.kill()
    await closed
  })
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
  const url = await new Promise((resolve, reject) => {
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk
      const match = /listening at (http:\/\/127\.0\.0\.1:\d+)\n/.exec(output)
      if (match) resolve(match[1])
    })
    child.once('error', reject)
    child.once('close', () => reject(new Error(`Bridge did not start: ${stderr}`)))
  })
  assert.equal((await request(url, '/health')).status, 200)
  assert.equal((await request(url, '/api/intake')).status, 401)
  assert.deepEqual(await request(url, '/api/intake', { token: f.token }), { status: 200, value: { intake: [] } })
  child.kill('SIGTERM')
  const code = await closed
  if (process.platform !== 'win32') assert.equal(code, 0)
})
