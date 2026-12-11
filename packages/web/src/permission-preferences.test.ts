import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllGlobals())

it('upgrades saved Auto overrides and reused drafts once, preserving later explicit bypass choices', async () => {
  const configuration = { agent: 'antigravity', permissionMode: 'bypass', projectPaths: [], model: null, effort: null }
  let saved = JSON.stringify({
    agentDefaultPermissions: { antigravity: 'bypass', codex: 'bypass' },
    workspaceTabs: { default: { page: 'conversations', active: 'draft:first', tabs: [
      { kind: 'draft', id: 'first', paths: [], target: null, from: { key: 'first', title: 'Previous Line', configuration } }
    ] } }
  })
  vi.stubGlobal('localStorage', { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value } })
  vi.resetModules()
  const { usePreferences } = await import('./preferences')
  const initial = usePreferences.getState()
  expect(initial.agentDefaultPermissions).toEqual({ antigravity: 'auto', codex: 'bypass' })
  expect(initial.workspaceTabs.default?.tabs[0]).toMatchObject({ from: { configuration: { permissionMode: 'auto' } } })

  usePreferences.setState({ agentDefaultPermissions: { antigravity: 'bypass' } })
  vi.resetModules()
  const reloaded = (await import('./preferences')).usePreferences.getState()
  expect(reloaded.agentDefaultPermissions.antigravity).toBe('bypass')
  expect(reloaded.workspaceTabs).toEqual(initial.workspaceTabs)
})
