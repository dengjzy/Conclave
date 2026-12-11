import { beforeEach, vi } from 'vitest'

const captured = vi.hoisted(() => {
  const nodes: { type: unknown; props: Record<string, unknown> }[] = []
  const effects: { run: () => void | (() => void); deps?: readonly unknown[] }[] = []
  return { nodes, effects, values: new Map<string, unknown>() }
})

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return {
    ...react,
    useEffect: (run: () => void | (() => void), deps?: readonly unknown[]) => { captured.effects.push({ run, deps }) },
    useId: () => 'wb-test',
    // Server IDs keep each hook with its component when a sibling menu opens or closes.
    useRef: (initial: unknown) => {
      const index = react.useId()
      if (!captured.values.has(index)) captured.values.set(index, { current: initial })
      return captured.values.get(index)
    },
    useState: (initial: unknown) => {
      const index = react.useId()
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
  captured.effects.length = 0
}

export function mountEffect(matches: (deps: readonly unknown[]) => boolean) {
  const effect = captured.effects.find(each => each.deps && matches(each.deps))
  if (!effect) throw new Error('Missing effect')
  return effect.run()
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
