import { setSettingsOpen, useCore } from './core-store'

export const SECTION_CATEGORY = {
  shortcuts: 'shortcuts', notifications: 'shortcuts', about: 'shortcuts',
  agents: 'agents', run: 'agents', permissions: 'agents', conversation: 'agents', 'chat-commands': 'agents',
  usage: 'usage', history: 'usage',
  accounts: 'accounts', 'model-providers': 'model-providers', mcp: 'mcp', skills: 'skills',
  plugins: 'plugins', appearance: 'appearance', debug: 'debug', schedules: 'schedules'
} as const

export function startSettingsLinks() {
  const section = () => /^#(?:settings|assembly)(?:[/:]([a-z-]+))?$/.exec(location.hash)
  const clearLink = () => history.replaceState(history.state, '', location.pathname + location.search)
  const openLink = () => {
    const match = section()
    if (match) {
      setSettingsOpen(true, match[1] ?? 'appearance')
      if (!useCore.getState().settingsOpen && section()) clearLink()
    }
    else if (useCore.getState().settingsOpen) setSettingsOpen(false)
  }
  window.addEventListener('hashchange', openLink)
  useCore.subscribe((next, previous) => {
    if (next.settingsOpen === previous.settingsOpen && next.settingsSection === previous.settingsSection) return
    if (next.settingsOpen) {
      const link = '#settings/' + (next.settingsSection ?? 'appearance')
      if (location.hash !== link) history.replaceState(history.state, '', link)
    } else if (section()) clearLink()
  })
  if (section()) openLink()
}
