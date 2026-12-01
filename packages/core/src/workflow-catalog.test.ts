import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkflowDefinition, MatterInput, ResourceInput, TriggerInput, WorkflowSpaceInput } from '@conclave/protocol'
import { CoreDatabase } from './core-database'
import { WorkflowCatalog } from './workflow-catalog'
import { WorkflowTriggers } from './workflow-triggers'
import { RunEngine } from './run-engine'
import { NodeMesh } from './node-mesh'

describe('workflow catalog and trigger dispatch', () => {
  let directory: string
  let store: CoreDatabase
  let catalog: WorkflowCatalog
  let triggers: WorkflowTriggers
  let engine: RunEngine

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'conclave-catalog-'))
    store = new CoreDatabase(path.join(directory, 'catalog.db'))
    const db = store.database()
    catalog = new WorkflowCatalog(db)
    const mesh = new NodeMesh(db, directory)
    const unexpected = () => {
      throw new Error('unexpected chat for gate-only workflow')
    }
    engine = new RunEngine(
      db,
      mesh,
      {
        setWorkflowLaunch() {},
        create: unexpected,
        get: unexpected,
        submit: unexpected,
        send: unexpected,
        continue: unexpected,
        stop: unexpected,
        chatPage: unexpected,
        sentRef: unexpected
      },
      directory
    )
    triggers = new WorkflowTriggers(
      catalog,
      (input) => engine.start(input),
      () => {}
    )
    catalog.saveSpace(WorkflowSpaceInput.parse({ id: 'lab', name: 'Lab' }))
    catalog.saveWorkflow(
      WorkflowDefinition.parse({
        id: 'verify',
        name: 'Verify',
        spaceId: 'lab',
        steps: [{ key: 'confirm', kind: 'gate', title: 'Confirm', gate: { prompt: 'Continue?' } }]
      })
    )
  })
  afterEach(async () => {
    triggers.stop()
    await engine.stopScheduler()
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })

  it('preserves scoped resources, immutable run snapshots and DB associations', () => {
    const r = catalog.saveResource(
      ResourceInput.parse({
        kind: 'database',
        label: 'Notes',
        uriOrPath: '/notes',
        defaultAccess: 'read_only',
        spaceId: 'lab',
        connector: { mcpStdio: { command: 'notes-index' }, readOnlyRules: [{ tool: 'search' }] }
      })
    )
    expect(catalog.resources('default')).toEqual([])
    expect(catalog.resources('lab')).toEqual([r])
    expect(() =>
      catalog.saveMatter(
        MatterInput.parse({ title: 'Wrong space', spaceId: 'default', stage: 'inbox', resourceIds: [r.id] })
      )
    ).toThrow('resource-space-mismatch')
    const matter = catalog.saveMatter(
      MatterInput.parse({ title: 'Issue', stage: 'inbox', spaceId: 'lab', resourceIds: [r.id] })
    )
    const start = { spaceId: 'lab', matterId: matter.id, workflowId: 'verify', requestId: 'catalog-run' }
    const run = engine.start(start)
    const [step] = catalog.steps(run.id)
    if (!step) throw new Error('missing gate')
    expect(catalog.runs({ spaceId: 'default' })).toEqual([])
    expect(() => catalog.remove('resources', r.id)).toThrow('resource-in-use')
    expect(() => catalog.remove('matters', matter.id)).toThrow(/FOREIGN KEY/)
    const other = catalog.saveMatter(MatterInput.parse({ title: 'Other', stage: 'open', spaceId: 'default' }))
    const db = store.database()
    expect(() => db.prepare('UPDATE work_runs SET matter_id=? WHERE id=?').run(other.id, run.id)).toThrow(/FOREIGN KEY/)
    expect(() =>
      db
        .prepare(
          "INSERT INTO artifacts(id,space_id,matter_id,run_id,step_run_id,kind,title,uri_or_path,created_at) VALUES ('bad','default',?,?,?,'file','','',1)"
        )
        .run(other.id, run.id, step.id)
    ).toThrow(/FOREIGN KEY/)
    expect(() =>
      db
        .prepare(
          "INSERT INTO step_runs(id,run_id,space_id,step_key,attempt,status,host_node_id) VALUES ('duplicate',?,'lab','confirm',2,'queued','local')"
        )
        .run(run.id)
    ).toThrow(/UNIQUE/)
    catalog.saveWorkflow({ ...catalog.workflow('verify'), name: 'Updated template' })
    expect(engine.start(start).workflowSnapshot.name).toBe('Verify')
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('records each manual or scheduled occurrence once, including after reopening the catalog', () => {
    const matter = catalog.saveMatter(MatterInput.parse({ title: 'Verify board', spaceId: 'lab', stage: 'open' }))
    const manual = triggers.save(
      TriggerInput.parse({
        spaceId: 'lab',
        name: 'Run now',
        workflowId: 'verify',
        matterId: matter.id,
        source: { kind: 'manual' }
      })
    )
    expect(() => catalog.remove('matters', matter.id)).toThrow('matter-in-use')
    const first = triggers.fire(manual.id, 'event-1')
    expect(triggers.fire(manual.id, 'event-1').id).toBe(first.id)
    const timer = triggers.save(
      TriggerInput.parse({
        spaceId: 'lab',
        name: 'Hourly',
        workflowId: 'verify',
        source: { kind: 'schedule', schedule: { kind: 'hourly', every: 1 } }
      })
    )
    store
      .database()
      .prepare('UPDATE triggers SET next_run_at=? WHERE id=?')
      .run(Date.now() - 1, timer.id)
    triggers.tick()
    triggers.tick()
    const other = new CoreDatabase(path.join(directory, 'catalog.db'))
    try {
      const reopened = new WorkflowCatalog(other.database())
      const runs = reopened.runs({ spaceId: 'lab' })
      expect(runs.map((r) => r.triggerId).sort()).toEqual([manual.id, timer.id].sort())
      expect(triggers.get(timer.id).nextRunAt).toBeGreaterThan(Date.now())
      expect(reopened.spaces().map((s) => s.id)).toEqual(['default', 'lab'])
    } finally {
      other.close()
    }
    triggers.save({ ...manual, enabled: false })
    expect(() => triggers.fire(manual.id, 'event-2')).toThrow('trigger-disabled')
  })

  it('dispatches local watcher changes and stops observing a disabled rule', async () => {
    const folder = path.join(directory, 'input')
    mkdirSync(folder)
    const resource = catalog.saveResource(
      ResourceInput.parse({
        spaceId: 'lab',
        kind: 'directory',
        label: 'Inbox',
        defaultAccess: 'read_only',
        uriOrPath: folder
      })
    )
    const rule = triggers.save(
      TriggerInput.parse({
        spaceId: 'lab',
        name: 'File changed',
        workflowId: 'verify',
        source: { kind: 'watcher', resourceId: resource.id }
      })
    )
    triggers.start()
    writeFileSync(path.join(folder, 'input.txt'), 'changed')
    await vi.waitFor(() => expect(catalog.runs({ spaceId: 'lab' })).not.toHaveLength(0))
    triggers.save({ ...rule, enabled: false })
    const count = catalog.runs({ spaceId: 'lab' }).length
    writeFileSync(path.join(folder, 'input.txt'), 'changed again')
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(catalog.runs({ spaceId: 'lab' })).toHaveLength(count)
  })
})
