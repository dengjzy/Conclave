import { expect, it, vi } from 'vitest'
import { control, controls, dispatch } from '../../test/workbench-events'
import { captureWorkbenchEffects } from '../../test/workbench-effects'
import { node, render, seedSpace, space, wire } from '../../test/workbench-fixture'
import { useCore } from '../core-store'

const withEffects = await captureWorkbenchEffects()
const { ProjectConfigDialog } = await import('./ProjectConfigDialog')
const { ChatCommandSettings } = await import('./ChatCommandSettings')

it('keeps the project config dialog open on a failed empty save and closes on a successful deletion', async () => {
  const client = wire(['project-config-edit'])
  const onClose = vi.fn()
  const onSaved = vi.fn()
  const view = () => withEffects(() => render(ProjectConfigDialog, { projectPath: '/repo', onClose, onSaved }))
  view()
  client.respond('projects.config', null)
  await vi.waitFor(() => { view(); expect(control('button', 'type', 'submit').disabled).toBe(false) })
  const save = () => dispatch(control('form'), 'onSubmit', { preventDefault() {} })
  save()
  const frame = client.sent.find(entry => entry.method === 'projects.writeConfig')
  expect(frame?.params).toEqual({ path: '/repo', config: {} })
  client.rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: frame?.id, error: { code: -32603, message: 'Read-only checkout' } }))
  await vi.waitFor(() => expect(view()).toContain('Could not save project configuration: Read-only checkout'))
  expect(onSaved).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  save()
  client.respond('projects.writeConfig', null)
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(null)
})

it('merges recent folders with registered local projects and rejects a reserved /schedule name', async () => {
  seedSpace()
  useCore.setState({ spaces: [{ ...space, projects: [
    { nodeId: 'local', path: '/registered' }, { nodeId: 'local', path: '/duplicate' }, { nodeId: node.id, path: '/remote' }
  ] }] })
  const client = wire(['chat-commands'])
  const view = () => withEffects(() => render(ChatCommandSettings, {}))
  view()
  client.respond('projects.recent', ['/recent', '/duplicate'])
  await Promise.resolve()
  const create = controls().find(({ props }) => props.children === 'New command')
  if (!create) throw new Error('Missing New command button')
  dispatch(create.props, 'onClick')
  await vi.waitFor(() => expect(view()).toContain('/recent'))
  expect(controls().filter(({ type }) => type === 'option').map(({ props }) => props.value)).toEqual(['', '/registered', '/duplicate', '/recent'])
  dispatch(control('input', 'placeholder', 'fix-test'), 'onChange', { target: { value: ' /ScHeDuLe ' } })
  dispatch(control('textarea'), 'onChange', { target: { value: 'My prompt' } })
  expect(view()).toContain('/schedule is a built-in command')
  expect(control('button', 'type', 'submit').disabled).toBe(true)
  dispatch(control('form'), 'onSubmit', { preventDefault() {} })
  expect(client.sent.some(({ method }) => method === 'chatCommands.save')).toBe(false)
  dispatch(control('input', 'placeholder', 'fix-test'), 'onChange', { target: { value: '/schedule-notes' } })
  expect(view()).not.toContain('/schedule is a built-in command')
  expect(control('button', 'type', 'submit').disabled).toBe(false)
})
