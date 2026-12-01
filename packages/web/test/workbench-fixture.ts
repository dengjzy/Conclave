import { beforeEach, vi } from 'vitest'
import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StateCreator } from 'zustand'
import {
  Artifact, Conversation, Matter, Node, NodeLease, PeerMessage, Resource, StepRun, TriggerRule, WorkbenchSpaceV2,
  WorkflowDefinition, WorkRun, createRpcClient, type RpcConnection
} from '@conclave/protocol'
import { useCore } from '../src/core-store'
import { usePreferences } from '../src/preferences'
import { setLocale } from '../src/i18n'

vi.hoisted(() => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} })
})

// Server-render fixture changes through the live store, bypassing Zustand's fixed hydration snapshot.
vi.mock('zustand', async importOriginal => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((select: (state: T) => unknown) => select(store.getState()), store)
  } }
})

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const space = WorkbenchSpaceV2.parse({
  id: 'lab', name: 'Release lab', createdAt: 1, updatedAt: 1,
  stages: [{ key: 'draft', title: 'Draft' }, { key: 'review', title: 'Review' }]
})
export const matter = Matter.parse({
  id: id(1), title: 'Prepare release', spaceId: space.id, stage: 'draft', body: 'Collect evidence', createdAt: 1, updatedAt: 1
})
export const workflow = WorkflowDefinition.parse({
  id: 'release', name: 'Release workflow', spaceId: space.id,
  steps: [{ kind: 'gate', key: 'review', title: 'Sign off', gate: { prompt: 'Approve release?' } }]
})
export const run = WorkRun.parse({
  id: id(2), spaceId: space.id, matterId: matter.id, workflowId: workflow.id, workflowSnapshot: workflow,
  requestId: 'release-request', status: 'waiting_human', createdAt: 2, updatedAt: 2
})
export const step = StepRun.parse({ id: id(3), runId: run.id, spaceId: space.id, stepKey: 'review', attempt: 1, status: 'waiting_human', hostNodeId: 'lab-node' })
export const node = Node.parse({ id: 'lab-node', label: 'Bench', transport: { kind: 'local' }, status: 'online', allowedSpaces: [space.id] })
export const lease = NodeLease.parse({ id: id(4), nodeId: node.id, runId: run.id, stepRunId: step.id, holderLabel: 'Release owner', status: 'active', acquiredAt: 1, expiresAt: 3, heartbeatAt: 2 })
export const resource = Resource.parse({ id: id(5), spaceId: space.id, label: 'Release repo', kind: 'git_repo', uriOrPath: '/repo', defaultAccess: 'worktree', createdAt: 1, updatedAt: 1 })
export const trigger = TriggerRule.parse({ id: id(6), spaceId: space.id, matterId: matter.id, name: 'Ship', workflowId: workflow.id, source: { kind: 'manual' }, createdAt: 1, updatedAt: 1 })
export const artifact = Artifact.parse({ id: id(7), spaceId: space.id, matterId: matter.id, runId: run.id, stepRunId: step.id, kind: 'report', title: 'Release evidence', uriOrPath: '/out/release.md', createdAt: 3 })
export const message = PeerMessage.parse({ id: id(8), runId: run.id, spaceId: space.id, fromStepRunId: step.id, toStepRunId: id(9), fromPeer: 'worker', toPeer: 'reviewer', hopNumber: 1, idempotencyKey: 'review', requestFingerprint: 'abcd', body: 'Review ready', status: 'queued', createdAt: 3 })
export const chat = Conversation.parse({ id: id(10), spaceId: space.id, title: 'Side chat', titleLocked: true, agent: 'claude', workspacePath: '/repo', projectPaths: ['/repo'], managedWorkspace: false, sessionId: 'session', createdAt: 1, updatedAt: 1 })

export function wire() {
  const sent: Array<{ id: number; method: string; params: Record<string, unknown> }> = []
  const client = createRpcClient(frame => sent.push(JSON.parse(frame)))
  const rpc: RpcConnection = { ...client, features: ['workflow-runs-v2'], close: () => {}, closed: new Promise(() => {}) }
  const respond = (method: string, result: unknown) => {
    const frame = sent.findLast(frame => frame.method === method)
    if (!frame) throw new Error('Missing call to ' + method)
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }))
  }
  useCore.setState({ rpc, connection: 'connected' })
  return { rpc, sent, respond }
}

export function seedSpace() {
  usePreferences.setState({ activeSpaceId: space.id })
  useCore.setState({ spaces: [space], matters: [matter], nodes: [node], leases: [lease], workflows: [workflow], runs: [run], resources: [resource], triggers: [trigger], conversations: { [chat.id]: chat } })
}

export function render<P extends object>(component: ComponentType<P>, props: P) {
  return renderToStaticMarkup(createElement(component, props))
}

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  usePreferences.setState(usePreferences.getInitialState(), true)
  setLocale('en')
})
