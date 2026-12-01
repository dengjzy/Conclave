import type { Matter, RunStatus, WorkbenchSpaceV2, WorkRun } from '@conclave/protocol'
import { t } from './i18n'

export function matterStages(space: Pick<WorkbenchSpaceV2, 'stages'>, matters: readonly Matter[]) {
  const stages = [...space.stages]
  for (const matter of matters) {
    if (matter.archivedAt == null && !stages.some(stage => stage.key === matter.stage)) {
      stages.push({ key: matter.stage, title: matter.stage || t('Matter.unstaged') })
    }
  }
  return stages.length ? stages : [{ key: 'open', title: t('Matter.open') }]
}

export function visibleMatters(matters: readonly Matter[], spaceId: string, stage?: string) {
  return matters.filter(matter => matter.spaceId === spaceId && matter.archivedAt == null && (stage === undefined || matter.stage === stage))
}

export function finishedRun(status: RunStatus) {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled'
}

export function activeMatterRun(runs: readonly WorkRun[], matter: Matter) {
  return runs.find(run => run.matterId === matter.id && run.spaceId === matter.spaceId && !finishedRun(run.status))
}

const statusText = {
  queued: 'Matter.queued', running: 'Matter.running', waiting_peer: 'Matter.waitingPeer', waiting_node: 'Matter.waitingNode',
  waiting_verification: 'Matter.verification', waiting_human: 'Matter.waitingHuman', succeeded: 'Matter.succeeded',
  failed: 'Matter.failed', cancelled: 'Matter.cancelled'
} as const

export function runStatusText(status: RunStatus) { return t(statusText[status]) }
