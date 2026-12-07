import { setSettingsOpen, useCore } from './core-store'

export const assemblyCategories = [
  { id: 'in', sections: ['plugins', 'schedules'] },
  { id: 'context', sections: ['projects', 'appearance', 'notifications'] },
  { id: 'out', sections: [] },
  { id: 'tools', sections: ['mcp', 'skills', 'chat-commands'] },
  { id: 'runtime', sections: ['agents', 'accounts', 'model-providers', 'usage', 'history', 'session-import', 'permissions', 'run', 'conversation', 'debug', 'support', 'about'] }
] as const
export type AssemblyCategory = typeof assemblyCategories[number]['id']

export function assemblyCategory(section: string): AssemblyCategory {
  return assemblyCategories.find(c => c.id === section || c.sections.some(s => s === section))?.id ?? 'runtime'
}

export function startSettingsLinks() {
  const section = () => /^#(?:settings|assembly)(?:[/:]([a-z-]+))?$/.exec(location.hash)
  const openLink = () => {
    const match = section()
    if (match) setSettingsOpen(true, match[1] ?? 'appearance')
    else if (useCore.getState().settingsOpen) setSettingsOpen(false)
  }
  if (section()) openLink()
  window.addEventListener('hashchange', openLink)
  useCore.subscribe((next, previous) => {
    if (next.settingsOpen === previous.settingsOpen && next.settingsSection === previous.settingsSection) return
    if (next.settingsOpen) {
      const link = '#settings/' + (next.settingsSection ?? 'appearance')
      if (location.hash !== link) history.replaceState(history.state, '', link)
    } else if (section()) history.replaceState(history.state, '', location.pathname + location.search)
  })
}
