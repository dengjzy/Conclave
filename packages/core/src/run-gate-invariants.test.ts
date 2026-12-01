import { afterEach, beforeEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NodeRegistry } from './node-registry'
import { recomputeStepAndRunState } from './run-state'
import { WorkflowDefinition, Node } from '@conclave/protocol'
import { CoreDatabase } from './core-database'
import { WorkflowCatalog } from './workflow-catalog'
import { NodeMesh } from './node-mesh'
import { RunEngine } from './run-engine'
import { readWorkRun, readStepRun, stepPrerequisitesReady } from './run-records'

let store: CoreDatabase
let catalog: WorkflowCatalog
let engine: RunEngine
beforeEach(() => {
  store = new CoreDatabase(':memory:')
  const db = store.database()
  catalog = new WorkflowCatalog(db)
  const unused = () => {
    throw new Error('gate must not launch an agent')
  }
  engine = new RunEngine(
    db,
    new NodeMesh(db, ''),
    {
      setWorkflowLaunch() {},
      create: unused,
      get: unused,
      submit: unused,
      send: unused,
      continue: unused,
      stop: unused,
      chatPage: unused,
      sentRef: unused
    },
    ''
  )
  catalog.saveWorkflow(
    WorkflowDefinition.parse({
      id: 'gates',
      name: 'Gates',
      steps: ['first', 'second'].map((key) => ({ key, title: key, kind: 'gate', gate: { prompt: key } }))
    })
  )
})
afterEach(() => store.close())

it('requires separate, ordered approvals for 110 independently started runs', async () => {
  for (let i = 0; i < 110; i++) {
    const input = { spaceId: 'default', workflowId: 'gates', requestId: 'approve-' + i }
    const run = engine.start(input)
    expect(engine.start(input).id).toBe(run.id)
    const [first, second] = catalog.steps(run.id)
    expect(first!.status).toBe('queued')
    expect(second!.attempt).toBe(1)
    expect(() => engine.approve(second!.id)).toThrow('gate-not-awaiting-approval')
    await engine.tick()
    expect(catalog.steps(run.id)[0]?.humanPending).toBe(true)
    expect(() => engine.setHumanPending(first!.id, false)).toThrow('gate-needs-approval')
    expect(engine.approve(first!.id).status).toBe('succeeded')
    expect(() => engine.approve(first!.id)).toThrow('gate-not-awaiting-approval')
    await engine.tick()
    expect(catalog.steps(run.id)[1]?.status).toBe('waiting_human')
    expect(engine.approve(second!.id).status).toBe('succeeded')
    await engine.tick()
    expect(readWorkRun(catalog.db, run.id).status).toBe('succeeded')
    expect(catalog.steps(run.id).map((s) => s.attempt)).toEqual([1, 1])
  }
}, 30000)

it('keeps cancellation terminal both before a gate activates and while awaiting approval', async () => {
  for (let i = 0; i < 50; i++) {
    const input = { spaceId: 'default', workflowId: 'gates', requestId: 'cancel-' + i }
    const run = engine.start(input)
    if (i % 2) await engine.tick()
    expect((await engine.cancel(run.id)).status).toBe('cancelled')
    expect(engine.start(input).id).toBe(run.id)
    for (const step of catalog.steps(run.id)) {
      expect(step.status).toBe('cancelled')
      expect(() => engine.approve(step.id)).toThrow('gate-not-awaiting-approval')
      expect(() => engine.setHumanPending(step.id, true)).toThrow('step-inactive')
    }
    await engine.tick()
    expect(readWorkRun(catalog.db, run.id).status).toBe('cancelled')
    expect(catalog.artifacts({ spaceId: 'default', runId: run.id })).toEqual([])
  }
}, 30000)

it('reconciles parallel lane gates across pending approvals, human holds, lease states and peer activity', () => {
  const db = store.database()
  const nodes = new NodeRegistry(db)
  nodes.save(Node.parse({ id: 'bench', label: 'Bench', transport: { kind: 'local' }, leaseMode: 'exclusive' }))
  catalog.saveWorkflow(
    WorkflowDefinition.parse({
      id: 'reviewed-build',
      name: 'Reviewed build',
      peerPolicy: { enabled: true },
      steps: [
        { kind: 'gate', key: 'approve', title: 'Approve', gate: { prompt: 'Start?' } },
        {
          kind: 'parallel',
          key: 'build',
          title: 'Build',
          lanes: ['dev', 'release'].map((key) => ({
            key,
            title: key,
            agent: { leaseNodeIds: ['bench'] }
          }))
        },
        { kind: 'gate', key: 'publish', title: 'Publish', gate: { prompt: 'Publish?' } }
      ]
    })
  )
  const toggle = [false, true]
  for (const prerequisite of toggle)
    for (const human of toggle)
      for (const verification of toggle) {
        for (const lease of ['none', 'active', 'unverified', 'released'])
          for (const started of toggle) {
            for (const peer of [null, 'active', 'idle'])
              for (const lane of ['dev', 'release']) {
                const requestId = JSON.stringify([prerequisite, human, verification, lease, started, peer, lane])
                const input = { spaceId: 'default', workflowId: 'reviewed-build', requestId }
                const run = engine.start(input)
                const steps = catalog.steps(run.id)
                const preceding = steps.find((s) => s.stepKey === 'approve')!
                const member = steps.find((s) => s.laneKey === lane)!
                const sibling = steps.find((s) => s.laneKey && s.laneKey !== lane)!
                const publish = steps.find((s) => s.stepKey === 'publish')!
                db.prepare('UPDATE step_runs SET status=?,human_pending=? WHERE id=?').run(
                  prerequisite ? 'succeeded' : 'waiting_human',
                  Number(!prerequisite),
                  preceding.id
                )
                db.prepare('UPDATE step_runs SET status=?,started_at=1,peer_state=? WHERE id=?').run(
                  'running',
                  'active',
                  sibling.id
                )
                db.prepare(
                  'UPDATE step_runs SET human_pending=?,node_verification_pending=?,started_at=?,peer_state=? WHERE id=?'
                ).run(Number(human), Number(verification), started ? 1 : null, peer, member.id)
                if (lease !== 'none')
                  db.prepare(
                    `INSERT INTO node_leases(id,node_id,run_id,step_run_id,holder_label,status,acquired_at,heartbeat_at,expires_at,released_at)
          VALUES (?,'bench',?,?,?, ?,1,2,999,?)`
                  ).run(randomUUID(), run.id, member.id, lane, lease, lease === 'released' ? 3 : null)
                recomputeStepAndRunState(db, run.id, member.id)
                const current = readStepRun(db, member.id)
                const expected = human
                  ? 'waiting_human'
                  : verification || lease === 'unverified'
                    ? 'waiting_verification'
                    : !prerequisite
                      ? 'queued'
                      : lease !== 'active'
                        ? 'waiting_node'
                        : !started
                          ? 'queued'
                          : peer !== 'active'
                            ? 'waiting_peer'
                            : 'running'
                expect(current.status).toBe(expected)
                expect(current.leaseNodeIds).toEqual(['bench'])
                expect(current.startedAt).toBe(started ? 1 : null)
                expect(current.humanPending).toBe(human)
                expect(current.nodeVerificationPending).toBe(verification)
                expect(current.peerState).toBe(peer)
                expect(stepPrerequisitesReady(db, member.id)).toBe(prerequisite)
                expect(stepPrerequisitesReady(db, publish.id)).toBe(false)
                expect(readStepRun(db, sibling.id)).toMatchObject({
                  status: 'running',
                  peerState: 'active',
                  humanPending: false
                })
                expect(readWorkRun(db, run.id).currentStepKey).toBe(prerequisite ? 'build' : 'approve')
                expect(readWorkRun(db, run.id).status).toBe(
                  !prerequisite || human
                    ? 'waiting_human'
                    : verification || lease === 'unverified'
                      ? 'waiting_verification'
                      : 'running'
                )
                expect(() => engine.approve(member.id)).toThrow('gate-not-awaiting-approval')
                expect(() => engine.approve(publish.id)).toThrow('gate-not-awaiting-approval')
                expect(() => engine.verifyStep(member.id, 'checked', 'succeeded')).toThrow(
                  'step-verification-unavailable'
                )
                expect(() => engine.retry(member.id)).toThrow('step-retry-limit')
                expect(engine.start(input).id).toBe(run.id)
                expect(catalog.steps(run.id)).toHaveLength(4)
                expect(catalog.artifacts({ spaceId: 'default', runId: run.id })).toEqual([])
                // Keep the independent model cases from accumulating competing leases.
                db.prepare('DELETE FROM node_leases WHERE run_id=?').run(run.id)
              }
          }
      }
}, 30000)
