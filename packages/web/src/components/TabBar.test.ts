import { expect, it } from 'vitest'
import { chat, id, matter, render, seedSpace, space } from '../../test/workbench-fixture'
import { useCore } from '../core-store'
import { agentLabel } from '../labels'
import { usePreferences } from '../preferences'
import type { WorkTab } from '../workspace-tabs'
import { TabBar } from './TabBar'

it('shows the host for remote tabs and local tabs with a matching remote label', () => {
  seedSpace()
  const title = `${chat.title} · ${agentLabel(chat.agent)}`
  const tabs: WorkTab[] = [{ kind: 'matter', id: matter.id }, { kind: 'conversation', id: chat.id }]
  const showTabs = (tabs: WorkTab[]) => usePreferences.setState({
    workspaceTabs: { [space.id]: { page: 'overview', active: null, tabs } }
  })
  showTabs(tabs)
  const local = render(TabBar, {})
  expect(local).toContain('aria-label="Prepare release" title="Prepare release"')
  expect(local).toContain(`aria-label="${title}" title="${title} (runs on Local)"`)
  expect(local).not.toContain('class="work-tab-host"')

  useCore.setState({ conversations: { [chat.id]: chat, [id(11)]: { ...chat, id: id(11), nodeId: 'ubuntu-build' } } })
  showTabs([...tabs, { kind: 'conversation', id: id(11) }])
  const matching = render(TabBar, {})
  expect(matching).toContain('class="work-tab-host">Local</span>')
  expect(matching).toContain('class="work-tab-host">ubuntu-build</span>')
  expect(matching).toContain(`title="${title} (runs on ubuntu-build)"`)
  expect(matching).toContain(`aria-label="Close tab ${title} · ubuntu-build"`)
})
