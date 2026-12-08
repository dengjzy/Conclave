import { Node } from '@conclave/protocol'
import { expect, it, vi } from 'vitest'
import { beginRender, control, controls, dispatch } from '../../test/workbench-events'
import { render, seedSpace, space, wire } from '../../test/workbench-fixture'
import { addSpaceProjects, removeSpaceProject, useCore } from '../core-store'
import { CreateProjectDialog } from './CreateProjectDialog'
import { FolderBrowserModal } from './FolderBrowserModal'

const remote = Node.parse({
  id: 'peer', label: 'Peer host', transport: { kind: 'core', url: 'https://peer.example.org' },
  supportsAgentHost: true, status: 'online', allowedSpaces: [space.id]
})

function setupDialog() {
  seedSpace()
  const onClose = vi.fn()
  const dialog = () => {
    beginRender()
    return render(CreateProjectDialog, { onClose })
  }
  return { dialog, onClose }
}

function projectButton(testId: string) {
  return control('button', 'data-testid', `create-project-${testId}`)
}

function folderBrowser() {
  const browser = controls().find(({ type }) => type === FolderBrowserModal)
  if (!browser) throw new Error('Missing folder browser')
  return browser.props
}

it('opens a blank draft when skipping folder selection', () => {
  const { dialog, onClose } = setupDialog()
  useCore.setState({ spaces: [{ ...space, projectPaths: ['/default-project'] }] })

  const html = dialog()
  expect(html).toContain('This Computer')
  expect(html).toContain('Remote')
  expect(html).toContain('Add Folder')
  expect(html).toContain('Skip')
  expect(html).not.toContain('create-project-confirm')
  expect(projectButton('local')).toMatchObject({ role: 'tab', 'aria-selected': true })
  expect(projectButton('remote')).toMatchObject({ role: 'tab', 'aria-selected': false })

  dispatch(projectButton('skip'), 'onClick')
  expect(onClose).toHaveBeenCalledOnce()
  expect(useCore.getState()).toMatchObject({ conversationDraft: true, conversationDraftProjects: { paths: [] }, conversationDraftTarget: null })
})

it('registers the selected local folder and opens its draft', async () => {
  const { dialog, onClose } = setupDialog()
  const client = wire()
  dialog()
  dispatch(projectButton('add-folder'), 'onClick')
  expect(dialog()).toContain('Select a directory')
  dispatch(folderBrowser(), 'onSelect', '/workspace/demo')

  const html = dialog()
  expect(html).not.toContain('folder-browser-modal')
  expect(html).toContain('<strong>demo</strong>')
  expect(html).toContain('>/workspace/demo</span>')
  expect(projectButton('confirm').disabled).toBeFalsy()
  dispatch(projectButton('confirm'), 'onClick')
  expect(onClose).toHaveBeenCalledOnce()
  expect(useCore.getState()).toMatchObject({
    conversationDraft: true,
    conversationDraftProjects: { paths: ['/workspace/demo'] },
    conversationDraftTarget: { nodeId: 'local' }
  })

  const projects = [{ nodeId: 'local', path: '/workspace/demo' }]
  const projectPaths = ['/workspace/demo']
  expect(client.sent.find(frame => frame.method === 'workbenchesV2.save')?.params).toMatchObject({ id: space.id, projects, projectPaths })
  client.respond('workbenchesV2.save', { ...space, projects, projectPaths })
  await vi.waitFor(() => expect(useCore.getState().spaces[0]).toMatchObject({ projects, projectPaths }))
})

it('opens the Nodes editor flow when the active workbench has no remote hosts', () => {
  const { dialog, onClose } = setupDialog()
  wire(['core-node-federation'])
  useCore.setState({ settingsOpen: true, nodes: [Node.parse({
    id: 'private', label: 'Private host', transport: { kind: 'core', url: 'https://private.example.org' },
    supportsAgentHost: true, status: 'online', allowedSpaces: ['another-space']
  })] })
  dialog()
  dispatch(projectButton('remote'), 'onClick')

  const html = dialog()
  expect(html).toContain('No remote nodes connected to this workbench yet.')
  expect(html).toContain('Connect Remote Node...')
  expect(html).not.toContain('Private host')
  dispatch(projectButton('connect-node'), 'onClick')
  expect(onClose).toHaveBeenCalledOnce()
  expect(useCore.getState()).toMatchObject({ section: 'nodes', settingsOpen: false, connectNodePrompt: true })
})

it('registers the remote working directory and opens a draft on the first online host', async () => {
  const { dialog, onClose } = setupDialog()
  const projectPaths = ['/workspace/existing']
  useCore.setState({
    spaces: [{ ...space, projectPaths }],
    nodes: [
      { ...remote, id: 'offline', label: 'Offline host', status: 'offline' },
      { ...remote, id: 'tools', label: 'Tools-only host', supportsAgentHost: false },
      remote
    ]
  })
  const client = wire(['core-node-federation', 'remote-node-workspace'])
  dialog()
  dispatch(projectButton('remote'), 'onClick')

  const html = dialog()
  expect(html).toContain('Peer host')
  expect(html).toContain('Offline host')
  expect(html).not.toContain('Tools-only host')
  expect(controls().filter(({ props }) => props.role === 'radio').map(({ props }) => [props['aria-checked'], props.disabled]))
    .toEqual([[true, false], [false, true]])
  dispatch(control('input', 'aria-label', 'Remote working directory (optional)'), 'onChange', { target: { value: '  /srv/project  ' } })
  expect(dialog()).toContain('Browse remote directories')
  dispatch(control('button', 'className', 'button'), 'onClick')
  dialog()
  expect(folderBrowser()).toMatchObject({ initialPath: '/srv/project', nodeId: remote.id, spaceId: space.id, nodeLabel: remote.label })
  dispatch(folderBrowser(), 'onClose')

  dialog()
  dispatch(projectButton('confirm'), 'onClick')
  expect(onClose).toHaveBeenCalledOnce()
  expect(useCore.getState()).toMatchObject({
    conversationDraft: true,
    conversationDraftProjects: { paths: ['/srv/project'] },
    conversationDraftTarget: { nodeId: remote.id }
  })

  const projects = [{ nodeId: 'local', path: '/workspace/existing' }, { nodeId: remote.id, path: '/srv/project' }]
  expect(client.sent.find(frame => frame.method === 'workbenchesV2.save')?.params).toMatchObject({ id: space.id, projects, projectPaths })
  client.respond('workbenchesV2.save', { ...space, projects, projectPaths })
  await vi.waitFor(() => expect(useCore.getState().spaces[0]).toMatchObject({ projects, projectPaths }))
})

it('opens a blank remote draft when the directory is empty', () => {
  const { dialog, onClose } = setupDialog()
  useCore.setState({ nodes: [remote] })
  const client = wire(['core-node-federation'])
  dialog()
  dispatch(projectButton('remote'), 'onClick')
  dialog()
  dispatch(control('input', 'aria-label', 'Remote working directory (optional)'), 'onChange', { target: { value: '  ' } })

  dialog()
  dispatch(projectButton('confirm'), 'onClick')
  expect(onClose).toHaveBeenCalledOnce()
  expect(useCore.getState()).toMatchObject({
    conversationDraft: true,
    conversationDraftProjects: { paths: [] },
    conversationDraftTarget: { nodeId: remote.id }
  })
  expect(client.sent.some(frame => frame.method === 'workbenchesV2.save')).toBe(false)
})

it('applies a queued removal after deduplicating project registration by node and path', async () => {
  seedSpace()
  const sharedLocal = { nodeId: 'local', path: '/workspace/shared' }
  const otherLocal = { nodeId: 'local', path: '/workspace/other' }
  const sharedRemote = { nodeId: remote.id, path: sharedLocal.path }
  const projectPaths = [sharedLocal.path, otherLocal.path]
  useCore.setState({ spaces: [{ ...space, projectPaths }] })
  const client = wire()
  const saves = () => client.sent.filter(frame => frame.method === 'workbenchesV2.save')

  const adding = addSpaceProjects(space.id, [sharedRemote, sharedRemote])
  const removing = removeSpaceProject(space.id, sharedLocal)

  const projects = [sharedLocal, otherLocal, sharedRemote]
  expect(saves()).toHaveLength(1)
  expect(saves()[0]?.params).toMatchObject({ id: space.id, projects, projectPaths })
  client.respond('workbenchesV2.save', { ...space, projects, projectPaths })
  await expect(adding).resolves.toBe(true)

  const remaining = { projects: [otherLocal, sharedRemote], projectPaths: [otherLocal.path] }
  expect(saves()).toHaveLength(2)
  expect(saves()[1]?.params).toMatchObject({ id: space.id, ...remaining })
  client.respond('workbenchesV2.save', { ...space, ...remaining })
  await expect(removing).resolves.toBe(true)
  expect(useCore.getState().spaces[0]).toMatchObject(remaining)
})
