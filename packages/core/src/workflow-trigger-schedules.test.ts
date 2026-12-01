import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  MatterInput, TriggerInput, WorkflowDefinition, WorkflowSpaceInput, nextOccurrence,
  type CalendarSchedule
} from '@conclave/protocol'
import { CoreDatabase } from './core-database'
import { NodeMesh } from './node-mesh'
import { RunEngine } from './run-engine'
import { WorkflowCatalog } from './workflow-catalog'
import { WorkflowTriggers } from './workflow-triggers'

const hour = 3_600_000
let clock = 0
let root: string
let store: CoreDatabase
let catalog: WorkflowCatalog
let engine: RunEngine
let triggers: WorkflowTriggers
let changes: string[]
const fail = () => { throw new Error('gate-only runs cannot open a chat') }

function openServices() {
  store = new CoreDatabase(path.join(root, 'core.db'))
  catalog = new WorkflowCatalog(store.database())
  engine = new RunEngine(store.database(), new NodeMesh(store.database(), root), {
    setWorkflowLaunch() {}, create: fail, get: fail, submit: fail, send: fail,
    continue: fail, stop: fail, chatPage: fail, sentRef: fail
  }, root)
  changes = []
  triggers = new WorkflowTriggers(catalog, (input) => engine.start(input), (id) => changes.push(id))
}

beforeEach(() => {
  clock = new Date(2026, 10, 30, 8, 0).getTime()
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  root = mkdtempSync(path.join(os.tmpdir(), 'conclave-trigger-history-'))
  openServices()
  catalog.saveSpace(WorkflowSpaceInput.parse({ id: 'lab', name: 'Lab' }))
  catalog.saveWorkflow(WorkflowDefinition.parse({
    id: 'review', name: 'Review', spaceId: 'lab',
    steps: [{ key: 'check', title: 'Check', kind: 'gate', gate: { prompt: 'Approve?' } }]
  }))
})

afterEach(async () => {
  triggers.stop()
  await engine.stopScheduler()
  store.close()
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const runs = () => catalog.runs({ spaceId: 'lab' })
const timer = (schedule: CalendarSchedule = { kind: 'hourly', every: 1 }) => triggers.save(TriggerInput.parse({
  name: 'Morning review', spaceId: 'lab', workflowId: 'review', source: { kind: 'schedule', schedule }
}))

it('stores the first deadline and leaves work untouched before it', () => {
  const scheduled = timer()
  expect(scheduled.nextRunAt).toBe(clock + hour)
  expect(scheduled.lastTriggeredAt).toBeNull()
  expect(changes).toEqual([scheduled.id])
  expect(triggers.list('lab')).toEqual([scheduled])
  triggers.tick()
  expect(runs()).toEqual([])
})

it('starts a gate run for the due occurrence and advances the cursor', () => {
  const { id, nextRunAt } = timer()
  clock += hour
  triggers.tick()
  const [run] = runs()
  expect(run?.triggerId).toBe(id)
  expect(run?.requestId).toBe(`trigger:${id}:schedule:${nextRunAt}`)
  expect(catalog.steps(run!.id)[0]?.stepKey).toBe('check')
  expect(triggers.get(id).nextRunAt).toBe(clock + hour)
  expect(triggers.get(id).lastTriggeredAt).toBe(clock)
})

it('coalesces missed periods on wake and dispatches the next future period', () => {
  const rule = timer()
  clock += 7.5 * hour
  triggers.tick()
  expect(runs()).toHaveLength(1)
  expect(triggers.get(rule.id).nextRunAt).toBe(clock + hour / 2)
  triggers.tick()
  expect(runs()).toHaveLength(1)
  clock += hour / 2
  triggers.tick()
  expect(runs()).toHaveLength(2)
  expect(new Set(runs().map(r => r.requestId)).size).toBe(2)
})

it('rejects a stale deadline after the rule was rescheduled', () => {
  const first = timer()
  const revised = triggers.save({ ...first, source: { kind: 'schedule', schedule: { kind: 'daily', time: '12:00' } } })
  expect(revised.createdAt).toBe(first.createdAt)
  expect(revised.nextRunAt).toBe(clock + 4 * hour)
  clock += hour
  expect(() => triggers.fire(first.id, 'stale', first.nextRunAt!)).toThrow('trigger-not-due')
  expect(triggers.get(first.id)).toEqual(revised)
  expect(runs()).toEqual([])
})

it('rejects an early delivery even when the supplied cursor is current', () => {
  const rule = timer()
  expect(() => triggers.fire(rule.id, 'early', rule.nextRunAt!)).toThrow('trigger-not-due')
  expect(catalog.runs({ spaceId: 'default' })).toEqual([])
  expect(runs()).toEqual([])
  expect(triggers.get(rule.id).lastTriggeredAt).toBeNull()
  expect(changes).toEqual([rule.id])
})

it('runs a manual action on a scheduled rule without shifting the scheduled deadline', () => {
  const rule = timer()
  const first = triggers.fire(rule.id, 'click')
  expect(first.workflowSnapshot.name).toBe('Review')
  expect(triggers.get(rule.id).nextRunAt).toBe(rule.nextRunAt)
  expect(triggers.get(rule.id).lastTriggeredAt).toBe(clock)
  expect(triggers.fire(rule.id, 'click').id).toBe(first.id)
  expect(runs()).toHaveLength(1)
})

it('disabling a rule cancels its deadline and refuses manual dispatch', () => {
  const rule = timer()
  const paused = triggers.save({ ...rule, enabled: false })
  expect(paused.enabled).toBe(false)
  expect(paused.nextRunAt).toBeNull()
  clock += 2 * hour
  triggers.tick()
  expect(runs()).toEqual([])
  expect(() => triggers.fire(rule.id, 'manual')).toThrow('trigger-disabled')
  expect(triggers.get(rule.id).lastTriggeredAt).toBeNull()
})

it('re-enabling a rule after its old deadline schedules only a future run', () => {
  const rule = timer()
  triggers.save({ ...rule, enabled: false })
  clock += 3 * hour
  const enabled = triggers.save({ ...triggers.get(rule.id), enabled: true })
  expect(enabled.nextRunAt).toBe(clock + hour)
  triggers.tick()
  expect(runs()).toEqual([])
  clock += hour
  triggers.tick()
  expect(runs()).toHaveLength(1)
  expect(runs()[0]?.triggerId).toBe(rule.id)
  expect(triggers.get(rule.id).nextRunAt).toBe(clock + hour)
})

it('keeps manual-only rules out of the timer index', () => {
  const rule = triggers.save(TriggerInput.parse({ name: 'By request', spaceId: 'lab', workflowId: 'review', source: { kind: 'manual' } }))
  expect(rule.nextRunAt).toBeNull()
  clock += 48 * hour
  triggers.tick()
  expect(runs()).toHaveLength(0)
  const result = triggers.fire(rule.id, 'click')
  expect(result.matterId).toBeNull()
  expect(triggers.get(rule.id).nextRunAt).toBeNull()
  expect(triggers.get(rule.id).lastTriggeredAt).toBe(clock)
})

it('preserves occurrence identity across reopening the store', async () => {
  const rule = timer()
  const first = triggers.fire(rule.id, 'page-request')
  triggers.stop()
  await engine.stopScheduler()
  store.close()
  openServices()
  expect(triggers.list('lab')).toHaveLength(1)
  expect(triggers.list('default')).toEqual([])
  expect(triggers.get(rule.id)).toMatchObject({ id: rule.id, lastTriggeredAt: clock, nextRunAt: rule.nextRunAt })
  expect(triggers.fire(rule.id, 'page-request').id).toBe(first.id)
  expect(runs()).toHaveLength(1)
})

it('binds the scheduled run to its matter and space', () => {
  const matter = catalog.saveMatter(MatterInput.parse({ spaceId: 'lab', stage: 'new', title: 'Field report' }))
  const rule = triggers.save({ ...timer(), matterId: matter.id })
  clock += hour
  triggers.tick()
  const result = runs()[0]!
  expect(result.spaceId).toBe(matter.spaceId)
  expect(result.matterId).toBe(matter.id)
  expect(result.triggerId).toBe(rule.id)
  expect(catalog.runs({ spaceId: 'lab', matterId: matter.id })).toEqual([result])
  expect(catalog.runs({ spaceId: 'default' })).toEqual([])
})

it('rejects foreign matters and workflows without changing the persisted rule', () => {
  const rule = timer()
  const foreign = catalog.saveMatter(MatterInput.parse({ spaceId: 'default', stage: 'new', title: 'Other' }))
  expect(() => triggers.save({ ...rule, matterId: foreign.id })).toThrow('matter-space-mismatch')
  expect(() => triggers.save({ ...rule, spaceId: 'default' })).toThrow('space-mismatch')
  expect(() => triggers.save({ ...rule, id: undefined, spaceId: 'default' })).toThrow('workflow-space-mismatch')
  expect(triggers.list('lab')).toEqual([rule])
  expect(triggers.list('default')).toEqual([])
})

it('strips a deleted timer from all subsequent ticks', () => {
  const rule = timer()
  triggers.remove(rule.id)
  expect(changes).toEqual([rule.id, rule.id])
  expect(() => triggers.get(rule.id)).toThrow('trigger-not-found')
  expect(triggers.list('lab')).toEqual([])
  clock += 24 * hour
  triggers.tick()
  expect(runs()).toEqual([])
  expect(() => triggers.fire(rule.id, 'stale')).toThrow('trigger-not-found')
})

it('uses calendar recurrence when the next weekday crosses a weekend', () => {
  clock = new Date(2026, 11, 4, 8, 0).getTime()
  const schedule = { kind: 'weekdays', time: '09:00' } as const
  const rule = timer(schedule)
  expect(rule.nextRunAt).toBe(clock + hour)
  clock += hour
  triggers.tick()
  expect(runs()).toHaveLength(1)
  expect(triggers.get(rule.id).nextRunAt).toBe(nextOccurrence(schedule, clock))
  expect(new Date(triggers.get(rule.id).nextRunAt!).getDay()).toBe(1)
  clock += 24 * hour
  triggers.tick()
  expect(runs()).toHaveLength(1)
})
