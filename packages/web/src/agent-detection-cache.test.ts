import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Node, PROTOCOL_VERSION, type Environment, type EnvironmentCheck } from '@conclave/protocol'
import { render, wire } from '../test/workbench-fixture'
import { clearCachedNodeAgents, loadCachedNodeAgents, saveCachedNodeAgents } from './agent-detection-cache'
import { useCore } from './core-store'
import { useNodeAgents } from './installed-agents'
import { usePreferences } from './preferences'

const effects = vi.hoisted(() => new Array<() => unknown>())

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useEffect: (effect: () => unknown) => { effects.push(effect) } }
})

const key = 'conclave.detectedAgentsByNode'
const storage = new Map<string, string>()
const check = (tool: EnvironmentCheck['tool'], status: EnvironmentCheck['status']): EnvironmentCheck => ({ tool, status, path: null, version: null, signedIn: null })
const environment = (...checks: EnvironmentCheck[]): Environment => ({ checks, searchPath: [], checkedAt: 1 })

function renderNodeAgents(nodeId: string) {
  effects.length = 0
  let result: ReturnType<typeof useNodeAgents> | undefined
  function AgentInventory() {
    result = useNodeAgents(nodeId)
    return null
  }
  render(AgentInventory, {})
  return result
}

function runMountEffects() {
  for (const effect of effects.splice(0)) effect()
}

beforeEach(() => {
  storage.clear()
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => storage.set(name, value),
    removeItem: (name: string) => storage.delete(name)
  })
})

afterEach(() => vi.unstubAllGlobals())

it('round-trips agent lists per node and clears the stored inventory', () => {
  expect(loadCachedNodeAgents('local')).toBeNull()
  saveCachedNodeAgents('local', ['claude', 'codex'])
  saveCachedNodeAgents('dell', ['pi'])
  saveCachedNodeAgents('empty-node', [])
  expect(JSON.parse(storage.get(key) ?? '{}')).toEqual({ local: ['claude', 'codex'], dell: ['pi'], 'empty-node': [] })
  expect(loadCachedNodeAgents('local')).toEqual(['claude', 'codex'])
  expect(loadCachedNodeAgents('dell')).toEqual(['pi'])
  expect(loadCachedNodeAgents('empty-node')).toEqual([])
  expect(loadCachedNodeAgents('other')).toBeNull()
  clearCachedNodeAgents()
  expect(storage.has(key)).toBe(false)
  expect(loadCachedNodeAgents('dell')).toBeNull()
})

it('recovers from corrupted JSON and validates each stored agent list', () => {
  storage.set(key, '{bad json')
  expect(loadCachedNodeAgents('local')).toBeNull()
  saveCachedNodeAgents('local', ['codex'])
  expect(loadCachedNodeAgents('local')).toEqual(['codex'])

  storage.set(key, JSON.stringify({ local: ['codex', 'unknown-agent'], dell: ['pi'], invalid: 'claude' }))
  expect(loadCachedNodeAgents('local')).toBeNull()
  expect(loadCachedNodeAgents('dell')).toEqual(['pi'])
  expect(loadCachedNodeAgents('invalid')).toBeNull()
  expect(loadCachedNodeAgents('toString')).toBeNull()
})

it('tolerates unavailable local storage', () => {
  vi.stubGlobal('localStorage', undefined)
  expect(loadCachedNodeAgents('local')).toBeNull()
  expect(() => saveCachedNodeAgents('local', ['claude'])).not.toThrow()
  expect(() => clearCachedNodeAgents()).not.toThrow()
})

it('shows a local loading state on cold boot and restores the detected agents on the first render after reload', () => {
  expect(renderNodeAgents('local')).toEqual({ agents: [], loading: true })
  useCore.setState({ environment: environment(check('claude', 'ok'), check('codex', 'unknown'), check('pi', 'missing')) })
  usePreferences.setState({ disabledAgents: ['claude'] })
  expect(renderNodeAgents('local')).toEqual({ agents: ['codex'], loading: false })
  runMountEffects()
  expect(loadCachedNodeAgents('local')).toEqual(['claude', 'codex'])

  useCore.setState({ environment: null })
  expect(renderNodeAgents('local')).toEqual({ agents: ['codex'], loading: false })
  usePreferences.setState({ disabledAgents: ['claude', 'codex'] })
  expect(renderNodeAgents('local')).toEqual({ agents: ['claude', 'codex'], loading: false })
})

it('shows remote cached agents before inspection completes and saves the refreshed inventory', async () => {
  const dell = Node.parse({ id: 'dell', label: 'Dell', transport: { kind: 'core', url: 'http://127.0.0.1:6123' }, status: 'online' })
  useCore.setState({ nodes: [dell] })
  const { sent, respond } = wire(['node-connection-test'])
  saveCachedNodeAgents('local', ['claude'])
  expect(renderNodeAgents(dell.id)).toEqual({ agents: [], loading: true })

  saveCachedNodeAgents(dell.id, ['codex'])
  usePreferences.setState({ disabledAgents: ['codex'] })
  expect(renderNodeAgents(dell.id)).toEqual({ agents: ['codex'], loading: false })
  expect(sent).toEqual([])
  runMountEffects()
  expect(sent).toMatchObject([{ method: 'nodes.inspect', params: { id: dell.id } }])
  respond('nodes.inspect', { ...dell, core: {
    daemon: true, pty: true, serverVersion: 'test', protocolVersion: PROTOCOL_VERSION, compatible: true,
    environment: environment(check('pi', 'ok'), check('codex', 'missing')), modelProviders: []
  } })
  await expect.poll(() => renderNodeAgents(dell.id)).toEqual({ agents: ['pi'], loading: false })
  runMountEffects()
  expect(loadCachedNodeAgents(dell.id)).toEqual(['pi'])
  expect(loadCachedNodeAgents('local')).toEqual(['claude'])

  clearCachedNodeAgents()
  expect(renderNodeAgents(dell.id)).toEqual({ agents: ['pi'], loading: false })
  wire(['node-connection-test'])
  expect(renderNodeAgents(dell.id)).toEqual({ agents: [], loading: true })
})
