import { beginRender, control, dispatch } from '../test/workbench-events'
import { expect, it } from 'vitest'
import { type StepRun, type WorkRun } from '@conclave/protocol'
import { node, render, run, step, wire, workflow } from '../test/workbench-fixture'
import { RunHistory } from './components/MatterDetail'
import { t } from './i18n'

const execution: WorkRun = {
  ...run,
  workflowSnapshot: {
    ...workflow,
    steps: [{
      ...workflow.steps[0]!, kind: 'exec', title: 'Publish release',
      exec: { nodeId: node.id, command: ['publish'], requiresLease: false, params: {}, inputs: [], requiresGates: [] }
    }]
  }
}
const pending: StepRun = { ...step, status: 'waiting_verification', startedAt: 10, nodeVerificationPending: true }

function view(snapshot: WorkRun, attempt: StepRun) {
  beginRender()
  return render(RunHistory, { run: snapshot, steps: [attempt], messages: [], showChat() {} })
}

it('approves the gate attempt displayed on the timeline', () => {
  const client = wire()
  const html = view(run, step)
  const approve = control('button', 'data-testid', 'gate-approve')
  expect(html).toContain('Approve release?')
  expect(approve.disabled).toBe(false)
  dispatch(approve, 'onClick')
  expect(client.sent).toHaveLength(1)
  expect(client.sent[0]).toMatchObject({ method: 'runs.approve', params: { stepRunId: step.id } })
})

it('requires a verification note before submitting the observed outcome', () => {
  const client = wire()
  view(execution, pending)
  dispatch(control('button', 'children', t('Matter.verify')), 'onClick')
  view(execution, pending)
  const input = control('input', 'aria-label', t('Matter.note'))
  expect(input.required).toBe(true)
  dispatch(input, 'onChange', { target: { value: 'Read back the failed job' } })
  dispatch(control('select', 'aria-label', t('Matter.outcome')), 'onChange', { target: { value: 'failed' } })
  view(execution, pending)
  expect(control('input', 'aria-label', t('Matter.note')).value).toBe('Read back the failed job')
  expect(control('select', 'aria-label', t('Matter.outcome')).value).toBe('failed')
  dispatch(control('form'), 'onSubmit', { preventDefault() {} })
  expect(client.sent[0]).toMatchObject({ method: 'runs.verifyStep', params: { stepRunId: step.id, outcome: 'failed', note: 'Read back the failed job' } })
})

it('resumes a held attempt without approving a gate or verifying its executor', () => {
  const client = wire()
  const html = view(execution, { ...pending, humanPending: true, status: 'waiting_human', nodeVerificationPending: false })
  expect(html).toContain(t('Matter.paused'))
  expect(html).not.toContain('gate-approve')
  dispatch(control('button', 'children', t('Matter.resume')), 'onClick')
  expect(client.sent).toHaveLength(1)
  expect(client.sent[0]).toMatchObject({ method: 'runs.setHumanPending', params: { stepRunId: step.id, pending: false } })
})

it('cancels the displayed run even when it has several steps', () => {
  const client = wire()
  const html = view(execution, pending)
  expect(html).toContain('Publish release')
  dispatch(control('button', 'children', t('Matter.cancelRun')), 'onClick')
  expect(client.sent[0]).toMatchObject({ method: 'runs.cancel', params: { id: run.id } })
})
