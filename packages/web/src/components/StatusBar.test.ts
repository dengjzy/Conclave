import type { StateCreator } from 'zustand'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, type ListeningPort, type RpcConnection, type Terminal } from '@conclave/protocol'
import { useCore } from '../core-store'
import { usePorts } from '../port-state'
import { StatusFooter, UtilityToolbar } from './StatusBar'

const captured = vi.hoisted(() => {
  const nodes: { type: unknown; props: Record<string, unknown> }[] = []
  return { nodes, values: new Map<number, unknown>(), cursor: 0 }
})

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return {
    ...react,
    useLayoutEffect: () => {},
    useState: (initial: unknown) => {
      const index = captured.cursor++
      if (!captured.values.has(index)) captured.values.set(index, typeof initial === 'function' ? initial() : initial)
      return [
        captured.values.get(index),
        (next: unknown) => captured.values.set(index, typeof next === 'function' ? next(captured.values.get(index)) : next)
      ]
    }
  }
})

vi.mock('react/jsx-runtime', async (importOriginal) => {
  const runtime = await importOriginal<typeof import('react/jsx-runtime')>()
  const capture = (...args: Parameters<typeof runtime.jsx>) => {
    const [type, props] = args
    if (props && typeof props === 'object') captured.nodes.push({ type, props: Object.fromEntries(Object.entries(props)) })
    return runtime.jsx(...args)
  }
  return { ...runtime, jsx: capture, jsxs: capture }
})

vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const runtime = await importOriginal<typeof import('react/jsx-dev-runtime')>()
  return {
    ...runtime,
    jsxDEV: (...args: Parameters<typeof runtime.jsxDEV>) => {
      const [type, props] = args
      if (props && typeof props === 'object') captured.nodes.push({ type, props: Object.fromEntries(Object.entries(props)) })
      return runtime.jsxDEV(...args)
    }
  }
})

vi.mock('react-dom', async (importOriginal) => {
  const dom = await importOriginal<typeof import('react-dom')>()
  return { ...dom, createPortal: (children: unknown) => children }
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return {
    ...zustand,
    create: <T>() => (initializer: StateCreator<T>) => {
      const store = zustand.create(initializer)
      return Object.assign((selector?: (state: T) => unknown) => (selector ? selector(store.getState()) : store.getState()), store)
    }
  }
})

const terminal: Terminal = { id: 'a93355f2-8c3b-4dfd-b933-fd71d24cd901', sessionId: 'shell', cwd: '/project', title: 'Shell', createdAt: 0 }
const port: ListeningPort = {
  sessionId: terminal.sessionId, pid: 1, startedAt: '0', port: 3000, address: '127.0.0.1', command: 'server', canStop: true,
  terminalId: terminal.id, conversationId: null, taskId: null, cwd: terminal.cwd, label: null
}
const rpc: RpcConnection = {
  ...createRpcClient(() => {}), close() {}, closed: Promise.resolve(), features: ['ports', 'keep-awake', 'schedules']
}

function render(element: ReactElement) {
  captured.nodes = []
  captured.cursor = 0
  return renderToStaticMarkup(element)
}

function button(attribute: string, value: string) {
  const control = captured.nodes.find(node => node.type === 'button' && node.props[attribute] === value)
  if (!control) throw new Error(`Missing button for ${attribute}=${value}`)
  return control.props
}

function click(control: Record<string, unknown>) {
  const onClick = control.onClick
  if (typeof onClick !== 'function') throw new Error('Missing button action')
  onClick()
}

beforeEach(() => {
  vi.stubGlobal('document', { activeElement: null, body: {} })
  useCore.setState(useCore.getInitialState(), true)
  usePorts.setState(usePorts.getInitialState(), true)
  captured.values.clear()
  captured.cursor = 0
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('UtilityToolbar', () => {
  it('toggles each utility panel and reflects the dock state', () => {
    useCore.setState({ rpc, terminals: [terminal] })
    const toolbar = createElement(UtilityToolbar)
    expect(render(toolbar)).toContain('data-testid="utility-toolbar"')
    for (const [utility, panel] of [['terminal', 'terminalPanelOpen'], ['files', 'filesPanelOpen'], ['ports', 'portsPanelOpen']] as const) {
      const control = () => button('className', `tool-button topbar-utility statusbar-${utility}`)
      expect(control()).toMatchObject({ 'aria-label': expect.any(String), 'aria-pressed': false, 'data-tooltip': expect.any(String), 'data-tooltip-side': 'bottom-end' })
      click(control())
      expect(useCore.getState()[panel]).toBe(true)
      expect(render(toolbar)).toContain('data-dock-open="true"')
      expect(control()['aria-pressed']).toBe(true)
      click(control())
      expect(useCore.getState()[panel]).toBe(false)
      expect(render(toolbar)).not.toContain('data-dock-open')
    }
  })

  it('uses compact icons with counts only for nonempty terminals and ports', () => {
    const toolbar = createElement(UtilityToolbar)
    expect(render(toolbar)).not.toContain('statusbar-ports')
    useCore.setState({ rpc })
    expect(render(toolbar)).not.toContain('statusbar-count')
    useCore.setState({ terminals: [terminal] })
    usePorts.setState({ list: { problem: null, ports: [port, { ...port, pid: 2, port: 3001 }] } })
    const html = render(toolbar)
    expect(html).not.toContain('statusbar-label')
    expect(html.match(/<span class="statusbar-count">\d+<\/span>/g)).toEqual([
      '<span class="statusbar-count">1</span>',
      '<span class="statusbar-count">2</span>'
    ])
  })
})

describe('StatusFooter', () => {
  it('puts Settings first, followed by connection, awake, schedules and usage', () => {
    useCore.setState({
      rpc,
      connection: 'waiting-for-core',
      awake: { mode: 'auto', active: true, workingAgents: 1, supported: true, problem: null },
      schedules: [{
        id: terminal.id, target: { kind: 'task', taskId: 'task' }, title: 'Scheduled task', agent: 'codex', notBefore: null,
        resetsAt: null, status: 'waiting', conversationId: null, attempts: 0, error: null, createdAt: 0, settledAt: null
      }],
      usage: { codex: {
        agent: 'codex', status: 'ok', plan: null, error: null, updatedAt: 0, resetCredits: null,
        windows: [{ kind: 'session', model: null, usedPercent: 20, windowMinutes: 300, resetsAt: null }]
      } }
    })
    const footer = createElement(StatusFooter)
    const offline = render(footer)
    expect(offline).toMatch(/^<footer[^>]*><button[^>]*data-testid="open-settings"/)
    expect(offline).toContain('data-state="waiting-for-core"')
    expect(offline.match(/statusbar-settings|class="connection"|statusbar-awake"|statusbar-schedules"|statusbar-group/g)).toEqual([
      'statusbar-settings', 'class="connection"', 'statusbar-awake"', 'statusbar-schedules"', 'statusbar-group'
    ])
    expect(button('className', 'tool-button statusbar-awake')['data-tooltip-side']).toBe('top-start')
    expect(button('className', 'tool-button statusbar-schedules')['data-tooltip-side']).toBe('top-start')
    expect(offline).toContain('title="Codex · 5h 20%"')
    expect(offline).toContain('<span class="usage-window-name">5h </span>20%')
    useCore.setState({ connection: 'connected' })
    expect(render(footer)).not.toContain('class="connection"')
  })

  it('toggles Settings from the sidebar and corner variants', () => {
    const settings = () => button('data-testid', 'open-settings')
    const sidebar = render(createElement(StatusFooter))
    expect(sidebar).toContain('data-variant="sidebar"')
    expect(sidebar).toContain('data-testid="call-dock"')
    expect(sidebar).not.toContain('topbar-utility')
    expect(settings()).toMatchObject({ 'aria-pressed': false, 'data-tooltip-side': 'top-start' })
    click(settings())
    expect(useCore.getState().settingsOpen).toBe(true)
    const corner = render(createElement(StatusFooter, { variant: 'corner' }))
    expect(corner).toContain('data-variant="corner"')
    expect(corner).toContain('data-testid="call-dock"')
    expect(settings()['aria-pressed']).toBe(true)
    click(settings())
    expect(useCore.getState().settingsOpen).toBe(false)
  })
})
