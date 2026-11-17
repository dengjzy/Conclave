import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { createRpcClient, type RpcConnection } from '@conclave/protocol'
import { useCore } from '../core-store'
import { WorkbenchDialog } from './WorkbenchDialog'

const captured = vi.hoisted(() => {
  const nodes: { type: unknown; props: Record<string, unknown> }[] = []
  return { nodes, values: new Map<number, unknown>(), cursor: 0 }
})

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return {
    ...react,
    useEffect: () => {},
    useId: () => 'wb-test',
    useRef: (initial: unknown) => ({ current: initial }),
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
  return renderToStaticMarkup(createElement(WorkbenchDialog))
}

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  captured.values.clear()
  captured.cursor = 0
})

describe('WorkbenchDialog', () => {
  it('renders without outer form elements so nested ProjectPicker PathForm cannot trigger GET navigation', () => {
    const html = render()
    expect(html).toContain('workbench-dialog-body')
    expect(html).not.toContain('<form')
    expect(captured.nodes.some((entry) => entry.type === 'form')).toBe(false)
  })

  it('submits workbenches.save via button click without needing form submission', async () => {
    const sent: Array<{ id: number; method: string; params: unknown }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: ['workbenches'], close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ connection: 'connected', rpc, workbenchDialogOpen: true })

    render()
    const nameInput = captured.nodes.find((entry) => entry.type === 'input' && entry.props.id === 'wb-test-name')
    expect(nameInput).toBeDefined()
    if (typeof nameInput?.props.onChange !== 'function') throw new Error('expected name onChange')
    nameInput.props.onChange({ target: { value: 'QA Space' } })

    render()
    const submitBtn = captured.nodes.find((entry) => entry.type === 'button' && entry.props.className === 'button primary')
    expect(submitBtn).toBeDefined()
    expect(submitBtn?.props.type).toBe('button')
    if (typeof submitBtn?.props.onClick !== 'function') throw new Error('expected submit button onClick')

    submitBtn.props.onClick()
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]?.method).toBe('workbenches.save')
    expect(sent[0]?.params).toMatchObject({ name: 'QA Space' })
  })
})
