import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { WorkflowCatalog } from './workflow-catalog'
import { OutboxStore } from './outbox-store'
import { OutboxWorker } from './outbox-worker'
import { openSharedDatabase } from './sqlite-transaction'
import { CoreDatabase } from './core-database'
import { MatterInput } from '@conclave/protocol'

const tempDirs: string[] = []

function makeDbFile(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'conclave-outbox-'))
  tempDirs.push(dir)
  return path.join(dir, 'conclave.db')
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('OutboxStore and OutboxWorker', () => {
  it('commits matter state, domain events, and outbox effects atomically and rolls back together on failure', () => {
    const dbFile = makeDbFile()
    const db = openSharedDatabase(dbFile)
    const tasks = new CoreDatabase(db)
    const catalog = new WorkflowCatalog(db)
    const outbox = new OutboxStore(db)

    expect(() => {
      outbox.transaction(() => {
        catalog.saveMatter(MatterInput.parse({ spaceId: 'default', title: 'Atomic', stage: 'new' }))
        outbox.recordEvent('flow:flow-abort', 'flow.started', { taskId: 'task-1' })
        outbox.enqueue({ laneKey: 'flow:flow-abort', type: 'flow.advance', payload: { flowId: 'flow-abort' } })
        throw new Error('simulated failure before commit')
      })
    }).toThrow('simulated failure before commit')

    expect(catalog.matters('default')).toHaveLength(0)
    expect(outbox.listEffects()).toHaveLength(0)
    expect(outbox.listEvents('flow:flow-abort')).toHaveLength(0)

    const okFlowId = randomUUID()
    outbox.transaction(() => {
      catalog.saveMatter(MatterInput.parse({ id: okFlowId, spaceId: 'default', title: 'Atomic', stage: 'new' }))
      outbox.recordEvent(`flow:${okFlowId}`, 'flow.started', { taskId: 'task-2' })
      outbox.enqueue({ laneKey: `flow:${okFlowId}`, type: 'flow.advance', payload: { flowId: okFlowId } })
    })

    expect(catalog.matters('default')).toHaveLength(1)
    expect(outbox.listEffects('pending')).toHaveLength(1)
    expect(outbox.listEvents(`flow:${okFlowId}`)).toHaveLength(1)

    tasks.close()
    db.close()
  })

  it('executes same-lane effects sequentially and recovers interrupted effects after restart', async () => {
    const dbFile = makeDbFile()
    const db = openSharedDatabase(dbFile)
    const tasks = new CoreDatabase(db)
    const outbox = new OutboxStore(db)

    const e1 = outbox.enqueue({ laneKey: 'flow:lane-1', type: 'step', payload: { order: 1 } })
    const e2 = outbox.enqueue({ laneKey: 'flow:lane-1', type: 'step', payload: { order: 2 } })
    const processBound = outbox.enqueue({ laneKey: 'flow:lane-2', type: 'spawn', payload: { pid: 1 }, processBound: true })

    // Simulate a crash while e1 and processBound were mid-flight.
    expect(outbox.claim(e1.id)?.status).toBe('running')
    expect(outbox.claim(processBound.id)?.status).toBe('running')
    db.close()

    const db2 = openSharedDatabase(dbFile)
    const outbox2 = new OutboxStore(db2)
    const executed: number[] = []
    const worker = new OutboxWorker(outbox2, {
      step: async (effect) => {
        const parsed = z.object({ order: z.number() }).parse(JSON.parse(effect.payload))
        await new Promise((resolve) => setTimeout(resolve, parsed.order === 1 ? 20 : 1))
        executed.push(parsed.order)
      },
      spawn: async () => {
        executed.push(999)
      }
    })

    const recovered = await worker.recoverAndDrain()
    expect(recovered).toEqual({ retired: 1, requeued: 1 })
    expect(executed).toEqual([1, 2])
    expect(outbox2.get(e1.id)?.status).toBe('done')
    expect(outbox2.get(e2.id)?.status).toBe('done')
    expect(outbox2.get(processBound.id)?.status).toBe('failed')
    expect(outbox2.get(processBound.id)?.lastError).toBe('interrupted-by-restart')
    expect(outbox2.listEvents('flow:lane-2').some((ev) => ev.type === 'outbox.retired')).toBe(true)

    await worker.close()
    tasks.close()
    db2.close()
  })
})
