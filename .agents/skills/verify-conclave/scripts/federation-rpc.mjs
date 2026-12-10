import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { connectRpc } from '../../../../packages/protocol/src/client.ts'
import { PROTOCOL_VERSION } from '../../../../packages/protocol/src/rpc.ts'
import { runAgentCli } from '../../../../scripts/agent-cli.mjs'
import {
  appendExternalTurn, externalSession, nodeInput, otherSpace, remoteNode, runWithFederation, saveOtherSpace, until, unusedLoopbackUrl, writeJson
} from './fixtures/federation-sandbox.mjs'

const evidence = path.resolve(process.argv[2] ?? await mkdtemp(path.join(os.tmpdir(), 'conclave-federation-rpc-')))
const read = (file) => readFile(file, 'utf8')
const json = async (file) => JSON.parse(await read(file))
const byNode = { nodeId: remoteNode, spaceId: 'default' }
const assistant = (text) => (item) => item.kind === 'assistant' && !item.streaming && item.text === text

async function rawCall(url, method, params) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error(method + ' timed out'))
    }, 5000)
    socket.addEventListener('error', () => {
      clearTimeout(timer)
      reject(new Error(method + ' WebSocket failed'))
    })
    socket.addEventListener('open', () => socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })))
    socket.addEventListener('message', ({ data }) => {
      const result = JSON.parse(data)
      if (result.id !== 1) return
      clearTimeout(timer)
      socket.close()
      resolve(result)
    })
  })
}

async function readyTurn(client, id, reply) {
  return until(async () => {
    const { items } = await client.call('conversations.watchChat', { id })
    return items.some(assistant(reply)) && items.at(-1)?.kind === 'turn' && items.at(-1).state === 'completed' && items
  }, reply)
}

let evidenceIds
await runWithFederation(evidence, async ({ a, b, externalProject, resume, refresh }) => {
  let primary = await connectRpc(a.wsUrl)
  let secondary = await connectRpc(b.wsUrl)
  try {
    assert.notEqual(a.home, b.home)
    assert.notEqual(a.daemonSocket, b.daemonSocket)
    assert.notEqual(a.token, b.token)
    assert.ok(primary.features.includes('core-node-federation'))
    assert.ok(primary.features.includes('core-node-endpoints'))
    const healthUrl = new URL('/health', b.url)
    assert.equal((await fetch(healthUrl)).status, 401)
    assert.equal((await fetch(healthUrl, { headers: { authorization: 'Bearer incorrect-token' } })).status, 401)
    const authorized = await fetch(healthUrl, { headers: { authorization: 'Bearer ' + b.token } })
    assert.equal(authorized.status, 200)
    assert.equal((await authorized.json()).ok, true)
    const invalidWs = new URL(b.wsUrl)
    invalidWs.searchParams.set('token', 'incorrect-token')
    await assert.rejects(rawCall(invalidWs.href, 'system.hello', { protocolVersion: PROTOCOL_VERSION }), /WebSocket failed/)
    await saveOtherSpace(primary)

    const wrong = await primary.call('nodes.save', nodeInput(b, 'incorrect-token'))
    assert.equal(wrong.hasCredential, true)
    const failed = await primary.call('nodes.testConnection', { id: remoteNode })
    assert.notEqual(failed.status, 'online')
    assert.equal(failed.core, undefined)
    const saved = await rawCall(a.wsUrl, 'nodes.save', nodeInput(b))
    assert.equal(saved.result.hasCredential, true)
    assert.ok(!JSON.stringify(saved).includes(b.token))

    const { token, ...node } = nodeInput(b)
    const nodeRef = { id: remoteNode }
    const secondaryUrl = new URL(node.transport.url).href
    const refusedUrl = await unusedLoopbackUrl()
    const fallbackTransport = { ...node.transport, url: refusedUrl, fallbackUrls: [secondaryUrl] }
    const preserved = await primary.call('nodes.save', { ...node, transport: fallbackTransport, keepCredential: true })
    assert.equal(preserved.hasCredential, true)
    const failedOver = await until(async () => {
      const current = await primary.call('nodes.get', nodeRef)
      return current.status === 'online' && current.activeUrl === secondaryUrl && current
    }, 'automatic connection to the fallback endpoint')
    const revoked = await primary.call('nodes.save', {
      ...node, transport: { ...fallbackTransport, url: new URL('/unauthorized', refusedUrl).href }
    })
    assert.equal(revoked.hasCredential, false)
    assert.equal(revoked.activeUrl, undefined)
    assert.ok(!(await read(path.join(a.home, 'credentials.json'))).includes(token))
    assert.equal((await primary.call('nodes.save', { ...node, transport: fallbackTransport, token })).hasCredential, true)

    for (const method of ['nodes.get', 'nodes.list', 'nodes.inspect']) {
      const reply = await rawCall(a.wsUrl, method, { id: remoteNode, ...byNode })
      assert.equal(reply.error, undefined, method)
      assert.ok(!JSON.stringify(reply).includes(b.token), method)
    }
    const inspected = await primary.call('nodes.inspect', { id: remoteNode })
    assert.equal(inspected.status, 'online')
    assert.equal(inspected.activeUrl, secondaryUrl)
    assert.equal(inspected.core.activeUrl, secondaryUrl)
    assert.equal(inspected.core.compatible, true)
    assert.equal(inspected.core.protocolVersion, PROTOCOL_VERSION)
    assert.ok(inspected.core.serverVersion)
    assert.equal(inspected.core.daemon, true)
    assert.equal(inspected.core.pty, true)
    for (const tool of ['pi', 'claude', 'git']) assert.ok(inspected.core.environment.checks.some((check) => check.tool === tool && check.status === 'ok'), tool)
    assert.ok(inspected.core.environment.checks.some((check) => check.tool === 'codex'))
    const peerTargets = [{ nodeId: 'local', agent: 'claude' }, { nodeId: remoteNode, agent: 'pi' }]
    let inventoryOutput = ''
    await runAgentCli(a.home, 'agents', ['--all-nodes', '--json'], {
      env: { CONCLAVE_PEER_TARGETS: JSON.stringify(peerTargets) },
      stdout: { write: (chunk) => { inventoryOutput += chunk } }
    })
    const peerInventory = JSON.parse(inventoryOutput).nodes.map(({ nodeId, environment }) => ({
      nodeId, agents: environment.checks.map(({ tool }) => tool)
    }))
    assert.deepEqual(peerInventory, peerTargets.map(({ nodeId, agent }) => ({ nodeId, agents: [agent] })))
    const credentialFile = path.join(a.home, 'credentials.json')
    assert.equal((await stat(credentialFile)).mode & 0o777, 0o600)
    assert.ok((await read(credentialFile)).includes(b.token))

    const sessions = await primary.call('sessionImports.list', byNode)
    assert.ok(sessions.sessions.some((session) => session.sessionId === externalSession.id && session.status === 'new' && session.cwd === externalProject))
    assert.ok(sessions.sessions.some((session) => session.sessionId === externalSession.missingId && session.problem === 'missing-cwd'))
    assert.ok(!(await primary.call('sessionImports.list', {})).sessions.some((session) => session.sessionId === externalSession.id))
    const { conversations: [imported] } = await primary.call('sessionImports.import', { sessions: [{ agent: 'pi', sessionId: externalSession.id }], ...byNode })
    assert.equal(imported.nodeId, remoteNode)
    assert.equal(imported.workspacePath, externalProject)
    const originalMessages = await primary.call('conversations.messages', { id: imported.id })
    assert.ok(originalMessages.some(({ role, text }) => role === 'assistant' && text === externalSession.reply))
    await appendExternalTurn(b)
    assert.ok((await primary.call('sessionImports.list', byNode)).sessions.some((session) => session.sessionId === externalSession.id && session.status === 'updated' && session.conversationId === imported.id))
    assert.equal((await primary.call('sessionImports.sync', { conversationId: imported.id, ...byNode })).synced, true)
    assert.equal((await primary.call('sessionImports.sync', { conversationId: imported.id, ...byNode })).synced, false)
    const { items: importedItems } = await primary.call('conversations.watchChat', { id: imported.id })
    for (const text of [externalSession.reply, externalSession.update]) assert.equal(importedItems.filter(assistant(text)).length, 1)
    assert.ok((await secondary.call('sessionImports.list', {})).sessions.some((session) => session.sessionId === externalSession.id && session.conversationId === imported.remoteId && session.status === 'imported'))

    const terminal = await primary.call('terminals.open', { cwd: b.sampleRepo, ...byNode })
    assert.equal(terminal.nodeId, remoteNode)
    assert.equal(terminal.cwd, b.sampleRepo)
    assert.ok((await secondary.call('terminals.list', {})).some(({ id }) => id === terminal.remoteId))
    const output = []
    const exits = []
    const listenTerminal = () => {
      primary.on('sessions.data', (event) => { if (event.sessionId === terminal.sessionId) output.push(event.data) })
      primary.on('sessions.exit', (event) => { if (event.sessionId === terminal.sessionId) exits.push(event.exitCode) })
    }
    listenTerminal()
    const sessionRef = { sessionId: terminal.sessionId }
    await primary.call('sessions.attach', sessionRef)
    await primary.call('sessions.resize', { ...sessionRef, cols: 97, rows: 29 })
    await primary.call('sessions.write', { ...sessionRef, data: "test -t 0 && printf 'PTY-%s:%s:%s\\n' $((40+2)) \"$(stty size)\" \"$PWD\"\r" })
    await until(() => output.join('').includes('PTY-42:29 97:' + b.sampleRepo), 'remote PTY output and resize')

    const remoteOnly = await secondary.call('terminals.open', { cwd: b.sampleRepo, spaceId: 'default' })
    assert.deepEqual((await primary.call('terminals.list', byNode)).map(({ id }) => id), [terminal.id])
    await assert.rejects(primary.call('terminals.list', { ...byNode, spaceId: otherSpace.id }), { reason: 'node-not-in-space' })
    assert.ok((await secondary.call('terminals.list', {})).some(({ id }) => id === remoteOnly.id))
    await secondary.call('terminals.close', { id: remoteOnly.id })

    const peerOrigin = { source: 'conclave://line', externalId: imported.id, label: imported.title, nodeId: remoteNode }
    const conversation = await primary.call('conversations.create', {
      ...byNode, agent: 'pi', deferStart: true, projectPaths: [b.sampleRepo],
      origin: peerOrigin, peerCliEnabled: false, peerCliTargets: peerTargets
    })
    assert.equal(conversation.nodeId, remoteNode)
    assert.equal(conversation.spaceId, 'default')
    assert.ok(conversation.remoteId !== conversation.id)
    assert.equal(conversation.workspacePath, await realpath(b.sampleRepo))
    const id = conversation.id
    const peerSettings = (row) => ({ origin: row.origin, enabled: row.peerCliEnabled, targets: row.peerCliTargets })
    assert.deepEqual(peerSettings(await secondary.call('conversations.get', { id: conversation.remoteId })), {
      origin: peerOrigin, enabled: false, targets: peerTargets
    })
    const updatedTargets = [{ nodeId: 'local', agent: 'pi' }]
    const updatedPeerSettings = { origin: peerOrigin, enabled: true, targets: updatedTargets }
    assert.deepEqual(peerSettings(await primary.call('conversations.setPeerCli', { id, enabled: true, targets: updatedTargets })), updatedPeerSettings)
    const deltas = []
    const subscribers = []
    const gitChanges = []
    primary.on('git.changed', (event) => gitChanges.push(event.nodeId))
    primary.on('conversations.chatDelta', (event) => { if (event.conversationId === id) deltas.push(event) })
    primary.on('conversations.chatItems', (event) => { if (event.conversationId === id) subscribers.push(...event.items) })
    await primary.call('conversations.watchChat', { id })
    await primary.call('conversations.submit', { id, text: 'federation first turn', ref: randomUUID() })
    await until(() => subscribers.some(assistant('Pi: federation first turn')), 'streamed assistant completion')
    assert.ok(deltas.some((event) => event.append === 'federation first turn'))
    await readyTurn(primary, id, 'Pi: federation first turn')
    await until(() => gitChanges.includes(remoteNode), 'remote Git Graph invalidation')
    const [anchor] = await primary.call('conversations.branches', { id, includeRepository: true })
    assert.equal(anchor.repository, conversation.workspacePath)
    assert.ok(anchor.anchorCommit && anchor.anchorCommit === anchor.resolvedCommit)
    const newModel = 'fixture/alternate'
    await primary.call('conversations.setOption', { id, option: 'model', value: newModel })
    await primary.call('conversations.send', { id, text: 'federation second turn' })
    await readyTurn(primary, id, 'Pi: federation second turn')
    assert.equal((await secondary.call('conversations.get', { id: conversation.remoteId })).chatOptions.model, newModel)
    assert.ok((await secondary.call('conversations.get', { id: conversation.remoteId })).sessionId)
    assert.ok((await primary.call('conversations.list', byNode)).some((entry) => entry.id === id))
    assert.ok(!(await primary.call('conversations.list', { spaceId: otherSpace.id })).some((entry) => entry.id === id))

    await primary.call('sessions.write', { ...sessionRef, data: "sleep 1; printf 'OFFLINE-%s\\n' $((6*7))\r" })
    process.kill(b.corePid, 'SIGKILL')
    await secondary.closed
    const offline = await until(async () => {
      const node = (await primary.call('nodes.list', { spaceId: 'default' })).find((item) => item.id === remoteNode)
      return node?.status === 'offline' && node
    }, 'offline node status')
    assert.equal((await primary.call('conversations.get', { id })).nodeOffline, true)
    assert.ok((await primary.call('conversations.watchChat', { id })).items.some(assistant('Pi: federation second turn')))
    assert.ok((await primary.call('terminals.list', byNode)).some((item) => item.id === terminal.id && item.nodeOffline))
    await assert.rejects(primary.call('sessions.write', { ...sessionRef, data: 'echo blocked\r' }))
    await assert.rejects(primary.call('conversations.send', { id, text: 'offline message is blocked' }))
    const restartedB = await resume('secondary')
    assert.notEqual(restartedB.corePid, b.corePid)
    assert.equal(restartedB.daemonPid, b.daemonPid)
    secondary = await refresh('secondary')
    await until(async () => (await primary.call('nodes.list', { spaceId: 'default' })).some((node) => node.id === remoteNode && node.status === 'online'), 'automatic reconnection')
    assert.equal((await primary.call('conversations.get', { id })).remoteId, conversation.remoteId)
    await until(() => output.join('').includes('OFFLINE-42'), 'PTY replay notification across secondary restart')

    const managedTransport = {
      ...fallbackTransport, url: secondaryUrl, fallbackUrls: [refusedUrl],
      sshTarget: { host: 'external-forward.invalid', remotePort: Number(new URL(secondaryUrl).port), manageTunnel: true }
    }
    assert.equal((await primary.call('nodes.save', { ...node, transport: managedTransport })).hasCredential, true)
    const externalTunnel = await primary.call('nodes.inspect', nodeRef)
    assert.equal(externalTunnel.status, 'online')
    assert.equal(externalTunnel.core.activeUrl, secondaryUrl)
    assert.equal(externalTunnel.tunnelState, 'active')

    process.kill(a.corePid, 'SIGKILL')
    await primary.closed
    const restartedA = await resume('primary')
    assert.notEqual(restartedA.corePid, a.corePid)
    assert.equal(restartedA.daemonPid, a.daemonPid)
    primary = await refresh('primary')
    const recoveredEndpoint = await until(async () => {
      const current = await primary.call('nodes.get', nodeRef)
      return current.status === 'online' && current.activeUrl === secondaryUrl && current.tunnelState === 'active' && current
    }, 'endpoint and existing listener recovery after primary restart')
    assert.equal(recoveredEndpoint.hasCredential, true)
    assert.deepEqual(recoveredEndpoint.transport, managedTransport)
    listenTerminal()
    assert.ok((await primary.call('terminals.list', byNode)).some((item) => item.id === terminal.id && item.remoteId === terminal.remoteId))
    assert.ok((await primary.call('conversations.list', byNode)).some((item) => item.id === id && item.remoteId === conversation.remoteId))
    assert.deepEqual(peerSettings(await secondary.call('conversations.get', { id: conversation.remoteId })), updatedPeerSettings)
    assert.deepEqual(peerSettings(await primary.call('conversations.get', { id })), updatedPeerSettings)
    await until(async () => (await primary.call('sessions.attach', sessionRef)).buffer.includes('OFFLINE-42'), 'PTY replay across primary restart')
    await primary.call('sessions.write', { ...sessionRef, data: "printf 'REATTACHED-%s\\n' $((6*7))\r" })
    await until(() => output.join('').includes('REATTACHED-42'), 'live I/O after primary and secondary restart')
    await primary.call('conversations.send', { id, text: 'federation after reconnect' })
    await readyTurn(primary, id, 'Pi: federation after reconnect')

    const handedOff = await primary.call('conversations.handoff', {
      id, nodeId: 'local', agent: 'pi', note: 'Please resume across nodes', stopRunning: false, projectPaths: [a.sampleRepo]
    })
    assert.notEqual(handedOff.id, id)
    assert.equal(handedOff.spaceId ?? 'default', 'default')
    assert.equal(handedOff.workspacePath, await realpath(a.sampleRepo))
    assert.ok(!handedOff.nodeId || handedOff.nodeId === 'local')
    const handoffEvidence = await until(async () => {
      const { items } = await primary.call('conversations.watchChat', { id: handedOff.id })
      return items.find((item) => item.kind === 'assistant' && !item.streaming && item.text.includes('Please resume across nodes') && item.text.includes('federation second turn'))
    }, 'local collaboration reply containing remote context')
    assert.equal((await primary.call('conversations.stop', { id })).nodeId, remoteNode)
    assert.equal((await secondary.call('conversations.get', { id: conversation.remoteId })).sessionId, null)

    await primary.call('sessions.write', { ...sessionRef, data: 'exit 7\r' })
    await until(() => exits.includes(7), 'forwarded terminal exit')
    await primary.call('terminals.close', { id: terminal.id })
    assert.ok(!(await secondary.call('terminals.list', {})).some(({ id }) => id === terminal.remoteId))
    const live = await primary.call('terminals.open', { cwd: b.sampleRepo, ...byNode })
    const liveRemote = (await secondary.call('terminals.list', {})).find((item) => item.id === live.remoteId)
    evidenceIds = {
      node: remoteNode, conversation: { id, remoteId: conversation.remoteId }, imported: { id: imported.id, remoteId: imported.remoteId },
      terminal: { id: live.id, remoteId: live.remoteId, remoteSession: liveRemote.sessionId }, handoff: handedOff.id
    }
    await writeJson(path.join(evidence, 'rpc-result.json'), {
      ...evidenceIds, inspected, offline, output, exits, deltas, handoffEvidence, peerInventory, peerSettings: updatedPeerSettings,
      endpoints: { failedOver, revoked, externalTunnel, recoveredEndpoint }
    })
  } finally {
    primary.close()
    secondary.close()
  }
})

const primary = await json(path.join(evidence, 'primary', 'db-and-git-snapshot.json'))
const secondary = await json(path.join(evidence, 'secondary', 'db-and-git-snapshot.json'))
assert.ok(primary.database.exists && secondary.database.exists)
assert.ok(primary.database.tables.federated_routes.rows.some((row) => JSON.stringify(row).includes(evidenceIds.conversation.remoteId)))
const nodeRow = primary.database.tables.nodes.rows.find((row) => row.id === evidenceIds.node)
assert.ok(nodeRow)
const { endpoints } = await json(path.join(evidence, 'rpc-result.json'))
assert.deepEqual(JSON.parse(nodeRow.transport_json), endpoints.recoveredEndpoint.transport)
for (const field of ['activeUrl', 'tunnelState', 'tunnelError', 'hasCredential']) assert.ok(!Object.hasOwn(nodeRow, field))
assert.ok(secondary.database.tables.conversations.rows.some((row) => row.id === evidenceIds.conversation.remoteId))
assert.ok(secondary.database.tables.session_imports.rows.some((row) => row.conversation_id === evidenceIds.imported.remoteId))
assert.ok(primary.database.tables.conversations.rows.some((row) => row.id === evidenceIds.handoff))
assert.ok(secondary.daemonSessions.sessions.some((session) => session.sessionId === evidenceIds.terminal.remoteSession && session.io === 'pty'))
console.log('federation-rpc: passed · authenticated pairing · endpoint failover and credential changes · existing tunnel recovery · scoped session imports · live PTY · Pi streaming · peer CLI inventory and settings · restart both cores · handoff · SQLite and daemon · ' + evidence)
