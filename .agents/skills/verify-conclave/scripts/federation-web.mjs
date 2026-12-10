import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, unlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectRpc } from '../../../../packages/protocol/src/client.ts'
import { externalFile, externalSession, otherSpace, remoteNode, runWithFederation, saveOtherSpace, unusedLoopbackUrl, writeJson } from './fixtures/federation-sandbox.mjs'

const evidence = path.resolve(process.argv[2] ?? await mkdtemp(path.join(os.tmpdir(), 'conclave-federation-web-')))
const python = process.argv[3] ?? 'python3'
const driver = fileURLToPath(new URL('./federation-web.py', import.meta.url))
const prompt = 'Verify the Ubuntu federated workbench'
const followup = 'Confirm our second remote turn'
const handoff = 'Continue the verified Ubuntu session locally'
const json = async (pathname) => JSON.parse(await readFile(pathname, 'utf8'))
let ids
let receipts
function checkWorkspaceReceipt(receipt, cwd) {
  const workspace = receipt?.items.find(({ source }) => source === 'workspace')
  assert.deepEqual(workspace, { source: 'workspace', label: path.basename(cwd), delivery: 'file', load: 'delivered',
    bytes: Buffer.byteLength(cwd), sha256: createHash('sha256').update(cwd).digest('hex').slice(0, 12) })
  assert.ok(!JSON.stringify(receipt).includes(cwd))
}

await runWithFederation(evidence, async ({ a, b, externalProject, resume, refresh }) => {
  const primary = await connectRpc(a.wsUrl)
  let secondary = await connectRpc(b.wsUrl)
  try {
    await saveOtherSpace(primary)
    await primary.call('chatCommands.save', { name: 'pairing-check', description: '', prompt: 'Check the pairing', projectPath: null })
    // Fixture setup stays on the secondary. The browser pairs it and only connects to the primary.
    await writeJson(path.join(b.home, 'exits.json'), { actions: [
      { id: 'fixture', label: 'Remote fixture exit', kind: 'command', command: [process.execPath, '-e', 'console.log("Remote exit ran")'] }
    ] })
    const terminalProof = path.join(b.sampleRepo, 'federation-terminal-proof.txt')
    const refusedUrl = await unusedLoopbackUrl()
    const config = {
      url: a.url, primaryPort: a.port, otherSpaceId: otherSpace.id, remoteNode, externalSession, externalProject, refusedUrl,
      remote: { url: new URL(b.url).origin, token: b.token }, terminalProof, prompt, followup, handoff,
      externalTranscript: externalFile(b, 'fixture'),
      remoteCatalogFile: path.join(b.home, 'profile', '.opencode', 'bin', 'catalog.json')
    }
    await new Promise((resolve, reject) => {
      const process = spawn(python, [driver, '--out', evidence], { stdio: ['pipe', 'inherit', 'inherit'] })
      process.once('error', reject)
      process.stdin.once('error', reject)
      process.once('exit', (code, signal) => {
        if (code === 0) resolve()
        else reject(new Error(`Playwright journey exited with ${code ?? signal}`))
      })
      process.stdin.end(JSON.stringify(config))
    })
    assert.equal((await readFile(terminalProof, 'utf8')).trim(), 'FEDERATION-42')
    const nodes = await primary.call('nodes.list', { spaceId: 'default' })
    const paired = nodes.find((node) => node.label === remoteNode)
    assert.ok(paired?.hasCredential)
    assert.deepEqual(paired.transport.fallbackUrls, [refusedUrl])
    assert.deepEqual(paired.transport.sshTarget, { host: 'fixture-ssh', remotePort: 43551, manageTunnel: true })
    const spaces = await primary.call('workbenchesV2.list', {})
    assert.equal(spaces.find(({ id }) => id === 'default')?.defaultNodeId, paired.id)
    assert.equal(spaces.find(({ id }) => id === otherSpace.id)?.defaultNodeId, 'local')
    assert.ok(!(await primary.call('nodes.list', { spaceId: otherSpace.id })).some((node) => node.id === paired.id))
    const scope = { nodeId: paired.id, spaceId: 'default' }
    const conversations = await primary.call('conversations.list', scope)
    const { importedId } = await json(path.join(evidence, 'browser-result.json'))
    const imported = conversations.find(({ id }) => id === importedId)
    const { sessions } = await primary.call('sessionImports.list', scope)
    assert.ok(!sessions.some(({ sessionId }) => sessionId === externalSession.id || sessionId === externalSession.missingId))
    for (const fixture of ['fixture', 'missing']) {
      await assert.rejects(readFile(externalFile(b, fixture)), { code: 'ENOENT' })
    }
    const draft = conversations.find((conversation) => conversation.agent === 'pi' && conversation.id !== imported?.id)
    assert.ok(imported?.remoteId && draft?.remoteId)
    assert.ok(draft.peerCliTargets?.some(({ nodeId, agent }) => nodeId === 'local' && agent === 'pi'))
    assert.ok(!draft.peerCliTargets.some(({ nodeId, agent }) => nodeId === paired.id && agent === 'pi'))
    const transcript = await primary.call('conversations.watchChat', { id: draft.id })
    for (const text of [prompt, followup]) {
      assert.ok(transcript.items.some((item) => item.kind === 'assistant' && item.text === 'Pi: ' + text))
    }
    const importedChat = await primary.call('conversations.watchChat', { id: imported.id })
    assert.ok(importedChat.items.some((item) => item.kind === 'assistant' && item.text === externalSession.update))
    const local = (await primary.call('conversations.list', { nodeId: 'local', spaceId: 'default' })).find((item) => item.agent === 'pi')
    assert.ok(local?.id)
    const routedReceipt = await primary.call('conversations.contextReceipt', { id: draft.id })
    const remoteReceipt = await secondary.call('conversations.contextReceipt', { id: draft.remoteId })
    const localReceipt = await primary.call('conversations.contextReceipt', { id: local.id })
    assert.deepEqual(routedReceipt, { ...remoteReceipt, conversationId: draft.id })
    checkWorkspaceReceipt(remoteReceipt, draft.workspacePath)
    checkWorkspaceReceipt(localReceipt, local.workspacePath)
    receipts = { primary: localReceipt, secondary: remoteReceipt }
    const localTranscript = await primary.call('conversations.watchChat', { id: local.id })
    assert.ok(localTranscript.items.some((item) => item.kind === 'assistant' && item.text.includes(handoff) && item.text.includes(followup)))
    assert.ok(!(await primary.call('conversations.list', { spaceId: otherSpace.id })).some(({ id }) => id === draft.id || id === imported.id))
    const terminals = await primary.call('terminals.list', scope)
    const terminal = terminals.find((item) => item.nodeId === paired.id && !item.command)
    assert.ok(terminal?.remoteId)
    const remoteTerminal = (await secondary.call('terminals.list', {})).find(({ id }) => id === terminal.remoteId)
    assert.ok(remoteTerminal)
    const [agentCli] = await primary.call('system.agentCliStatus', { ...scope, agent: 'opencode' })
    const [peerCli] = await secondary.call('system.agentCliStatus', { agent: 'opencode' })
    assert.equal(agentCli.phase, 'succeeded')
    assert.equal(agentCli.currentVersion, '2.0.30')
    assert.ok(terminals.some(item => item.id === agentCli.terminalId && item.remoteId === peerCli.terminalId))
    assert.ok(!(await primary.call('terminals.list', { nodeId: 'local', spaceId: 'default' })).some(item => item.command?.endsWith('opencode upgrade')))
    ids = {
      nodeId: paired.id, importedId: imported.remoteId, chatId: draft.remoteId,
      terminalId: remoteTerminal.id, terminalSession: remoteTerminal.sessionId, handoffId: local.id, remoteUpgradeId: peerCli.terminalId
    }
    const savedCatalog = await secondary.call('conversations.chatCatalog', { agent: 'opencode' })
    assert.ok(savedCatalog?.models.some(model => model.id === 'fixture/recovered'))
    await unlink(config.remoteCatalogFile)
    process.kill(b.corePid, 'SIGTERM')
    await secondary.closed
    await resume('secondary')
    secondary = await refresh('secondary')
    assert.deepEqual(await secondary.call('conversations.chatCatalog', { agent: 'opencode' }), savedCatalog)
    assert.equal(await secondary.call('conversations.chatCatalog', { agent: 'opencode', refresh: true }), null)
    assert.deepEqual(await secondary.call('conversations.chatCatalog', { agent: 'opencode' }), savedCatalog)
  } finally {
    primary.close()
    secondary.close()
  }
}, { fixtureAgentUpgrade: true })

const primary = await json(path.join(evidence, 'primary', 'db-and-git-snapshot.json'))
const secondary = await json(path.join(evidence, 'secondary', 'db-and-git-snapshot.json'))
const persistedCatalog = secondary.database.tables.agent_catalogs.rows.find(row => row.agent === 'opencode' && row.account === 'default')
assert.deepEqual(JSON.parse(persistedCatalog.data).models.map(model => model.id), ['fixture/recovered'])
assert.equal(secondary.database.version, 82)
assert.ok(primary.database.tables.federated_routes.rows.some((row) => JSON.stringify(row).includes(ids.chatId)))
assert.ok(primary.database.tables.conversations.rows.some((row) => row.id === ids.handoffId))
assert.ok(secondary.database.tables.conversations.rows.some((row) => row.id === ids.chatId))
assert.ok(secondary.database.tables.conversations.rows.some((row) => row.id === ids.importedId))
assert.ok(!secondary.database.tables.session_imports.rows.some((row) => row.conversation_id === ids.importedId))
assert.ok(secondary.database.tables.terminals.rows.some((row) => row.id === ids.terminalId))
assert.ok(secondary.daemonSessions.sessions.some((session) => session.sessionId === ids.terminalSession && session.io === 'pty' && !session.exited))
assert.ok(secondary.database.tables.agent_cli_operations.rows.some(row => row.agent === 'opencode' && JSON.parse(row.data).status.terminalId === ids.remoteUpgradeId))
assert.ok(!primary.database.tables.agent_cli_operations.rows.some(row => row.agent === 'opencode'))
for (const [snapshot, receipt] of [[primary, receipts.primary], [secondary, receipts.secondary]]) {
  const stage = snapshot.database.tables.conversation_stages.rows.find((row) => row.id === receipt.stageId)
  assert.deepEqual(JSON.parse(stage.context_receipt_json), receipt)
}
await writeJson(path.join(evidence, 'readback.json'), { ok: true, ...ids, receipts })
console.log('federation-web: passed · two live cores · pairing and remote Agent upgrade · directory import, sync and source deletion · xterm · native Pi and handoff · F5 and two spaces · zero browser errors · SQLite and daemon · ' + evidence)
