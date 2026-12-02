import { useState } from 'react'
import type { WorkRun } from '@conclave/protocol'
import { activeSpaceSnapshot, perform, refreshSpace } from '../core-store'
import { t } from '../i18n'
import { pendingGate } from '../matter-board'

export function RunGateAction({ run }: { run: WorkRun }) {
  const [busy, setBusy] = useState(false)
  const steps = run.workflowSnapshot.steps
  const gate = pendingGate(run)
  if (gate?.kind !== 'gate') return null
  const position = steps.indexOf(gate) + 1
  const approve = async () => {
    setBusy(true)
    try {
      await perform(async rpc => {
        const attempts = await rpc.call('runs.steps', { runId: run.id })
        const step = attempts.findLast(attempt => attempt.stepKey === gate.key && attempt.status === 'waiting_human')
        if (step && activeSpaceSnapshot().space.id === run.spaceId) {
          await rpc.call('runs.approve', { stepRunId: step.id })
        }
      })
      await refreshSpace()
    } finally { setBusy(false) }
  }
  return (
    <div className="run-gate-action" data-status={run.status}>
      <span>{t('Nodes.gateStep', { position, total: steps.length, name: gate.title })}</span>
      <button type="button" className="button" disabled={busy} title={gate.gate.prompt}
        onClick={() => void approve()}>{t('Matter.approve')}</button>
    </div>
  )
}
