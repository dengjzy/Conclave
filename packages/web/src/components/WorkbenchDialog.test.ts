import { controls, beginRender } from '../../test/workbench-events'
import type { StateCreator } from 'zustand'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createRpcClient, type RpcConnection } from '@conclave/protocol'
import { useCore } from '../core-store'
import { WorkbenchDialog } from './WorkbenchDialog'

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
  beginRender()
  return renderToStaticMarkup(createElement(WorkbenchDialog))
}

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
})

describe('WorkbenchDialog', () => {
  it('opens a validated form with all three presets', () => {
    const html = render()
    expect(html).toContain('space-save')
    expect(html).toContain('ALOS FW 工作台')
    expect(html).toContain('自媒体创作工作台')
    expect(html).toContain('通用工作台')
  })

  it('submits workbenchesV2.save via form submission', async () => {
    const sent: Array<{ id: number; method: string; params: unknown }> = []
    const client = createRpcClient((frame) => sent.push(JSON.parse(frame)))
    const rpc: RpcConnection = { ...client, features: ['workflow-runs-v2'], close: () => {}, closed: new Promise(() => {}) }
    useCore.setState({ connection: 'connected', rpc, workbenchDialogOpen: true })

    render()
    const nameInput = controls().find((entry) => entry.type === 'input' && entry.props['data-testid'] === 'space-name')
    expect(nameInput).toBeDefined()
    if (typeof nameInput?.props.onChange !== 'function') throw new Error('expected name onChange')
    nameInput.props.onChange({ target: { value: 'QA Space' } })

    render()
    const submitBtn = controls().find((entry) => entry.type === 'button' && entry.props.className === 'button primary')
    expect(submitBtn).toBeDefined()
    expect(submitBtn?.props.disabled).toBe(false)
    const form = controls().find(entry => entry.type === 'form')
    if (typeof form?.props.onSubmit !== 'function') throw new Error('expected form submit')
    form.props.onSubmit({ preventDefault() {} })
    await expect.poll(() => sent.length).toBe(1)
    expect(sent[0]?.method).toBe('workbenchesV2.save')
    expect(sent[0]?.params).toMatchObject({ name: 'QA Space' })
  })
})
