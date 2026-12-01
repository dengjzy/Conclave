import { createHash, randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { nextOccurrence, TriggerRule, type RpcParsedParams, type WorkRun } from '@conclave/protocol'
import type { WorkflowCatalog } from './workflow-catalog'
import { Rejection } from './rejection'
import { runInTransaction } from './sqlite-transaction'

type Start = (request: RpcParsedParams<'runs.start'> & { triggerId: string }) => WorkRun

export class WorkflowTriggers {
  private readonly watchers = new Map<string, FSWatcher>()
  private timer?: NodeJS.Timeout
  private active = false

  constructor(
    private readonly catalog: WorkflowCatalog,
    private readonly startRun: Start,
    private readonly changed: (id: string) => void
  ) {}

  list(spaceId: string) {
    return this.catalog.db
      .prepare('SELECT id FROM triggers WHERE space_id=? ORDER BY name,id')
      .all(spaceId)
      .map((row) => this.get(String(row.id)))
  }

  get(id: string) {
    const row = this.catalog.db
      .prepare('SELECT data_json,last_triggered_at,next_run_at FROM triggers WHERE id=?')
      .get(id)
    if (!row) throw new Rejection('trigger-not-found')
    return TriggerRule.parse({
      ...JSON.parse(String(row.data_json)),
      lastTriggeredAt: row.last_triggered_at,
      nextRunAt: row.next_run_at
    })
  }

  save(input: RpcParsedParams<'triggers.save'>) {
    const id = input.id ?? randomUUID()
    const db = this.catalog.db
    const old = db.prepare('SELECT space_id,created_at,last_triggered_at FROM triggers WHERE id=?').get(id)
    this.catalog.requireSpace(input.spaceId)
    if (old && input.spaceId !== old.space_id) throw new Rejection('space-mismatch')
    const workflow = this.catalog.workflow(input.workflowId)
    if (workflow.spaceId !== null && workflow.spaceId !== input.spaceId) throw new Rejection('workflow-space-mismatch')
    if (input.matterId && this.catalog.matter(input.matterId).spaceId !== input.spaceId)
      throw new Rejection('matter-space-mismatch')
    if (input.source.kind === 'watcher') {
      const resource = this.catalog.resource(input.source.resourceId)
      if (resource.spaceId !== null && resource.spaceId !== input.spaceId)
        throw new Rejection('resource-space-mismatch')
      if (resource.nodeId !== 'local' || !path.isAbsolute(resource.uriOrPath))
        throw new Rejection('watcher-requires-local-resource')
    }
    const now = Date.now()
    const rule = TriggerRule.parse({
      ...input,
      id,
      createdAt: old?.created_at ?? now,
      updatedAt: now,
      lastTriggeredAt: old?.last_triggered_at ?? null,
      nextRunAt: input.enabled && input.source.kind === 'schedule' ? nextOccurrence(input.source.schedule, now) : null
    })
    db.prepare(
      `INSERT INTO triggers(id,space_id,name,enabled,data_json,last_triggered_at,next_run_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,enabled=excluded.enabled,
      data_json=excluded.data_json,next_run_at=excluded.next_run_at,updated_at=excluded.updated_at`
    ).run(
      id,
      rule.spaceId,
      rule.name,
      Number(rule.enabled),
      JSON.stringify(rule),
      rule.lastTriggeredAt,
      rule.nextRunAt,
      rule.createdAt,
      now
    )
    this.closeWatcher(id)
    if (this.active) this.watch(rule)
    this.changed(id)
    return rule
  }

  remove(id: string) {
    this.catalog.remove('triggers', id)
    this.closeWatcher(id)
    this.changed(id)
  }

  fire(id: string, eventId: string, dueAt?: number) {
    const db = this.catalog.db
    const run = runInTransaction(db, () => {
      const rule = this.get(id)
      if (!rule.enabled) throw new Rejection('trigger-disabled')
      if (dueAt !== undefined && (rule.nextRunAt !== dueAt || dueAt > Date.now()))
        throw new Rejection('trigger-not-due')
      const requestId = `trigger:${rule.id}:${eventId}`
      const existing = db.prepare('SELECT id FROM work_runs WHERE request_id=?').get(requestId)
      const result = this.startRun({
        requestId,
        spaceId: rule.spaceId,
        matterId: rule.matterId,
        workflowId: rule.workflowId,
        triggerId: id
      })
      if (!existing) {
        const now = Date.now()
        const next =
          rule.source.kind === 'schedule' && dueAt !== undefined
            ? nextOccurrence(rule.source.schedule, now)
            : rule.nextRunAt
        db.prepare('UPDATE triggers SET last_triggered_at=?, next_run_at=?,updated_at=? WHERE id=?').run(
          now,
          next,
          now,
          id
        )
      }
      return result
    })
    this.changed(id)
    return run
  }

  tick() {
    const due = this.catalog.db
      .prepare('SELECT id,next_run_at FROM triggers WHERE enabled=1 AND next_run_at<=? ORDER BY next_run_at')
      .all(Date.now())
    for (const row of due) {
      try {
        this.fire(String(row.id), 'schedule:' + row.next_run_at, Number(row.next_run_at))
      } catch (error) {
        console.error('[conclave-core] scheduled workflow', row.id, error)
      }
    }
    for (const row of this.catalog.db
      .prepare("SELECT id FROM triggers WHERE enabled=1 AND json_extract(data_json,'$.source.kind')='watcher'")
      .all()) {
      if (!this.watchers.has(String(row.id))) this.watch(this.get(String(row.id)))
    }
  }

  resourceChanged(resourceId: string): void {
    const rows = this.catalog.db
      .prepare("SELECT id FROM triggers WHERE json_extract(data_json,'$.source.resourceId')=?")
      .all(resourceId)
    for (const row of rows) {
      const id = String(row.id)
      this.closeWatcher(id)
      if (this.active) this.watch(this.get(id))
    }
  }

  private closeWatcher(id: string): void {
    this.watchers.get(id)?.close()
    this.watchers.delete(id)
  }

  private watch(rule: TriggerRule): void {
    if (!rule.enabled || rule.source.kind !== 'watcher') return
    const root = this.catalog.resource(rule.source.resourceId).uriOrPath
    try {
      const watcher = watch(root, { persistent: false }, async (_event, file) => {
        const name = file?.toString() ?? ''
        const base = await stat(root, { bigint: true }).catch(() => null)
        const info = base?.isDirectory() ? await stat(path.join(root, name), { bigint: true }).catch(() => null) : base
        if (!this.active || this.watchers.get(rule.id) !== watcher) return
        const fingerprint = createHash('sha256')
          .update(
            JSON.stringify([root, name, String(info?.ctimeNs ?? base?.ctimeNs), String(info?.size), String(info?.ino)])
          )
          .digest('hex')
        try {
          this.fire(rule.id, 'watch:' + fingerprint)
        } catch (error) {
          console.error('[conclave-core] workflow watcher', rule.id, error)
        }
      })
      this.watchers.set(rule.id, watcher)
      watcher.on('error', () => this.closeWatcher(rule.id))
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
        console.error('[conclave-core] workflow watcher', rule.id, error)
    }
  }

  start(): void {
    if (this.active) return
    this.active = true
    this.tick()
    this.timer = setInterval(() => this.tick(), 5000)
    this.timer.unref()
  }

  stop(): void {
    this.active = false
    clearInterval(this.timer)
    for (const id of this.watchers.keys()) this.closeWatcher(id)
  }
}
