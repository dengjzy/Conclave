import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { useCore } from '../core-store'
import { StatusBar } from './StatusBar'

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
  return renderToStaticMarkup(createElement(StatusBar))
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

describe('StatusBar help menu', () => {
  it('offers the user guide entry and opens GuideView when selected', () => {
    render()
    const helpBtn = captured.nodes.find((entry) => entry.type === 'button' && entry.props.className === 'tool-button statusbar-help')
    expect(helpBtn).toBeDefined()
    const onClick = helpBtn?.props.onClick
    if (typeof onClick !== 'function') throw new Error('expected help button onClick handler')

    onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 100, top: 400 }) } })
    const html = render()
    expect(html).toContain('使用指南')

    const guideItem = captured.nodes.find((entry) => entry.props.label === '使用指南' && typeof entry.props.onSelect === 'function')
    expect(guideItem).toBeDefined()
    if (typeof guideItem?.props.onSelect !== 'function') throw new Error('expected guide menu item onSelect')

    guideItem.props.onSelect()
    expect(useCore.getState()).toMatchObject({ overviewOpen: true, guideOpen: true })
  })
})
