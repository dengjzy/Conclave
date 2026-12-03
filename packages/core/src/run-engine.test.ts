import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { AttachmentStore } from './attachment-store'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { ProjectRegistry } from './project-registry'
import { parseWireReplayFixture, wireReplayDaemon } from './wire-replay'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Matter, Node, WorkbenchSpaceV2, WorkflowDefinition } from '@conclave/protocol'
import { RunEngine } from './run-engine'
import { NodeMesh } from './node-mesh'
import { createMeshWorkerServer, MeshWorker } from './mesh-worker'
import { currentSteps, readStepRun, readWorkRun } from './run-records'
import { resolveInputs, registerOutput, pinDigests, protectedInputs } from './workflow-inputs'
import { CoreDatabase } from './core-database'
import { WorkflowCatalog } from './workflow-catalog'
import { openSharedDatabase } from './sqlite-transaction'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function setup() {
  const home = mkdtempSync(path.join(tmpdir(), 'conclave-workflow-'))
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  const open = () => {
    const db = openSharedDatabase(path.join(home, 'conclave.db'))
    new CoreDatabase(db)
    const mesh = new NodeMesh(db, home, { credential: () => 'worker-test' })
    const unused = () => {
      throw new Error('unexpected-chat-call')
    }
    const runChanged = vi.fn()
    const engine = new RunEngine(
      db,
      mesh,
      {
        setWorkflowLaunch: () => {},
        get: unused,
        create: unused,
        send: unused,
        submit: unused,
        continue: unused,
        stop: unused,
        chatPage: unused,
        sentRef: unused
      },
      home,
      runChanged
    )
    return { db, engine, mesh, runChanged, catalog: new WorkflowCatalog(db) }
  }
  return { home, open, ...open() }
}

function buildFlow(build: string[], flashParams: Record<string, unknown>, report: string[]) {
  const fw = { name: 'fw', fromStep: 'build', outputName: 'fw_image' }
  return WorkflowDefinition.parse({
    id: 'release',
    name: 'Release',
    steps: [
      {
        key: 'build',
        kind: 'exec',
        title: 'Build',
        exec: { command: build },
        outputs: [{ name: 'fw_image', kind: 'file' }]
      },
      { key: 'approve', kind: 'gate', title: 'Approve', gate: { prompt: 'Approve image?', pinInputs: [fw] } },
      {
        key: 'flash',
        kind: 'exec',
        title: 'Flash',
        exec: { nodeId: 'board', capabilityId: 'flash', inputs: [fw], requiresGates: ['approve'], params: flashParams },
        outputs: [{ name: 'test_log', kind: 'report' }]
      },
      {
        key: 'report',
        kind: 'exec',
        title: 'Report',
        exec: {
          command: report,
          inputs: [{ name: 'log', fromStep: 'flash', outputName: 'test_log' }],
          params: { log: '{{inputs.log.uriOrPath}}' }
        }
      }
    ]
  })
}

describe('workflow engine', () => {
  it('recovers a lost PUT receipt, keeps a competing run off the board, and dispatches a report from the verified result', async () => {
    const { home, open, db, mesh, engine, catalog, runChanged } = setup()
    const file = (name: string) => path.join(home, name)
    const script = file('capability.cjs')
    writeFileSync(
      script,
      `const fs=require('node:fs'),crypto=require('node:crypto');
const [mode,output,flag,count] = process.argv.slice(2);
(async()=>{let raw='';for await(const chunk of process.stdin) raw+=chunk;const params=JSON.parse(raw);
if(mode==='report'){fs.writeFileSync(output,fs.readFileSync(params.log));return}
let content='approved firmware';
if(mode==='flash'){
 fs.appendFileSync(count,params.image+'\\n'); if(!params.image.includes('/inputs/')) throw Error('missing worker snapshot');
 while(!fs.existsSync(flag)) await new Promise(r=>setTimeout(r,10));
 content=fs.readFileSync(params.image,'utf8')+' tested';
}
fs.writeFileSync(output,content);
console.log(JSON.stringify({outputs:[{outputName:mode==='build'?'fw_image':'test_log',kind:mode==='build'?'file':'report',title:mode,
 uriOrPath:output,digest:crypto.createHash('sha256').update(content).digest('hex')}] }));})().catch(e=>{console.error(e);process.exitCode=1});`
    )
    const flash = [process.execPath, script, 'flash', file('result.txt'), file('continue'), file('executions')]
    const workerDb = new DatabaseSync(':memory:')
    const worker = new MeshWorker(
      workerDb,
      file('worker'),
      Node.parse({
        id: 'worker',
        label: 'Worker',
        transport: { kind: 'local' },
        capabilities: [{ id: 'flash', title: 'Flash', command: flash }]
      })
    )
    const server = createMeshWorkerServer(worker, 'worker-test')
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      workerDb.close()
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('expected listening port')
    mesh.save(
      Node.parse({
        id: 'board',
        label: 'Board',
        transport: { kind: 'http', url: `http://127.0.0.1:${address.port}`, credentialKey: 'test' },
        leaseMode: 'exclusive',
        capabilities: [{ id: 'flash', title: 'Flash', idempotentByCallerRunId: true }]
      })
    )
    catalog.saveWorkflow(
      buildFlow([process.execPath, script, 'build', file('fw')], { image: '{{inputs.fw.uriOrPath}}' }, [
        process.execPath,
        script,
        'report',
        file('report')
      ])
    )
    const matter = catalog.saveMatter(
      Matter.parse({
        id: randomUUID(),
        spaceId: 'default',
        title: 'Firmware',
        stage: 'working',
        createdAt: 0,
        updatedAt: 0
      })
    )
    const start = (requestId: string) =>
      engine.start({ spaceId: 'default', workflowId: 'release', matterId: matter.id, requestId })
    const run = start('A')
    expect(start('A').id).toBe(run.id)
    const other = start('B')
    const step = (runId: string, key: string) => currentSteps(db, runId).find((s) => s.stepKey === key)!
    await engine.tick()
    await engine.tick()
    const gate = engine.approve(step(run.id, 'approve').id)
    expect(Object.keys(gate.approvedGateDigests)).toEqual(['build:_:fw_image'])
    engine.approve(step(other.id, 'approve').id)
    const fetch = globalThis.fetch
    let dropped = false
    const intercept = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const response = await fetch(url, init)
      if (!dropped && String(url).includes('/runs/') && init?.method === 'PUT') {
        dropped = true
        await response.arrayBuffer()
        throw new Error('lost response')
      }
      return response
    })
    runChanged.mockClear()
    await engine.tick()
    expect(runChanged).toHaveBeenCalledWith(other.id)
    expect(dropped).toBe(true)
    expect(step(other.id, 'flash')).toMatchObject({ status: 'waiting_node', leaseNodeIds: ['board'], startedAt: null })
    engine.setHumanPending(step(other.id, 'flash').id, true)
    expect(engine.setHumanPending(step(other.id, 'flash').id, false).status).toBe('waiting_node')
    const firstExternal = step(run.id, 'flash').externalRunId!
    expect(worker.receipt(firstExternal)?.status).toBe('running')
    intercept.mockRestore()
    await expect(engine.cancel(run.id)).rejects.toThrow('external-run-active')
    expect(step(run.id, 'flash')).toMatchObject({ status: 'running', humanPending: false })
    await engine.stopScheduler()
    db.close()
    const recovered = open()
    cleanups.push(() => recovered.db.close())
    await recovered.engine.tick()
    expect(currentSteps(recovered.db, other.id).find((s) => s.stepKey === 'flash')?.status).toBe('waiting_node')
    writeFileSync(file('continue'), '')
    await vi.waitFor(() => expect(worker.receipt(firstExternal)?.status).toBe('succeeded'))
    const flashStep = currentSteps(recovered.db, run.id).find((s) => s.stepKey === 'flash')!
    const repeated = await recovered.mesh.recover(flashStep.id)
    expect(repeated.status).toBe('succeeded')
    expect(await recovered.mesh.recover(flashStep.id)).toEqual(repeated)
    await recovered.engine.tick()
    await recovered.engine.tick()
    expect(readWorkRun(recovered.db, run.id).status).toBe('succeeded')
    expect(readFileSync(file('report'), 'utf8')).toBe('approved firmware tested')
    await recovered.engine.tick()
    const records = recovered.catalog.artifacts({ spaceId: 'default', matterId: matter.id, runId: run.id })
    expect(records.map((a) => [a.outputName, a.revision]).sort()).toEqual([
      ['fw_image', 1],
      ['test_log', 1]
    ])
    expect(currentSteps(recovered.db, run.id).find((s) => s.stepKey === 'flash')?.externalRunId).toBe(firstExternal)
    expect(
      recovered.db.prepare("SELECT count(*) n FROM step_runs WHERE run_id=? AND step_key='flash'").get(run.id)?.n
    ).toBe(1)
    await vi.waitFor(async () => {
      await recovered.engine.tick()
      expect(readWorkRun(recovered.db, other.id).status).toBe('succeeded')
    })
    const executed = readFileSync(file('executions'), 'utf8').trim().split('\n')
    expect(executed).toHaveLength(2)
    expect(executed.filter((image) => image.includes(firstExternal))).toHaveLength(1)
  })

  it('drives an ordinary agent through ConversationService and a recorded ACP turn', async () => {
    const { home, db, catalog, mesh } = setup()
    cleanups.push(() => db.close())
    const database = path.join(home, 'conclave.db')
    const store = new ConversationStore(database)
    const projects = new ProjectRegistry(database)
    cleanups.push(() => {
      store.close()
      projects.close()
    })
    const fixture = fileURLToPath(new URL('./fixtures/wire/antigravity-acp-turn.jsonl', import.meta.url))
    const daemon = wireReplayDaemon([parseWireReplayFixture(fixture)])
    const chats = new ConversationService(
      store,
      daemon,
      path.join(home, 'sessions'),
      () => {},
      projects,
      new AttachmentStore(path.join(home, 'attachments')),
      (id) => ({ command: 'node', args: ['mcp', '--conversation', id] })
    )
    daemon.deliver = (event) => {
      if (event.event === 'data') chats.handleData(event)
      else if (event.event === 'exit') chats.handleExit(event.sessionId, event.exitCode)
      else chats.handleStderr(event.sessionId, event.data)
    }
    const engine = new RunEngine(db, mesh, chats, home)
    catalog.saveWorkflow(
      WorkflowDefinition.parse({
        id: 'agent',
        name: 'Agent',
        steps: [
          {
            kind: 'agent',
            key: 'ask',
            title: 'Reply',
            outputs: [{ name: 'answer', kind: 'report' }],
            agent: {
              agent: 'antigravity',
              permissionMode: 'readOnly',
              instructionSuffix: 'Reply with exactly AGY_WIRE_OK and nothing else.'
            }
          }
        ]
      })
    )
    const run = engine.start({ spaceId: 'default', workflowId: 'agent', requestId: 'wire' })
    await engine.tick()
    await vi.waitFor(
      async () => {
        await engine.tick()
        const step = currentSteps(db, run.id)[0]!
        expect(chats.get(step.conversationId!).initialMessage?.phase).toBe('sent')
        expect(step).toMatchObject({ status: 'succeeded', exitCode: 0 })
      },
      { timeout: 5000 }
    )
    const step = currentSteps(db, run.id)[0]!
    expect(chats.get(step.conversationId!).workspaceReadOnly).toBe(true)
    expect(store.chatOptions(step.conversationId!).permissionMode).toBe('ask')
    expect(chats.chatPage(step.conversationId!).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'assistant', text: expect.stringContaining('AGY_WIRE_OK') }),
        expect.objectContaining({ id: 'turn:' + step.id, kind: 'turn', state: 'completed' })
      ])
    )
    expect(readWorkRun(db, run.id).status).toBe('succeeded')
    const [artifact] = catalog.artifacts({ spaceId: 'default', runId: run.id })
    expect(artifact).toMatchObject({ kind: 'report', outputName: 'answer', revision: 1 })
    expect(readFileSync(artifact!.uriOrPath, 'utf8')).toContain('AGY_WIRE_OK')
  })

  it('requires a current human verification before resolving a non-idempotent interrupted command without a lease', async () => {
    const { db, engine, catalog } = setup()
    cleanups.push(() => db.close())
    catalog.saveWorkflow(
      WorkflowDefinition.parse({
        id: 'once',
        name: 'Once',
        steps: [{ kind: 'exec', key: 'run', title: 'Run', maxRetries: 1, exec: { command: [process.execPath, '-v'] } }]
      })
    )
    const run = engine.start({ spaceId: 'default', workflowId: 'once', requestId: 'once' })
    const [step] = currentSteps(db, run.id)
    db.prepare("UPDATE step_runs SET started_at=?,status='running' WHERE id=?").run(Date.now(), step!.id)
    expect(() => engine.retry(step!.id)).toThrow('step-verification-required')
    await engine.tick()
    expect(readWorkRun(db, run.id).status).toBe('waiting_verification')
    expect(readStepRun(db, step!.id).nodeVerificationPending).toBe(true)
    const cleared = engine.verifyStep(step!.id, 'Observed completed external operation', 'succeeded')
    expect(cleared).toMatchObject({ status: 'succeeded', nodeVerificationPending: false })
    expect(readWorkRun(db, run.id).status).toBe('succeeded')
    expect(
      db.prepare("SELECT count(*) n FROM domain_events WHERE type='step.verified' AND stream_id=?").get(step!.id)?.n
    ).toBe(1)
    expect(() => engine.verifyStep(step!.id, 'again', 'failed')).toThrow('step-verification-unavailable')
  })

  it('keeps a live non-idempotent command in its original attempt after releasing its lease', async () => {
    const { home, db, engine, mesh, catalog } = setup()
    cleanups.push(() => db.close())
    const started = path.join(home, 'command-started')
    const finished = path.join(home, 'command-finished')
    const script =
      "const fs=require('node:fs');fs.writeFileSync(process.argv[1],'started');const t=setInterval(()=>{if(fs.existsSync(process.argv[2]))clearInterval(t)},10)"
    catalog.saveWorkflow(
      WorkflowDefinition.parse({
        id: 'live',
        name: 'Live',
        steps: [
          {
            kind: 'exec',
            key: 'hold',
            title: 'Hold',
            maxRetries: 1,
            exec: { requiresLease: true, command: [process.execPath, '-e', script, started, finished] }
          }
        ]
      })
    )
    const run = engine.start({ spaceId: 'default', workflowId: 'live', requestId: 'live' })
    const [step] = currentSteps(db, run.id)
    expect(step!.leaseNodeIds).toEqual(['local'])
    const tick = engine.tick()
    try {
      await vi.waitFor(() => expect(readFileSync(started, 'utf8')).toBe('started'), { timeout: 5000 })
      const [lease] = mesh.leases('local')
      mesh.forceReleaseLease(lease!.id, 'Checked board while the command is still active')
      expect(() => engine.verifyStep(step!.id, 'still running', 'succeeded')).toThrow('step-verification-unavailable')
      expect(() => engine.retry(step!.id)).toThrow('step-verification-required')
      await expect(engine.cancel(run.id)).rejects.toThrow('step-verification-required')
      expect(currentSteps(db, run.id)).toHaveLength(1)
    } finally {
      writeFileSync(finished, 'done')
      await tick
    }
    expect(readWorkRun(db, run.id).status).toBe('succeeded')
    expect(readStepRun(db, step!.id)).toMatchObject({ status: 'succeeded', attempt: 1 })
  })

  it('atomically routes an exhausted operation back through build and human approval, and bounds the retry count', async () => {
    const { db, engine, catalog } = setup()
    cleanups.push(() => db.close())
    catalog.saveWorkflow(
      WorkflowDefinition.parse({
        id: 'retry',
        name: 'Retry',
        steps: [
          {
            kind: 'exec',
            key: 'build',
            title: 'Build',
            exec: { command: [process.execPath, '-e', 'process.exit(0)'] }
          },
          { kind: 'gate', key: 'review', title: 'Review', gate: { prompt: 'Proceed?' } },
          {
            kind: 'exec',
            key: 'test',
            title: 'Test',
            onFailStep: 'build',
            maxRetries: 1,
            exec: { command: [process.execPath, '-e', 'process.exit(1)'] }
          }
        ]
      })
    )
    const run = engine.start({ spaceId: 'default', workflowId: 'retry', requestId: 'retry' })
    for (const attempt of [1, 2]) {
      await engine.tick()
      await engine.tick()
      const gate = currentSteps(db, run.id).find((s) => s.stepKey === 'review')!
      expect(gate).toMatchObject({ attempt, status: 'waiting_human', approvedGateDigests: {} })
      engine.approve(gate.id)
      await engine.tick()
    }
    expect(readWorkRun(db, run.id).status).toBe('failed')
    expect(
      catalog
        .steps(run.id)
        .filter((s) => s.stepKey === 'test')
        .map((s) => [s.attempt, s.status])
    ).toEqual([
      [1, 'failed'],
      [2, 'failed']
    ])
    expect(() => engine.retry(currentSteps(db, run.id).find((s) => s.stepKey === 'test')!.id)).toThrow()
  })

  it('preserves a failed source when routing forward without skipping a gate', async () => {
    const { db, engine, catalog } = setup()
    cleanups.push(() => db.close())
    const exec = (key: string, code: number) => ({
      key,
      kind: 'exec',
      title: key,
      exec: { command: [process.execPath, '-e', `process.exit(${code})`] }
    })
    catalog.saveWorkflow(
      WorkflowDefinition.parse({
        id: 'fallback',
        name: 'Fallback',
        steps: [{ ...exec('first', 1), maxRetries: 1, onFailStep: 'recovery' }, exec('unused', 1), exec('recovery', 0)]
      })
    )
    const run = engine.start({ spaceId: 'default', workflowId: 'fallback', requestId: 'fallback' })
    await engine.tick()
    await engine.tick()
    expect(currentSteps(db, run.id).map((s) => s.status)).toEqual(['failed', 'cancelled', 'succeeded'])
    expect(readWorkRun(db, run.id).status).toBe('succeeded')
  })

  it('blocks a literal image even alongside a valid binding before sending any command', async () => {
    const { db, engine, mesh, catalog } = setup()
    cleanups.push(() => db.close())
    mesh.save(Node.parse({ id: 'board', label: 'Board', transport: { kind: 'local' }, leaseMode: 'exclusive' }))
    catalog.saveWorkflow(
      buildFlow(['unused'], { image: '/tmp/literal.bin', fw: '{{inputs.fw.uriOrPath}}' }, ['unused'])
    )
    const run = engine.start({ spaceId: 'default', workflowId: 'release', requestId: 'bypass' })
    const [build, gate, flash] = currentSteps(db, run.id)
    const fs = await import('node:fs')
    const crypto = await import('node:crypto')
    const dir = mkdtempSync(path.join(tmpdir(), 'conclave-protected-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const fw = path.join(dir, 'firmware')
    fs.writeFileSync(fw, 'approved')
    registerOutput(db, run, build!, {
      outputName: 'fw_image',
      kind: 'file',
      title: 'Firmware',
      uriOrPath: fw,
      digest: crypto.createHash('sha256').update('approved').digest('hex')
    })
    db.prepare("UPDATE step_runs SET status='succeeded' WHERE id=?").run(build!.id)
    await engine.tick()
    engine.approve(gate!.id)
    const dispatch = vi.spyOn(mesh, 'execute')
    await engine.tick()
    expect(dispatch).not.toHaveBeenCalled()
    expect(readStepRun(db, flash!.id)).toMatchObject({
      status: 'failed',
      error: 'unpinned-protected-input',
      externalRunId: null
    })
  })

  it('chooses the latest attempt of each lane before the output revision and invalidates an earlier approval', async () => {
    const { db, engine, catalog, mesh } = setup()
    cleanups.push(() => db.close())
    mesh.save(Node.parse({ id: 'rig', label: 'rig', transport: { kind: 'local' }, leaseMode: 'exclusive' }))
    mesh.save(
      Node.parse({
        id: 'host',
        label: 'Host',
        transport: { kind: 'local' },
        leaseMode: 'exclusive',
        supportsAgentHost: true
      })
    )
    mesh.save(Node.parse({ id: 'disk', label: 'Disk', transport: { kind: 'local' } }))
    const agent = { hostNodeId: 'host', mcpNodeIds: ['rig', 'disk'], leaseNodeIds: ['disk'] }
    const binding = { name: 'fw', fromStep: 'build', outputName: 'fw', required: true }
    const def = WorkflowDefinition.parse({
      id: 'parallel',
      name: 'Parallel',
      peerPolicy: { enabled: true },
      steps: [
        {
          kind: 'parallel',
          key: 'build',
          title: 'Build',
          maxRetries: 1,
          lanes: [
            { key: 'dev', title: 'Developer', agent },
            { key: 'tester', title: 'Tester', agent: {} }
          ]
        },
        {
          kind: 'gate',
          key: 'gate',
          title: 'Review',
          gate: { prompt: 'Review', pinInputs: [{ ...binding, fromLane: 'dev' }] }
        }
      ]
    })
    catalog.saveWorkflow(def)
    const run = engine.start({ spaceId: 'default', workflowId: 'parallel', requestId: 'test' })
    const [dev, tester, gate] = currentSteps(db, run.id)
    expect(dev!.leaseNodeIds.toSorted()).toEqual(['disk', 'host', 'rig'])
    expect(tester!.leaseNodeIds).toEqual([])
    const output = { outputName: 'fw', kind: 'file' as const, title: 'File', uriOrPath: 'file', digest: 'a' }
    const first = registerOutput(db, run, dev!, output)
    expect(registerOutput(db, run, dev!, output).id).toBe(first.id)
    expect(() => registerOutput(db, run, dev!, { ...output, digest: 'changed' })).toThrow()
    expect(() => registerOutput(db, run, dev!, { ...output, kind: 'media' }, 2)).toThrow()
    registerOutput(db, run, dev!, { ...output, digest: 'b' }, 2)
    registerOutput(db, run, tester!, output)
    expect(() => resolveInputs(db, run.id, [binding])).toThrow()
    const bound = resolveInputs(db, run.id, [{ ...binding, fromLane: 'dev' }])
    expect(pinDigests(bound)).toEqual({ 'build:dev:fw': 'b' })
    db.prepare("UPDATE step_runs SET status='succeeded',peer_state='done' WHERE step_key='build'").run()
    db.prepare("UPDATE step_runs SET status='waiting_human',human_pending=1 WHERE id=?").run(gate!.id)
    expect(engine.approve(gate!.id).approvedGateDigests).toEqual({ 'build:dev:fw': 'b' })
    const next = engine.retry(dev!.id)
    expect(next.attempt).toBe(2)
    expect(() => resolveInputs(db, run.id, [{ ...binding, fromLane: 'dev' }])).toThrow()
    registerOutput(db, run, next, { ...output, digest: 'new' })
    const refreshed = resolveInputs(db, run.id, [{ ...binding, fromLane: 'dev' }])
    expect(() => protectedInputs(db, run, ['gate'], refreshed)).toThrow()
    expect(readStepRun(db, dev!.id).status).toBe('succeeded')
    expect(currentSteps(db, run.id).find((s) => s.stepKey === 'gate')).toMatchObject({
      status: 'queued',
      attempt: 2,
      approvedGateDigests: {}
    })
  })

  it('routes runs to the space defaultNodeId and allows explicit per-run targetNodeId switching', () => {
    const { db, mesh, catalog, engine } = setup()
    mesh.save(Node.parse({ id: 'remote-a', label: 'Remote A', transport: { kind: 'ssh', host: 'a.local' }, supportsAgentHost: true }))
    mesh.save(Node.parse({ id: 'remote-b', label: 'Remote B', transport: { kind: 'ssh', host: 'b.local' }, supportsAgentHost: true, leaseMode: 'exclusive' }))
    catalog.saveSpace(WorkbenchSpaceV2.parse({ id: 'default', name: 'General', defaultNodeId: 'remote-a', createdAt: 0, updatedAt: 0 }))
    catalog.saveWorkflow(WorkflowDefinition.parse({
      id: 'switchable',
      spaceId: 'default',
      name: 'Switchable',
      steps: [{ kind: 'agent', key: 'work', title: 'Work', agent: {} }]
    }))

    const byDefault = engine.start({ spaceId: 'default', workflowId: 'switchable', requestId: 'req-default' })
    expect(currentSteps(db, byDefault.id)[0]).toMatchObject({ hostNodeId: 'remote-a', leaseNodeIds: [] })

    const explicit = engine.start({ spaceId: 'default', workflowId: 'switchable', requestId: 'req-b', targetNodeId: 'remote-b' })
    expect(currentSteps(db, explicit.id)[0]).toMatchObject({ hostNodeId: 'remote-b', leaseNodeIds: ['remote-b'] })
    expect(engine.start({ spaceId: 'default', workflowId: 'switchable', requestId: 'req-b', targetNodeId: 'remote-b' }).id).toBe(explicit.id)
    expect(() => engine.start({ spaceId: 'default', workflowId: 'switchable', requestId: 'req-b', targetNodeId: 'remote-a' })).toThrow('run-request-conflict')

    catalog.saveWorkflow(WorkflowDefinition.parse({
      id: 'mixed', name: 'Review across hosts', steps: [{
        kind: 'parallel', key: 'team', title: 'Team',
        lanes: [{ key: 'dev', title: 'Develop', agent: { hostNodeId: 'local' } },
          { key: 'reviewer', title: 'Review', agent: { hostNodeId: 'remote-b' } }]
      }]
    }))
    const mixed = engine.start({ spaceId: 'default', workflowId: 'mixed', requestId: 'mixed-hosts' })
    expect(currentSteps(db, mixed.id).map(lane => [lane.laneKey, lane.hostNodeId])).toEqual([
      ['dev', 'local'], ['reviewer', 'remote-b']
    ])
  })
})

it('restores the completion rule from the run snapshot and moves its matter only after the final Gate', async () => {
  const { db, catalog, engine, open } = setup()
  const space = catalog.saveSpace(WorkbenchSpaceV2.parse({
    id: 'delivery', name: 'Delivery', createdAt: 0, updatedAt: 0,
    stages: [{ key: 'check', title: 'Checking', semantic: 'review' }, { key: 'ship', title: 'Shipped', semantic: 'done' }]
  }))
  const matter = catalog.saveMatter(Matter.parse({
    id: randomUUID(), spaceId: space.id, title: 'Release', stage: 'check', createdAt: 0, updatedAt: 0
  }))
  const workflow = catalog.saveWorkflow(WorkflowDefinition.parse({
    id: 'ship', name: 'Ship', spaceId: space.id, onSuccessStage: 'ship',
    steps: [{ key: 'review', title: 'Review', kind: 'gate', gate: { prompt: 'Ship?' } }]
  }))
  const input = { requestId: 'ship-once', workflowId: workflow.id, matterId: matter.id, spaceId: space.id }
  const run = engine.start(input)
  await engine.tick()
  expect(catalog.matter(matter.id).stage).toBe('check')
  catalog.saveWorkflow({ ...workflow, onSuccessStage: undefined })
  db.close()
  const recovered = open()
  cleanups.push(() => recovered.db.close())
  expect(recovered.catalog.spaces().find(row => row.id === space.id)?.stages).toEqual(space.stages)
  const [gate] = recovered.catalog.steps(run.id)
  recovered.engine.approve(gate!.id)
  expect(recovered.catalog.matter(matter.id)).toMatchObject({ title: matter.title, stage: 'ship' })
  expect(recovered.catalog.matter(matter.id).updatedAt).toBeGreaterThan(matter.updatedAt)
  expect(recovered.engine.start(input)).toMatchObject({ id: run.id, status: 'succeeded' })
  recovered.catalog.saveMatter({ ...matter, stage: 'check' })
  expect(() => recovered.engine.approve(gate!.id)).toThrow('gate-not-awaiting-approval')
  expect(recovered.catalog.matter(matter.id).stage).toBe('check')
})
