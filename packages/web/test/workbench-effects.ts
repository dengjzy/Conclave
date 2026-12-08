import { afterEach, vi } from 'vitest'
import type { useEffect } from 'react'
import { beginRender } from './workbench-events'

export async function captureWorkbenchEffects() {
  const react = await import('react')
  const effects: { deps?: readonly unknown[]; cleanup?: () => void }[] = []
  const pending: (() => void)[] = []
  let cursor = 0
  const captureEffect: typeof useEffect = (setup, deps) => {
    const index = cursor++
    const prior = effects[index]
    if (prior?.deps && deps?.length === prior.deps.length && deps.every((dep, i) => Object.is(dep, prior.deps?.[i]))) return
    pending.push(() => {
      prior?.cleanup?.()
      effects[index] = { deps, cleanup: setup() || undefined }
    })
  }
  vi.doMock('react', () => ({ ...react, useEffect: captureEffect }))
  afterEach(() => { for (const effect of effects.splice(0)) effect.cleanup?.() })
  return <T>(render: () => T): T => {
    beginRender()
    cursor = 0
    const result = render()
    for (const run of pending.splice(0)) run()
    return result
  }
}
