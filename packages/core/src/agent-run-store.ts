import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { AGENT_KINDS, AgentKind, type AgentStats } from '@conclave/protocol'
import { median } from './median'

// run: the first time an agent worked on the task · continue: picked up again in the same worktree
export const RunKind = z.enum(['run', 'continue'])
// submit: the task was handed in · closed: marked done while the agent still worked
export const RunEnd = z.enum(['submit', 'closed'])
// accepted: the user took the result · continued: they sent it back to change · redone: they gave
// up on it and started over · closed: marked done mid-run, which says nothing about the result
export const RunOutcome = z.enum(['accepted', 'continued', 'redone', 'closed'])
export type RunOutcome = z.infer<typeof RunOutcome>

export const AgentRun = z.object({
  id: z.string(),
  taskId: z.string(),
  kind: RunKind,
  agent: AgentKind,
  // What the run's agent reported.
  model: z.string().nullable(),
  effort: z.string().nullable(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  endedBy: RunEnd.nullable().catch(null),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  totalTokens: z.number().nullable(),
  // The agent's own working time, summed over its turns; wall time also counts the user's.
  workMs: z.number().nullable(),
  outcome: RunOutcome.nullable().catch(null),
  outcomeAt: z.number().nullable()
})
export type AgentRun = z.infer<typeof AgentRun>

const SELECT = `SELECT id, task_id AS taskId, kind, agent, model, effort, started_at AS startedAt,
  ended_at AS endedAt, ended_by AS endedBy, input_tokens AS inputTokens,
  output_tokens AS outputTokens, total_tokens AS totalTokens, work_ms AS workMs, outcome,
  outcome_at AS outcomeAt FROM agent_runs`

// Historical task statistics remain available to the usage dashboard.
export class AgentRunStore {
  private readonly db: DatabaseSync

  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
  }

  close(): void {
    this.db.close()
  }

  list(): AgentRun[] {
    return this.db.prepare(`${SELECT} ORDER BY started_at, rowid`).all().map((row) => AgentRun.parse(row))
  }

  endedSince(since: number): AgentRun[] {
    return this.db.prepare(`${SELECT} WHERE ended_at >= ? ORDER BY started_at, rowid`).all(since).map((row) => AgentRun.parse(row))
  }

  stats(): AgentStats[] {
    return summarizeRuns(this.list())
  }

}

// One row per agent and model, from the runs that have ended; agents in their usual order, a
// known model before the unknown one, busier models first.
export function summarizeRuns(runs: readonly AgentRun[]): AgentStats[] {
  const groups = new Map<string, { agent: AgentKind; model: string | null; runs: AgentRun[] }>()
  for (const run of runs) {
    if (run.endedAt === null) continue
    const key = JSON.stringify([run.agent, run.model])
    const group = groups.get(key) ?? { agent: run.agent, model: run.model, runs: [] }
    group.runs.push(run)
    groups.set(key, group)
  }
  const stats = [...groups.values()].map(({ agent, model, runs: group }): AgentStats => {
    const count = (outcome: RunOutcome) => group.filter((run) => run.outcome === outcome).length
    return {
      agent,
      model,
      runs: group.length,
      decided: count('accepted') + count('continued') + count('redone'),
      accepted: count('accepted'),
      continued: count('continued'),
      redone: count('redone'),
      medianDurationMs: median(group.flatMap((run) => (run.endedAt === null ? [] : [run.endedAt - run.startedAt]))),
      medianTokens: median(group.flatMap((run) => (run.totalTokens === null ? [] : [run.totalTokens])))
    }
  })
  return stats.sort(
    (a, b) =>
      AGENT_KINDS.indexOf(a.agent) - AGENT_KINDS.indexOf(b.agent) ||
      Number(a.model === null) - Number(b.model === null) ||
      b.runs - a.runs
  )
}
