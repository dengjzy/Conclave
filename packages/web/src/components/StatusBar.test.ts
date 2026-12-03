import type { StateCreator } from 'zustand'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCore } from '../core-store'
import { CallDock } from './StatusBar'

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

function render() {
  captured.nodes = []
  captured.cursor = 0
  return renderToStaticMarkup(createElement(CallDock))
}

beforeEach(() => {
  vi.stubGlobal('document', { activeElement: null, body: {} })
  useCore.setState(useCore.getInitialState(), true)
  captured.values.clear()
  captured.cursor = 0
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('StatusBar', () => {
  it('keeps the Call Dock available for every open utility panel', () => {
    for (const panel of ['filesPanelOpen', 'portsPanelOpen', 'terminalPanelOpen'] as const) {
      useCore.setState({ [panel]: true })
      expect(render()).toContain('data-testid="call-dock" data-dock-open="true"')
      useCore.setState({ [panel]: false })
      expect(render()).not.toContain('data-dock-open')
    }
  })

  it('puts the connection hint first when disconnected and hides it after reconnecting', () => {
    useCore.setState({ connection: 'waiting-for-core' })
    const offline = render()
    expect(offline).toContain('data-state="waiting-for-core"')
    expect(offline.indexOf('class="connection"')).toBeLessThan(offline.indexOf('statusbar-terminal'))
    useCore.setState({ connection: 'connected' })
    expect(render()).not.toContain('class="connection"')
  })

  it('opens Settings beside the quota and utility controls', () => {
    const html = render()
    expect(html).toContain('statusbar-settings')
    expect(html).toContain('statusbar-files')
    expect(html).toContain('statusbar-terminal')
    const open = captured.nodes.find(node => node.props.className === 'tool-button statusbar-settings')?.props.onClick
    if (typeof open !== 'function') throw new Error('Missing settings action')
    open()
    expect(useCore.getState().settingsOpen).toBe(true)
  })
})
