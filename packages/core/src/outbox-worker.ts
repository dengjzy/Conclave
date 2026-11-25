import type { OutboxEffect, OutboxStore } from './outbox-store'

export type OutboxHandler = (effect: OutboxEffect) => Promise<void>

export class OutboxWorker {
  private readonly lanes = new Map<string, Promise<void>>()
  private readonly handlers = new Map<string, OutboxHandler>()
  private closed = false

  constructor(
    private readonly store: OutboxStore,
    handlers: Record<string, OutboxHandler> = {},
    private readonly onError: (effect: OutboxEffect, error: unknown) => void = (effect, error) => {
      console.error(`[conclave-core] outbox effect ${effect.type} (${effect.id}) failed:`, error)
    }
  ) {
    for (const [type, handler] of Object.entries(handlers)) {
      this.handlers.set(type, handler)
    }
  }

  register(type: string, handler: OutboxHandler): void {
    this.handlers.set(type, handler)
  }

  notify(laneKey?: string): void {
    if (this.closed) return
    if (laneKey) {
      this.scheduleLane(laneKey)
      return
    }
    for (const lane of this.store.pendingLanes()) {
      this.scheduleLane(lane)
    }
  }

  async recoverAndDrain(): Promise<{ retired: number; requeued: number }> {
    const recovered = this.store.recoverOnStartup()
    await this.drain()
    return recovered
  }

  async drain(laneKey?: string): Promise<void> {
    if (laneKey) {
      this.scheduleLane(laneKey)
      await (this.lanes.get(laneKey) ?? Promise.resolve())
      return
    }
    this.notify()
    while (this.lanes.size > 0) {
      await Promise.all([...this.lanes.values()])
    }
  }

  async close(): Promise<void> {
    this.closed = true
    await Promise.all([...this.lanes.values()])
  }

  private scheduleLane(laneKey: string): void {
    if (this.closed || this.lanes.has(laneKey)) return
    const run = this.runLane(laneKey).finally(() => {
      if (this.lanes.get(laneKey) === run) {
        this.lanes.delete(laneKey)
      }
      if (!this.closed && this.store.nextPendingForLane(laneKey)) {
        this.scheduleLane(laneKey)
      }
    })
    this.lanes.set(laneKey, run)
  }

  private async runLane(laneKey: string): Promise<void> {
    while (!this.closed) {
      const next = this.store.nextPendingForLane(laneKey)
      if (!next) break
      const claimed = this.store.claim(next.id)
      if (!claimed) continue
      const handler = this.handlers.get(claimed.type)
      if (!handler) {
        this.store.fail(claimed.id, `missing outbox handler for ${claimed.type}`, false)
        continue
      }
      try {
        await handler(claimed)
        this.store.complete(claimed.id)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.store.fail(claimed.id, message, true)
        this.onError(claimed, error)
        // Yield a tick before retrying or continuing after failure.
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
  }
}
