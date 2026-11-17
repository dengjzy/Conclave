import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { createRpcClient, type RpcConnection } from '@conclave/protocol'
import { useCore } from '../core-store'
import { canPickFolder, hasNativeFolderPicker } from '../desktop-bridge'
import { FolderBrowserModal } from './FolderBrowserModal'
import { ProjectPicker } from './ProjectPicker'

const captured = vi.hoisted(() => {
  const nodes: { type: unknown; props: Record<string, unknown> }[] = []
  const effects: (() => unknown)[] = []
  const refs: { current: unknown }[] = []
  return { nodes, values: new Map<number, unknown>(), cursor: 0, effects, refs }
})

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return {
    ...react,
    useEffect: (effect: () => unknown) => { captured.effects.push(effect) },
    useRef: (initial: unknown) => {
      const ref = { current: initial }
      captured.refs.push(ref)
      return ref
    },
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

function connectEmptyRecent() {
  const sent: Array<{ id: number; method: string; params: unknown }> = []
  const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
  const rpc: RpcConnection = { ...client, features: [], close: () => {}, closed: new Promise(() => {}) }
  useCore.setState({ connection: 'connected', rpc })
  return { rpc, sent }
}

function resetHooks() {
  captured.nodes = []
  captured.effects = []
  captured.refs = []
  captured.values.clear()
  captured.cursor = 0
}

beforeEach(() => {
  vi.stubGlobal('document', { activeElement: null, body: {} })
  useCore.setState(useCore.getInitialState(), true)
  resetHooks()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('desktop-bridge folder picker detection', () => {
  it('distinguishes native host picker from explicit browser fallback', () => {
    vi.stubGlobal('window', {})
    expect(hasNativeFolderPicker()).toBe(false)
    expect(canPickFolder()).toBe(true)

    vi.stubGlobal('window', { conclave: { pickFolder: async () => '/tmp/demo' } })
    expect(hasNativeFolderPicker()).toBe(true)
  })
})

describe('ProjectPicker', () => {
  it('opens ProjectMenu instead of invoking system.pickFolder when recent is empty in plain browser', async () => {
    vi.stubGlobal('window', {})
    const { rpc, sent } = connectEmptyRecent()
    renderToStaticMarkup(createElement(ProjectPicker, { projects: [], onChange: () => {} }))

    const addButton = captured.nodes.find((entry) => entry.type === 'button' && entry.props.className === 'chip chip-add-button')
    expect(addButton).toBeDefined()
    const onClick = addButton?.props.onClick
    if (typeof onClick !== 'function') throw new Error('expected add button onClick')

    onClick()
    expect(sent).toHaveLength(1)
    expect(sent[0]?.method).toBe('projects.recent')
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: sent[0]?.id, result: [] }))
    await expect.poll(() => captured.values.get(0)).toEqual([])

    expect(sent.some((req) => req.method === 'system.pickFolder')).toBe(false)

    captured.nodes = []
    captured.cursor = 0
    const html = renderToStaticMarkup(createElement(ProjectPicker, { projects: [], onChange: () => {} }))
    expect(html).toContain('浏览文件夹目录树')
    expect(html).toContain('项目路径')

    const form = captured.nodes.find((entry) => entry.type === 'form' && entry.props.className === 'menu-form')
    expect(form).toBeDefined()
    const pathInput = captured.nodes.find((entry) => entry.type === 'input' && entry.props.className === 'input mono')
    if (typeof pathInput?.props.onChange !== 'function') throw new Error('expected pathInput onChange')
    pathInput.props.onChange({ target: { value: '/tmp/sample-repo' } })

    captured.nodes = []
    captured.cursor = 0
    renderToStaticMarkup(createElement(ProjectPicker, { projects: [], onChange: () => {} }))
    const updatedForm = captured.nodes.find((entry) => entry.type === 'form' && entry.props.className === 'menu-form')
    if (typeof updatedForm?.props.onSubmit !== 'function') throw new Error('expected updatedForm onSubmit')
    const preventDefault = vi.fn()
    const stopPropagation = vi.fn()
    updatedForm.props.onSubmit({ preventDefault, stopPropagation })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(stopPropagation).toHaveBeenCalledTimes(1)
  })

  it('passes trigger element to ContextMenu when right-clicking a secondary project chip', () => {
    renderToStaticMarkup(
      createElement(ProjectPicker, {
        projects: [
          { path: '/repo/a', worktreePath: null },
          { path: '/repo/b', worktreePath: null }
        ],
        onChange: () => {}
      })
    )
    const secondaryChip = captured.nodes.find(
      (entry) => entry.type === 'span' && entry.props.className === 'chip project-chip' && typeof entry.props.onContextMenu === 'function'
    )
    expect(secondaryChip).toBeDefined()
    const onContextMenu = secondaryChip?.props.onContextMenu
    if (typeof onContextMenu !== 'function') throw new Error('expected secondary chip onContextMenu')

    const triggerEl = { tagName: 'SPAN', closest: () => null }
    onContextMenu({ preventDefault: () => {}, clientX: 20, clientY: 30, currentTarget: triggerEl })

    captured.nodes = []
    captured.cursor = 0
    renderToStaticMarkup(
      createElement(ProjectPicker, {
        projects: [
          { path: '/repo/a', worktreePath: null },
          { path: '/repo/b', worktreePath: null }
        ],
        onChange: () => {}
      })
    )
    const menu = captured.nodes.find((entry) => entry.props.label === 'repo/b 的操作' || (typeof entry.props.label === 'string' && entry.props.trigger === triggerEl))
    expect(menu).toBeDefined()
    expect(menu?.props.trigger).toBe(triggerEl)
  })
})

describe('FolderBrowserModal', () => {
  it('renders a native top-layer dialog and calls showModal on mount', () => {
    connectEmptyRecent()
    const html = renderToStaticMarkup(createElement(FolderBrowserModal, { initialPath: '/tmp', onSelect: () => {}, onClose: () => {} }))
    expect(html).toMatch(/^<dialog class="modal folder-browser-modal"/)
    expect(html).not.toContain('modal-backdrop')
    expect(html).not.toContain('modal-dialog')

    const showModal = vi.fn()
    const close = vi.fn()
    const dialogRef = captured.refs[0]
    if (!dialogRef) throw new Error('expected dialog ref')
    dialogRef.current = { open: false, showModal, close }

    const mountEffect = captured.effects[0]
    if (typeof mountEffect !== 'function') throw new Error('expected mount effect')
    mountEffect()
    expect(showModal).toHaveBeenCalledTimes(1)
  })
})
