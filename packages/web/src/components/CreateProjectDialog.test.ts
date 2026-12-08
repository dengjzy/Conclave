import { Node } from '@conclave/protocol'
import { expect, it, vi } from 'vitest'
import { beginRender, control, controls, dispatch } from '../../test/workbench-events'
import { render, seedSpace, space, wire } from '../../test/workbench-fixture'
import { useCore } from '../core-store'
import { CreateProjectDialog } from './CreateProjectDialog'
import { FolderBrowserModal } from './FolderBrowserModal'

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

it('uses the folder browser selection to open a local project draft', () => {
  const { dialog, onClose } = setupDialog()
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

it('picks the first online host and opens a remote draft with its working directory', () => {
  const { dialog, onClose } = setupDialog()
  const remote = Node.parse({
    id: 'peer', label: 'Peer host', transport: { kind: 'core', url: 'https://peer.example.org' },
    supportsAgentHost: true, status: 'online', allowedSpaces: [space.id]
  })
  useCore.setState({ nodes: [
    { ...remote, id: 'offline', label: 'Offline host', status: 'offline' },
    { ...remote, id: 'tools', label: 'Tools-only host', supportsAgentHost: false },
    remote
  ] })
  wire(['core-node-federation', 'remote-node-workspace'])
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
})
