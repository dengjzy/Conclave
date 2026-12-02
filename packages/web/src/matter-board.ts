import type { Matter, Node, RunStatus, StageSemantic, WorkbenchSpaceV2, WorkRun } from '@conclave/protocol'
import { t } from './i18n'

const LEGACY_STAGE_TARGETS: Record<Exclude<StageSemantic, 'custom'>, readonly string[]> = {
  pending: ['todo', 'intake', 'pitch', 'open'],
  running: ['doing', 'build', 'draft'],
  review: ['verify', 'review', 'doing'],
  done: ['done', 'published']
}

export function inferredStageSemantic(key: string): StageSemantic {
  if (key === 'review' || key === 'verify') return 'review'
  if (key === 'pending' || LEGACY_STAGE_TARGETS.pending.includes(key)) return 'pending'
  if (key === 'running' || LEGACY_STAGE_TARGETS.running.includes(key)) return 'running'
  if (LEGACY_STAGE_TARGETS.done.includes(key)) return 'done'
  return 'custom'
}

export function normalizeMatterStage(space: Pick<WorkbenchSpaceV2, 'stages'>, stage: string): string {
  if (space.stages.some((entry) => entry.key === stage)) return stage
  if (stage !== 'pending' && stage !== 'running' && stage !== 'review' && stage !== 'done') return stage
  const candidates = LEGACY_STAGE_TARGETS[stage]
  const assigned = space.stages.find(entry => entry.semantic === stage)
  if (assigned) return assigned.key
  const match = candidates.find((candidate) => space.stages.some((entry) => entry.key === candidate && entry.semantic === undefined))
  return match ?? (stage === 'pending' ? space.stages[0]?.key : undefined) ?? stage
}

export function matterStages(
  space: Pick<WorkbenchSpaceV2, 'stages'>,
  matters: readonly Matter[],
  includeCancelled = false
) {
  const stages = [...space.stages]
  for (const matter of matters) {
    if (matter.archivedAt != null) continue
    if (!includeCancelled && matter.stage === 'abandoned') continue
    const normalized = normalizeMatterStage(space, matter.stage)
    if (!stages.some((stage) => stage.key === normalized)) {
      stages.push({
        key: normalized,
        title: normalized === 'abandoned' ? t('Matter.cancelled') : normalized || t('Matter.unstaged')
      })
    }
  }
  return stages.length ? stages : [{ key: 'open', title: t('Matter.open') }]
}

export function visibleMatters(
  matters: readonly Matter[],
  spaceId: string,
  stage?: string,
  space?: Pick<WorkbenchSpaceV2, 'stages'>,
  includeCancelled = false
) {
  return matters.filter((matter) => {
    if (matter.spaceId !== spaceId || matter.archivedAt != null) return false
    if (!includeCancelled && matter.stage === 'abandoned' && stage !== 'abandoned') return false
    if (stage === undefined) return true
    const current = space ? normalizeMatterStage(space, matter.stage) : matter.stage
    return current === stage
  })
}

export function cancelledMattersCount(matters: readonly Matter[], spaceId: string): number {
  return matters.filter((matter) => matter.spaceId === spaceId && matter.archivedAt == null && matter.stage === 'abandoned').length
}

export function spaceNodes(nodes: readonly Node[], spaceId: string): Node[] {
  return nodes.filter((node) => node.allowedSpaces === null || node.allowedSpaces.includes(spaceId))
}

export function finishedRun(status: RunStatus) {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled'
}

export function activeMatterRun(runs: readonly WorkRun[], matter: Matter) {
  return runs.find((run) => run.matterId === matter.id && run.spaceId === matter.spaceId && !finishedRun(run.status))
}

export function pendingGate(run: WorkRun) {
  if (run.status !== 'waiting_human') return undefined
  return run.workflowSnapshot.steps.find(step => step.key === run.currentStepKey && step.kind === 'gate')
}

const statusText = {
  queued: 'Matter.queued', running: 'Matter.running', waiting_peer: 'Matter.waitingPeer', waiting_node: 'Matter.waitingNode',
  waiting_verification: 'Matter.verification', waiting_human: 'Matter.waitingHuman', succeeded: 'Matter.succeeded',
  failed: 'Matter.failed', cancelled: 'Matter.cancelled'
} as const

export function runStatusText(status: RunStatus) { return t(statusText[status]) }
