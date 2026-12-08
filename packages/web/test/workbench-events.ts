import { beforeEach, vi } from 'vitest'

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

export function controls() { return captured.nodes }

export function beginRender({ fresh = false } = {}) {
  if (fresh) captured.values.clear()
  captured.nodes.length = 0
  captured.cursor = 0
}

export function control(type: string, prop?: string, value?: unknown) {
  const found = captured.nodes.find(entry => entry.type === type && (!prop || entry.props[prop] === value))
  if (!found) throw new Error(`Missing ${type} with ${prop}=${value}`)
  return found.props
}

export function dispatch(props: Record<string, unknown>, event: string, detail?: unknown) {
  const handler = props[event]
  if (typeof handler !== 'function') throw new Error('Missing handler for ' + event)
  handler(detail)
}

beforeEach(() => beginRender({ fresh: true }))
