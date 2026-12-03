import { lease, render, node, run, step, message, chat, workflow } from '../../test/workbench-fixture'
import { beforeEach, expect, it } from 'vitest'
import { useCore } from '../core-store'
import { RunHistory } from './MatterDetail'

let currentRun = run
let rows = [step]
function asExec() {
  currentRun = { ...run, workflowSnapshot: { ...workflow, steps: [{ ...workflow.steps[0]!, kind: 'exec', title: 'Run command',
    exec: { nodeId: node.id, command: ['version'], requiresLease: false, params: {}, inputs: [], requiresGates: [] } }] } }
}
beforeEach(() => {
  currentRun = run
  rows = [step]
})

const view = () => render(RunHistory, { run: currentRun, steps: rows, messages: [message], showChat() {} })

it("shows the approval and gate prompt for the current attempt", () => {
  const html = view()
  expect(html).toContain("Approve release?")
  expect(html).toContain("gate-approve")
  expect(html).toContain("Sign off")
  expect(html).toContain("Waiting for approval")
  expect(html).toContain("lab-node")
  expect(html).not.toContain("Verify step")
  expect(html).not.toContain("Retry")
})

it("renders the snapshotted title when the live workflow has changed", () => {
  currentRun = { ...run, workflowSnapshot: { ...workflow, name: 'Pinned definition' } }
  const html = view()
  expect(html).toContain("Pinned definition")
  expect(html).toContain("Approve release?")
  expect(html).toContain("Sign off")
  expect(html).toContain("lab-node")
  expect(html).not.toContain("Release workflow")
})

it("hides the cancellation action for a completed run", () => {
  currentRun = { ...run, status: 'succeeded' }
  const html = view()
  expect(html).toContain("Succeeded")
  expect(html).toContain("Sign off")
  expect(html).toContain("#1")
  expect(html).not.toContain("Cancel run")
  expect(html).not.toContain("gate-approve")
})

it("shows cancelled step state without an approval", () => {
  rows = [{ ...step, status: 'cancelled' }]
  const html = view()
  expect(html).toContain("Cancelled")
  expect(html).toContain("Sign off")
  expect(html).toContain("#1")
  expect(html).toContain("lab-node")
  expect(html).not.toContain("gate-approve")
  expect(html).not.toContain("Pause")
})

it("shows lane and attempt for parallel work", () => {
  rows = [{ ...step, stepKey: 'parallel', laneKey: 'writer', attempt: 2 }]
  const html = view()
  expect(html).toContain("writer")
  expect(html).toContain("parallel")
  expect(html).toContain("#2")
  expect(html).toContain("Pause")
  expect(html).not.toContain("Sign off")
  expect(html).not.toContain("Approve release?")
})

it("distinguishes a held worker from a gate", () => {
  rows = [{ ...step, stepKey: 'build', status: 'waiting_human', humanPending: true }]
  const html = view()
  expect(html).toContain("Paused by operator")
  expect(html).toContain("Resume")
  expect(html).toContain("build")
  expect(html).toContain("lab-node")
  expect(html).not.toContain("gate-approve")
  expect(html).not.toContain("Verify step")
})

it("protects terminal steps from additional manual holds", () => {
  rows = [{ ...step, stepKey: 'build', status: 'succeeded' }]
  const html = view()
  expect(html).toContain("Succeeded")
  expect(html).toContain("build")
  expect(html).toContain("#1")
  expect(html).toContain("lab-node")
  expect(html).not.toContain("Pause")
  expect(html).not.toContain("Resume")
})

it("lists step lease nodes beside host identity", () => {
  rows = [{ ...step, leaseNodeIds: ['servo', 'console'] }]
  const html = view()
  expect(html).toContain("servo, console")
  expect(html).toContain("lab-node")
  expect(html).toContain("Sign off")
  expect(html).toContain("#1")
  expect(html).not.toContain("Verify step")
})

it("reveals the transcript entry for a bound conversation", () => {
  rows = [{ ...step, conversationId: chat.id }]
  const html = view()
  expect(html).toContain("Open conversation")
  expect(html).toContain("Sign off")
  expect(html).toContain("Approve release?")
  expect(html).toContain("lab-node")
  expect(html).not.toContain("Peer messages")
})

it("displays the worker summary when it returns", () => {
  rows = [{ ...step, outputSummary: '12 checks passed', status: 'succeeded' }]
  const html = view()
  expect(html).toContain("12 checks passed")
  expect(html).toContain("Succeeded")
  expect(html).toContain("Sign off")
  expect(html).toContain("#1")
  expect(html).not.toContain("gate-approve")
})

it("preserves error diagnostics for failed steps", () => {
  rows = [{ ...step, error: 'link down', status: 'failed' }]
  const html = view()
  expect(html).toContain("link down")
  expect(html).toContain("Failed")
  expect(html).toContain("Sign off")
  expect(html).toContain("lab-node")
  expect(html).not.toContain("gate-approve")
  expect(html).not.toContain("Retry")
})

it("offers retries within the attempt budget", () => {
  currentRun = { ...run, workflowSnapshot: { ...workflow, steps: workflow.steps.map(s => ({ ...s, maxRetries: 1 })) } }
  rows = [{ ...step, status: 'failed' }]
  const html = view()
  expect(html).toContain("Retry")
  expect(html).toContain("Failed")
  expect(html).toContain("Sign off")
  expect(html).toContain("#1")
  expect(html).not.toContain("gate-approve")
})

it("requires manual verification on uncertain started exec steps", () => {
  asExec()
  rows = [{ ...step, startedAt: 1, nodeVerificationPending: true, status: 'waiting_verification' }]
  const html = view()
  expect(html).toContain("Verify step")
  expect(html).toContain("Needs verification")
  expect(html).toContain("Run command")
  expect(html).toContain("lab-node")
  expect(html).not.toContain("gate-approve")
})

it("prevents manual verification for a job with external tracking", () => {
  asExec()
  rows = [{ ...step, startedAt: 1, externalRunId: 'job-1', nodeVerificationPending: true, status: 'waiting_verification' }]
  const html = view()
  expect(html).toContain("Needs verification")
  expect(html).toContain("Run command")
  expect(html).toContain("lab-node")
  expect(html).not.toContain("Verify step")
  expect(html).not.toContain("gate-approve")
})

it("displays peer delivery and both endpoints when enabled", () => {
  currentRun = { ...run, workflowSnapshot: { ...workflow, peerPolicy: { enabled: true, maxHops: 6, maxWallClockMs: 10000 } } }
  const html = view()
  expect(html).toContain("Peer messages")
  expect(html).toContain("worker")
  expect(html).toContain("reviewer")
  expect(html).toContain("queued")
  expect(html).toContain("Review ready")
  expect(html).not.toContain("Rejected")
})

it("does not expose peer traffic when a run has no peer policy", () => {
  const html = view()
  expect(html).toContain("Release workflow")
  expect(html).toContain("Sign off")
  expect(html).toContain("Approve release?")
  expect(html).not.toContain("Peer messages")
  expect(html).not.toContain("Review ready")
  expect(html).not.toContain("worker")
})

it("renders an empty timeline for a run before its first attempt", () => {
  rows = []
  currentRun = { ...run, status: 'queued' }
  const html = view()
  expect(html).toContain("Release workflow")
  expect(html).toContain("Queued")
  expect(html).toContain("Cancel run")
  expect(html).toContain("matter-steps")
  expect(html).not.toContain("Sign off")
  expect(html).not.toContain("gate-approve")
})

it('lets the operator finish an uncertain exec after manually releasing the lease', () => {
  asExec()
  rows = [{ ...step, startedAt: 1, status: 'running' }]
  useCore.setState({ leases: [{ ...lease, status: 'unverified' }] })
  expect(view()).not.toContain('Verify step')
  useCore.setState({ leases: [{ ...lease, releasedAt: 5, verifyNote: 'Bench confirmed idle', status: 'released' }] })
  expect(view()).toContain('Verify step')
})

it.each([
  ['queued', 'Queued', true],
  ['running', 'Running', true],
  ['waiting_peer', 'Waiting for peer', true],
  ['waiting_node', 'Waiting for node', true],
  ['waiting_verification', 'Needs verification', true],
  ['waiting_human', 'Waiting for approval', true],
  ['failed', 'Failed', false],
  ['succeeded', 'Succeeded', false],
  ['cancelled', 'Cancelled', false]
] as const)('keeps %s runs cancellable only while active', (status, label, cancellable) => {
  currentRun = { ...run, status }
  rows = [{ ...step, status }]
  const html = view()
  expect(html).toContain(`data-status="${status}"`)
  expect(html).toContain(label)
  expect(html.includes('Cancel run')).toBe(cancellable)
  expect(html.includes('gate-approve')).toBe(status === 'waiting_human')
})

it('shows one readable label per node while retaining the host and lease IDs', () => {
  useCore.setState({ nodes: [node, { ...node, id: 'lab-2', label: 'Second bench' }] })
  rows = [{ ...step, leaseNodeIds: [step.hostNodeId, 'lab-2'] }]
  const html = view()
  expect(html).toContain('Bench, Second bench')
  expect(html).not.toContain('Bench, Bench')
  expect(html).toContain('Host node: lab-node')
  expect(html).toContain('Leased nodes: lab-node, lab-2')
})
