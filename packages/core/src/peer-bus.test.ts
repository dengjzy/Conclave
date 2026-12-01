import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createRpcClient,
  peerRpcMethods,
  type PeerBinding,
  type RpcConnection,
  type RpcParsedParams
} from '@conclave/protocol'
import { ChatHost, type ChatStage, type PeerChatObserver, type PeerWriteGate } from './chat-host'
import { AttachmentStore } from './attachment-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { createMcpHandler } from './mcp-server'
import { peerToolsOverCore } from './mcp-peer-tools'
import { OutboxStore } from './outbox-store'
import { OutboxWorker } from './outbox-worker'
import { PeerBus } from './peer-bus'
import { CoreDatabase } from './core-database'
import { readStepRun, readWorkRun } from './run-records'
import { recomputeStepAndRunState } from './run-state'
import { ChatLog } from './chat-log'

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'conclave-peers-'))
  const tasks = new CoreDatabase(path.join(root, 'conclave.db'))
  const db = tasks.database()
  const outbox = new OutboxStore(db)
  const worker = new OutboxWorker(outbox)
  const daemon = fakeChatDaemon()
  const reply = daemon.reply
  daemon.reply = () => {}
  let observer: PeerChatObserver | undefined
  const host = new ChatHost(daemon, root, new AttachmentStore(root), {
    peer: { turn: (...args) => observer?.turn(...args), exit: (stage) => observer?.exit(stage) },
    items() {},
    delta() {},
    messages() {},
    provider() {},
    activity() {},
    offset() {},
    usage() {}
  })
  daemon.deliver = (event) => {
    if (event.event === 'data') host.handleData(event.sessionId, event.offset, event.data)
    if (event.event === 'exit') host.handleExit(event.sessionId, event.exitCode)
  }
  const runId = randomUUID()
  const def = {
    id: 'duet',
    name: 'duet',
    peerPolicy: { enabled: true },
    steps: [
      {
        key: 'work',
        title: 'work',
        kind: 'parallel',
        lanes: ['dev', 'tester'].map((key) => ({ key, title: key, agent: {} }))
      }
    ]
  }
  db.prepare(
    `INSERT INTO work_runs(id,space_id,workflow_id,request_id,status,data_json,created_at,updated_at)
    VALUES(?,'demo','duet',?,'running',?,1,1)`
  ).run(runId, randomUUID(), JSON.stringify({ workflowSnapshot: def }))
  async function lane(peerId: string, active: boolean) {
    const stepRunId = randomUUID(),
      conversationId = randomUUID()
    const workspacePath = path.join(root, peerId)
    mkdirSync(workspacePath)
    const { sessionId } = await daemon.request('spawnPipe', {
      command: 'claude',
      args: [],
      cwd: workspacePath,
      env: {}
    })
    const stage: ChatStage = {
      conversationId,
      stageId: randomUUID(),
      agent: 'claude',
      options: { cwd: workspacePath, extraDirs: [], resume: null }
    }
    await host.open(stage, sessionId, 0, true)
    db.prepare(
      `INSERT INTO step_runs(id,run_id,space_id,step_key,lane_key,attempt,status,host_node_id,peer_id,peer_state,conversation_id,started_at)
      VALUES(?,?,'demo','work',?,1,?,'local',?,?,?,1)`
    ).run(
      stepRunId,
      runId,
      peerId,
      active ? 'running' : 'waiting_peer',
      peerId,
      active ? 'active' : 'idle',
      conversationId
    )
    const binding: PeerBinding = { runId, stepRunId, conversationId, peerId }
    return { binding, stage, sessionId, workspacePath }
  }
  const dev = await lane('dev', true)
  const tester = await lane('tester', false)
  const stageFor = (conversationId: string) => {
    const match = [dev, tester].find((lane) => lane.binding.conversationId === conversationId)
    if (!match) throw new Error('unknown-test-conversation')
    return match
  }
  const port = {
    observePeerChat: (sink: PeerChatObserver) => {
      observer = sink
    },
    stages: (id: string) => [{ id: stageFor(id).stage.stageId }],
    get: (id: string) => ({ workspacePath: stageFor(id).workspacePath, projectPaths: [] }),
    prepare: async () => {},
    sendPeer: async (id: string, text: string, ref: string, gate: PeerWriteGate) => {
      await port.prepare()
      await host.sendPeer(id, text, ref, gate)
    }
  }
  const bus = new PeerBus(outbox, worker, port, root, path.join(root, 'snapshots'))
  const request = (
    from: PeerBinding,
    toPeer: string,
    key: string,
    outputs: RpcParsedParams<'peer.send'>['outputs'] = []
  ) => ({
    ...from,
    toPeer,
    body: key,
    idempotencyKey: key,
    artifactIds: [],
    outputs
  })
  const status = (id: string) => db.prepare('SELECT status FROM peer_messages WHERE id=?').get(id)?.status
  const step = (id: string) => readStepRun(db, id)
  const run = () => readWorkRun(db, runId)
  const state = (peer: PeerBinding, state: 'idle' | 'active') => {
    db.prepare('UPDATE step_runs SET peer_state=? WHERE id=?').run(state, peer.stepRunId)
    recomputeStepAndRunState(db, runId, peer.stepRunId)
  }
  async function mcp(binding: PeerBinding, name: string, args: unknown) {
    const client = createRpcClient((raw) => {
      const { id, method, params } = JSON.parse(raw)
      const call = async () => {
        if (method === 'peer.send') return bus.send(peerRpcMethods['peer.send'].params.parse(params))
        if (method === 'peer.done') return bus.done(peerRpcMethods['peer.done'].params.parse(params))
        return bus.list(peerRpcMethods['peer.list'].params.parse(params))
      }
      void call().then(
        (result) => client.receive(JSON.stringify({ id, jsonrpc: '2.0', result })),
        (error) =>
          client.receive(JSON.stringify({ id, jsonrpc: '2.0', error: { code: -32000, message: String(error) } }))
      )
    })
    const connection: RpcConnection = { ...client, features: [], close() {}, closed: Promise.resolve() }
    const handle = createMcpHandler({
      preview: async () => {},
      peer: peerToolsOverCore(async (work) => work(connection), binding)
    })
    return handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }))
  }
  return {
    root,
    db,
    outbox,
    worker,
    daemon,
    reply,
    host,
    port,
    bus,
    runId,
    dev,
    tester,
    request,
    status,
    step,
    run,
    state,
    mcp,
    close: async () => {
      await worker.close()
      tasks.close()
      rmSync(root, { recursive: true, force: true })
    }
  }
}

describe('Phase A peer bus through Outbox, MCP and ChatHost', () => {
  let f: Awaited<ReturnType<typeof fixture>>
  beforeEach(async () => {
    f = await fixture()
  })
  afterEach(async () => {
    await f.close()
  })

  it('publishes two image revisions and a failure log from zero artifacts, then converges', async () => {
    const { dev, tester, db, worker, request, run, daemon, reply } = f
    const sendFile = async (from: typeof dev, to: typeof dev, outputName: string, body: string, content: string) => {
      const file = path.join(from.workspacePath, outputName)
      writeFileSync(file, content)
      const req = request(from.binding, to.binding.peerId, body, [
        { outputName, path: file, kind: 'file', title: outputName }
      ])
      const { toPeer, idempotencyKey, outputs } = req
      const result = await f.mcp(from.binding, 'conclave_peer_send', { toPeer, idempotencyKey, body, outputs })
      expect(result?.result).toMatchObject({ isError: false })
      await worker.drain()
    }
    expect(db.prepare('SELECT COUNT(*) n FROM artifacts').get()?.n).toBe(0)
    await sendFile(dev, tester, 'image', 'build-1', 'one')
    daemon.emit(tester.sessionId, {
      type: 'assistant',
      message: { id: 'turn-1', content: [{ type: 'text', text: 'testing' }] },
      parent_tool_use_id: null
    })
    expect(f.step(tester.binding.stepRunId).status).toBe('running')
    f.state(dev.binding, 'idle')
    await sendFile(tester, dev, 'log', 'failed', 'bad image')
    reply(tester.sessionId, 'failure report')
    daemon.emit(dev.sessionId, {
      type: 'assistant',
      message: { id: 'turn-2', content: [{ type: 'text', text: 'fixing' }] },
      parent_tool_use_id: null
    })
    await sendFile(dev, tester, 'image', 'build-2', 'two')
    reply(dev.sessionId, 'new build')
    reply(tester.sessionId, 'passed')
    expect(run().status).toBe('succeeded')
    const files = db.prepare('SELECT output_name,revision,uri_or_path FROM artifacts ORDER BY rowid').all()
    expect(files.map((row) => [row.output_name, row.revision, readFileSync(String(row.uri_or_path), 'utf8')])).toEqual([
      ['image', 1, 'one'],
      ['log', 1, 'bad image'],
      ['image', 2, 'two']
    ])
    expect(db.prepare("SELECT COUNT(*) n FROM peer_messages WHERE status='delivered'").get()?.n).toBe(3)
    expect(run().hopsUsed).toBe(3)
  })

  it('returns exact last-hop replays after completion and rejects different original paths before charging', async () => {
    const { dev, tester, db, bus, request, run, worker } = f
    db.prepare('UPDATE work_runs SET max_hops=1 WHERE id=?').run(f.runId)
    const file = path.join(dev.workspacePath, 'a')
    writeFileSync(file, 'same bytes')
    const original = request(dev.binding, 'tester', 'last', [
      { outputName: 'image', kind: 'file', path: file, title: 'output' }
    ])
    const one = await bus.send(original)
    await worker.drain()
    rmSync(file)
    db.prepare("UPDATE step_runs SET status='succeeded',peer_state='done' WHERE id=?").run(dev.binding.stepRunId)
    expect(await bus.send(original)).toMatchObject({
      messageId: one.messageId,
      hopNumber: 1,
      publishedArtifactIds: one.publishedArtifactIds
    })
    await expect(
      bus.send({
        ...original,
        outputs: original.outputs.map((out) => ({ ...out, path: path.join(dev.workspacePath, 'b') }))
      })
    ).rejects.toThrow('peer-idempotency-conflict')
    await expect(bus.send(request(dev.binding, 'tester', 'new-key'))).rejects.toThrow('peer-step-not-active')
    expect(() => bus.done({ ...tester.binding, summary: 'done', discardPending: true })).toThrow(
      'peer-delivery-in-flight'
    )
    expect(run().hopsUsed).toBe(1)
  })

  it('claims only the head, attributes receipt by stage and ref, and waits until that turn settles before m2', async () => {
    const { dev, tester, bus, request, status, worker, daemon, reply } = f
    const [m1, m2] = await Promise.all(['m1', 'm2'].map((key) => bus.send(request(dev.binding, 'tester', key))))
    await worker.drain()
    expect([status(m1!.messageId), status(m2!.messageId)]).toEqual(['delivering', 'queued'])
    daemon.emit(tester.sessionId, { type: 'system', subtype: 'status', status: null })
    expect(status(m1!.messageId)).toBe('delivering')
    daemon.emit(tester.sessionId, {
      type: 'assistant',
      message: { id: 'answer', content: [{ type: 'text', text: 'working' }] },
      parent_tool_use_id: null
    })
    await worker.drain()
    expect([status(m1!.messageId), status(m2!.messageId)]).toEqual(['delivered', 'queued'])
    expect(f.step(tester.binding.stepRunId).status).toBe('running')
    reply(tester.sessionId, 'settled')
    await worker.drain()
    expect(status(m2!.messageId)).toBe('delivering')
    const stream = (event: object) => daemon.emit(tester.sessionId, { type: 'stream_event', event })
    stream({ type: 'message_start', message: { id: 'answer' } })
    stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'late bytes' } })
    expect(status(m2!.messageId)).toBe('delivering')
    daemon.emit(tester.sessionId, {
      type: 'assistant',
      uuid: 'replayed-envelope',
      message: { id: 'answer', content: [{ type: 'text', text: 'stale response' }] },
      parent_tool_use_id: null
    })
    expect(status(m2!.messageId)).toBe('delivering')
    const numWrites = daemon.written(tester.sessionId).length
    bus.recover()
    expect(status(m2!.messageId)).toBe('uncertain')
    expect(f.run().status).toBe('waiting_verification')
    bus.sweep()
    await worker.drain()
    expect(daemon.written(tester.sessionId)).toHaveLength(numWrites)
    stream({ type: 'message_start', message: { id: 'next-answer' } })
    stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'received' } })
    expect(status(m2!.messageId)).toBe('delivered')
  })

  it('leaves the message queued when the selected live stage was superseded during preparation', async () => {
    const { dev, tester, db, bus, request, worker, daemon, port } = f
    const stages = port.stages
    const replacement = randomUUID()
    port.prepare = async () => {
      port.stages = (id) => [...stages(id), { id: replacement }]
    }
    const writes = daemon.written(tester.sessionId).length
    const m = await bus.send(request(dev.binding, 'tester', 'new stage'))
    await worker.drain()
    expect(db.prepare('SELECT status,delivered_stage_id FROM peer_messages WHERE id=?').get(m.messageId)).toMatchObject(
      {
        status: 'queued',
        delivered_stage_id: null
      }
    )
    expect(daemon.written(tester.sessionId)).toHaveLength(writes)
  })

  it('revokes a claim during asynchronous preparation when the board is released', async () => {
    const { dev, tester, db, bus, request, worker, daemon, port } = f
    const id = tester.binding.stepRunId
    db.prepare(
      "INSERT INTO nodes(id,label,transport_json,lease_mode,created_at,updated_at) VALUES('rig','rig','{}','exclusive',1,1)"
    ).run()
    db.prepare(`UPDATE step_runs SET lease_node_ids_json='["rig"]' WHERE id=?`).run(id)
    db.prepare(
      "INSERT INTO node_leases(id,node_id,run_id,step_run_id,holder_label,status,acquired_at,heartbeat_at,expires_at) VALUES(?,'rig',?,?,'tester','active',1,1,100)"
    ).run(randomUUID(), f.runId, id)
    let release!: () => void
    const wait = new Promise<void>((res) => {
      release = res
    })
    port.prepare = () => wait
    const written = daemon.written(tester.sessionId).length
    const m = await bus.send(request(dev.binding, 'tester', 'wait'))
    expect(f.status(m.messageId)).toBe('delivering')
    db.prepare("UPDATE node_leases SET status='released',released_at=2 WHERE step_run_id=?").run(id)
    recomputeStepAndRunState(db, f.runId, id)
    expect(f.status(m.messageId)).toBe('queued')
    db.prepare('UPDATE step_runs SET human_pending=1 WHERE id=?').run(id)
    recomputeStepAndRunState(db, f.runId, id)
    expect(f.step(id).status).toBe('waiting_human')
    db.prepare('UPDATE step_runs SET human_pending=0 WHERE id=?').run(id)
    recomputeStepAndRunState(db, f.runId, id)
    expect(f.step(id).status).toBe('waiting_node')
    release()
    await worker.drain()
    bus.sweep()
    await worker.drain()
    expect(daemon.written(tester.sessionId)).toHaveLength(written)
    expect(
      ChatLog.of(f.root, tester.stage.conversationId, tester.stage.stageId)
        .read()
        .records.some((r) => r.dir === 'out' && r.ref === 'peer:' + m.messageId)
    ).toBe(false)
    db.prepare("UPDATE node_leases SET status='active', released_at=NULL WHERE step_run_id=?").run(id)
    recomputeStepAndRunState(db, f.runId, id)
    bus.sweep()
    await worker.drain()
    expect(f.status(m.messageId)).toBe('delivering')
    expect(daemon.written(tester.sessionId)).toHaveLength(written + 1)
  })

  it('keeps uncertain orthogonal to a human pause and never revives a cancelled or replaced recipient', async () => {
    const { dev, tester, db, bus, request, daemon, worker } = f
    const id = tester.binding.stepRunId
    const m = await bus.send(request(dev.binding, 'tester', 'interrupt'))
    await worker.drain()
    db.prepare('UPDATE step_runs SET human_pending=1,node_verification_pending=1 WHERE id=?').run(id)
    recomputeStepAndRunState(db, f.runId, id)
    daemon.exit(tester.sessionId, 1)
    expect(f.status(m.messageId)).toBe('uncertain')
    expect(f.step(id).status).toBe('waiting_human')
    db.prepare('UPDATE step_runs SET human_pending=0 WHERE id=?').run(id)
    recomputeStepAndRunState(db, f.runId, id)
    expect(f.step(id).status).toBe('waiting_verification')
    db.prepare("UPDATE step_runs SET status='cancelled' WHERE id=?").run(id)
    const log = ChatLog.of(f.root, tester.stage.conversationId, tester.stage.stageId)
    log.append([
      { dir: 'in', at: 2, frame: {}, peerTurn: { ref: 'peer:' + m.messageId, settled: false, failed: false } }
    ])
    bus.recover()
    expect(f.status(m.messageId)).toBe('delivered')
    expect(f.step(id).status).toBe('cancelled')
  })

  it('rolls back rejected mail and its bounce on a failed final done guard', async () => {
    const { dev, tester, db, bus, request, worker } = f
    f.state(tester.binding, 'active')
    const m = await bus.send(request(dev.binding, 'tester', 'inbox'))
    await worker.drain()
    expect(f.status(m.messageId)).toBe('queued')
    const done = { ...tester.binding, summary: 'finished', discardPending: true }
    expect(() => bus.done({ ...done, discardPending: false })).toThrow('peer-has-pending-messages')
    db.exec(`CREATE TEMP TRIGGER cancel_on_rejection AFTER UPDATE OF status ON peer_messages WHEN NEW.status='rejected'
      BEGIN UPDATE step_runs SET status='cancelled' WHERE id=NEW.to_step_run_id; END`)
    expect(() => bus.done(done)).toThrow('peer-step-not-active')
    expect(f.status(m.messageId)).toBe('queued')
    expect(db.prepare("SELECT COUNT(*) n FROM peer_messages WHERE from_peer='system'").get()?.n).toBe(0)
    expect(f.step(tester.binding.stepRunId).status).toBe('running')
    db.exec('DROP TRIGGER cancel_on_rejection')
    bus.done(done)
    expect(f.status(m.messageId)).toBe('rejected')
    expect(db.prepare("SELECT to_step_run_id FROM peer_messages WHERE from_peer='system'").get()?.to_step_run_id).toBe(
      dev.binding.stepRunId
    )
    expect(f.step(tester.binding.stepRunId).status).toBe('succeeded')
    const writes = f.daemon.written(tester.sessionId).length
    f.outbox.enqueue({
      laneKey: 'peer:' + tester.binding.stepRunId,
      type: 'peer.deliver',
      payload: { messageId: m.messageId }
    })
    await worker.drain()
    expect(f.daemon.written(tester.sessionId)).toHaveLength(writes)
  })
  it.each(['receipt first', 'lease first'])('converges orthogonal lease and receipt evidence, %s', async (order) => {
    const { dev, tester, db, bus, request, worker, daemon } = f
    const id = tester.binding.stepRunId
    const m = await bus.send(request(dev.binding, 'tester', 'one'))
    await worker.drain()
    bus.recover()
    db.prepare(
      "INSERT INTO nodes(id,label,transport_json,lease_mode,created_at,updated_at) VALUES('rig','board','{}','exclusive',0,0)"
    ).run()
    db.prepare(
      `UPDATE step_runs SET lease_node_ids_json='["rig"]',node_verification_pending=1,human_pending=1 WHERE id=?`
    ).run(id)
    db.prepare(
      `INSERT INTO node_leases(id,node_id,run_id,step_run_id,holder_label,status,acquired_at,heartbeat_at,expires_at)
      VALUES(?,'rig',?,?,'test','unverified',0,0,999)`
    ).run(randomUUID(), f.runId, id)
    const held = () => {
      db.prepare("UPDATE node_leases SET status='active' WHERE step_run_id=?").run(id)
      db.prepare('UPDATE step_runs SET node_verification_pending=0 WHERE id=?').run(id)
      recomputeStepAndRunState(db, f.runId, id)
    }
    const ack = () =>
      daemon.emit(tester.sessionId, {
        type: 'assistant',
        message: { id: 'answer', content: [{ type: 'text', text: 'received' }] },
        parent_tool_use_id: null
      })
    recomputeStepAndRunState(db, f.runId, id)
    if (order === 'receipt first') ack()
    else held()
    expect(f.step(id).status).toBe('waiting_human')
    db.prepare('UPDATE step_runs SET human_pending=0 WHERE id=?').run(id)
    recomputeStepAndRunState(db, f.runId, id)
    expect(f.step(id).status).toBe('waiting_verification')
    if (order === 'receipt first') held()
    else ack()
    expect(f.status(m.messageId)).toBe('delivered')
    expect(f.step(id)).toMatchObject({
      status: 'running',
      peerState: 'active',
      humanPending: false,
      nodeVerificationPending: false
    })
    expect(f.run().status).toBe('running')
  })

  it('ignores an uncertain obsolete attempt when the current lanes finish, and accepts its late receipt separately', async () => {
    const { dev, tester, db, bus, request, worker, daemon } = f
    const old = tester.binding.stepRunId
    const m = await bus.send(request(dev.binding, 'tester', 'old attempt'))
    await worker.drain()
    bus.recover()
    const next = randomUUID()
    db.prepare("UPDATE step_runs SET status='cancelled',ended_at=2 WHERE id=?").run(old)
    db.prepare(
      `INSERT INTO step_runs(id,run_id,space_id,step_key,lane_key,attempt,status,host_node_id,peer_id,peer_state,started_at)
      VALUES(?,?,'demo','work','tester',2,'succeeded','local','tester','done',3)`
    ).run(next, f.runId)
    recomputeStepAndRunState(db, f.runId, next)
    bus.done({ ...dev.binding, summary: 'finished', discardPending: false })
    expect(f.run().status).toBe('succeeded')
    expect(f.status(m.messageId)).toBe('uncertain')
    daemon.emit(tester.sessionId, {
      type: 'assistant',
      message: { id: 'late', content: [{ type: 'text', text: 'already ran' }] },
      parent_tool_use_id: null
    })
    expect(f.status(m.messageId)).toBe('delivered')
    expect(f.step(old).status).toBe('cancelled')
    expect(f.step(next).status).toBe('succeeded')
    expect(f.run().status).toBe('succeeded')
  })

  it('charges simultaneous duplicate output publication once, validates artifact scope, and limits options to the bound peer', async () => {
    const { dev, bus, db, request, worker } = f
    const file = path.join(dev.workspacePath, 'one')
    writeFileSync(file, 'first version')
    const req = request(dev.binding, 'tester', 'duplicate', [
      { kind: 'file', outputName: 'one', title: 'out', path: file }
    ])
    const [a, b] = await Promise.all([bus.send(req), bus.send(req)])
    await worker.drain()
    expect(a.messageId).toBe(b.messageId)
    expect(db.prepare('SELECT COUNT(*) n FROM artifacts').get()?.n).toBe(1)
    expect(f.run().hopsUsed).toBe(1)
    const outside = path.join(f.root, 'private')
    writeFileSync(outside, 'private')
    await expect(
      bus.send({ ...req, idempotencyKey: 'outside', outputs: req.outputs.map((o) => ({ ...o, path: outside })) })
    ).rejects.toThrow('artifact-outside-workspace')
    await expect(bus.send({ ...req, idempotencyKey: 'wrong', artifactIds: [randomUUID()] })).rejects.toThrow(
      'peer-artifact-out-of-scope'
    )
    await expect(bus.send({ ...req, conversationId: f.tester.binding.conversationId })).rejects.toThrow(
      'peer-binding-invalid'
    )
    expect(f.run().hopsUsed).toBe(1)
    expect(await f.mcp(dev.binding, 'conclave_peer_list', { runId: randomUUID() })).toMatchObject({
      result: { isError: true }
    })
    expect(bus.binding(randomUUID())).toBeNull()
    db.prepare(
      "UPDATE work_runs SET data_json=json_set(data_json,'$.workflowSnapshot.peerPolicy.enabled',json('false')) WHERE id=?"
    ).run(f.runId)
    expect(bus.binding(dev.binding.conversationId)).toBeNull()
    await expect(bus.send(req)).rejects.toThrow('peer-binding-invalid')
  })

  it('isolates peer_done from another run with the same peer names', async () => {
    const { dev, tester, db, bus, request, worker } = f
    const otherRun = randomUUID()
    const otherDev = randomUUID(),
      otherTester = randomUUID()
    db.prepare(
      `INSERT INTO work_runs(id,space_id,workflow_id,request_id,status,data_json,created_at,updated_at)
      SELECT ?,space_id,workflow_id,?,'running',data_json,0,0 FROM work_runs WHERE id=?`
    ).run(otherRun, randomUUID(), f.runId)
    for (const [old, id] of [
      [dev, otherDev],
      [tester, otherTester]
    ] as const) {
      db.prepare(
        `INSERT INTO step_runs(id,run_id,space_id,step_key,lane_key,attempt,status,host_node_id,peer_id,peer_state,conversation_id,started_at)
        SELECT ?,?,space_id,step_key,lane_key,1,'running',host_node_id,peer_id,'active',?,1 FROM step_runs WHERE id=?`
      ).run(id, otherRun, randomUUID(), old.binding.stepRunId)
    }
    const otherMail = randomUUID()
    db.prepare(
      `INSERT INTO peer_messages(id,run_id,space_id,from_step_run_id,from_peer,to_step_run_id,to_peer,hop_number,idempotency_key,
      request_fingerprint,body,status,created_at) VALUES(?,?,'demo',?,'dev',?,'tester',1,'other','other','other','uncertain',0)`
    ).run(otherMail, otherRun, otherDev, otherTester)
    f.state(tester.binding, 'active')
    const own = await bus.send(request(dev.binding, 'tester', 'this run'))
    await worker.drain()
    bus.done({ ...tester.binding, summary: 'finished', discardPending: true })
    expect(f.status(otherMail)).toBe('uncertain')
    expect(f.status(own.messageId)).toBe('rejected')
    expect(f.step(otherTester).status).toBe('running')
  })

  it('rejects the last allowed hop on only the second concurrent new key', async () => {
    const { dev, db, bus, request, run } = f
    db.prepare('UPDATE work_runs SET max_hops=1 WHERE id=?').run(f.runId)
    const attempts = await Promise.allSettled(['a', 'b'].map((key) => bus.send(request(dev.binding, 'tester', key))))
    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(attempts.filter((result) => result.status === 'rejected')).toMatchObject([
      { reason: { reason: 'peer-hop-limit-reached' } }
    ])
    expect(run().hopsUsed).toBe(1)
  })
})
