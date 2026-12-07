import { expect, it } from 'vitest'
import { legacyId, retiredError, retiredWireFixture, scope } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

it('toolkits.list', async () => {
  expect(await core.call('toolkits.list', { ...scope, tabId: 'legacy' })).toEqual(retiredError('workspace-toolkits-retired'))
})

it('toolkits.save', async () => {
  expect(await core.call('toolkits.save', { ...scope, id: 'kit', name: 'Legacy toolkit' })).toEqual(retiredError('workspace-toolkits-retired'))
})

it('does not mutate live session tool configuration', async () => {
  expect(await core.call('toolkits.configureSession', { id: legacyId, selection: { mcpServers: ['editor'], skills: [] } }, 'conversations')).toEqual(retiredError('workspace-toolkits-retired'))
})

it('toolkits.activate', async () => {
  expect(await core.call('toolkits.activate', { ...scope, tabId: 'legacy' })).toEqual(retiredError('workspace-toolkits-retired'))
})

it('toolkits.mount', async () => {
  expect(await core.call('toolkits.mount', { ...scope, tabId: 'legacy', id: 'kit', enabled: true })).toEqual(retiredError('workspace-toolkits-retired'))
})

it('toolkits.remove', async () => {
  expect(await core.call('toolkits.remove', { ...scope, id: 'kit' })).toEqual(retiredError('workspace-toolkits-retired'))
})

it('externalApps.save', async () => {
  expect(await core.call('externalApps.save', { ...scope, id: 'app', name: 'Legacy app', kind: 'other', launchUrl: 'https://example.test/app' })).toEqual(retiredError('workspace-toolkits-retired'))
})

it('externalApps.remove', async () => {
  expect(await core.call('externalApps.remove', { ...scope, id: 'app' })).toEqual(retiredError('workspace-toolkits-retired'))
})

it('externalApps.probe', async () => {
  expect(await core.call('externalApps.probe', { ...scope, id: 'app' })).toEqual(retiredError('workspace-toolkits-retired'))
})

it('externalApps.resources', async () => {
  expect(await core.call('externalApps.resources', { ...scope, nodeId: 'local' })).toEqual(retiredError('workspace-toolkits-retired'))
})

it('externalApps.nodeHealth', async () => {
  expect(await core.call('externalApps.nodeHealth', { url: 'https://example.test/health' })).toEqual(retiredError('workspace-toolkits-retired'))
})

it('externalApps.scanDirectory', async () => {
  expect(await core.call('externalApps.scanDirectory', { ...scope, directory: { resourceId: legacyId, relativePath: 'media' } })).toEqual(retiredError('workspace-toolkits-retired'))
})
