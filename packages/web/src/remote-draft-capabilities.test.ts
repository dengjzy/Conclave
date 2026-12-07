import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FolderBrowserModal } from './components/FolderBrowserModal'
import { createDirectoryParams, directoryListingParams, folderBreadcrumbs } from './folder-browser'
import { t } from './i18n'
import { workspaceFeatureSupported } from './workspace-capabilities'

const scope = { nodeId: 'peer', spaceId: 'peer-workspace' }

describe('remote folder browser', () => {
  it('requests the selected node home without a path and retains its scope during navigation', () => {
    expect(directoryListingParams('', scope)).toEqual(scope)
    expect(directoryListingParams(undefined, scope)).toEqual(scope)
    expect(directoryListingParams('/home/peer/project', scope)).toEqual({ ...scope, path: '/home/peer/project' })
    expect(directoryListingParams(undefined, {})).toEqual({})
  })

  it('shows the native picker only for local folders', () => {
    const callbacks = { onSelect: () => {}, onClose: () => {} }
    const remote = renderToStaticMarkup(createElement(FolderBrowserModal, { ...callbacks, ...scope, nodeLabel: 'Peer' }))
    expect(remote).toContain('Peer')
    expect(remote).toContain(t('FolderBrowser.home'))
    expect(remote).toContain(t('FolderBrowser.newFolder'))
    expect(remote).not.toContain(t('FolderBrowser.nativePicker'))
    const local = renderToStaticMarkup(createElement(FolderBrowserModal, { ...callbacks, nodeId: 'local' }))
    expect(local).toContain(t('FolderBrowser.nativePicker'))
  })

  it.each([
    ['/', '/New Folder'],
    ['/home/peer', '/home/peer/New Folder'],
    ['C:\\', 'C:\\New Folder'],
    ['C:\\Users\\Peer', 'C:\\Users\\Peer\\New Folder'],
    ['\\\\office\\share\\', '\\\\office\\share\\New Folder']
  ])('joins a child directory with the target path %s', (current, path) => {
    expect(createDirectoryParams(current, ' New Folder ', scope)).toEqual({ ...scope, path })
  })

  it('uses the drive or share root for breadcrumbs and rejects names that change the parent', () => {
    expect(folderBreadcrumbs('C:\\Users\\Peer')).toEqual([
      { name: 'C:\\', path: 'C:\\' },
      { name: 'Users', path: 'C:\\Users' },
      { name: 'Peer', path: 'C:\\Users\\Peer' }
    ])
    expect(folderBreadcrumbs('\\\\office\\share\\Project').map(crumb => crumb.path)).toEqual([
      '\\\\office\\share\\', '\\\\office\\share\\Project'
    ])
    for (const name of ['..', '.', ' ', 'two/levels', 'two\\levels']) {
      expect(createDirectoryParams('/', name, scope)).toBeNull()
    }
  })
})

describe('conversation workspace capabilities', () => {
  it.each(['chat-images', 'conversation-start-branch'] as const)('keeps %s available locally and gates the remote path', feature => {
    expect(workspaceFeatureSupported([feature], feature)).toBe(true)
    expect(workspaceFeatureSupported([feature], feature, 'local')).toBe(true)
    expect(workspaceFeatureSupported([feature], feature, 'peer')).toBe(false)
    expect(workspaceFeatureSupported(['remote-node-workspace', feature], feature, 'peer')).toBe(true)
    expect(workspaceFeatureSupported(['remote-node-workspace'], feature, 'peer')).toBe(false)
    expect(workspaceFeatureSupported(undefined, feature, 'peer')).toBe(false)
  })
})
