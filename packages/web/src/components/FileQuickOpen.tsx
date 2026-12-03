import { t } from '../i18n'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { spaceIdOf, type ProjectFileMatch } from '@conclave/protocol'
import {
  activateWorkTab, openConversationDraft, openTerminalTab, openWorkspaceDrawer, selectConversation, selectMatter, setFileQuickOpen,
  setNewMatterOpen, setSection, setSettingsOpen, showFilesPanel, showNodeDetails, useActiveSpace, useCore, useFilesScope
} from '../core-store'
import { showResolvedFile } from '../file-actions'
import { fileScopeKey, revealedFolder, updateFileTabs } from '../file-tabs'
import { isDarkTheme, onThemeChange } from '../appearance'
import { FileTypeIcon } from './FileTypeIcon'
import { PlusIcon, SearchIcon } from './icons'
import { GLOBAL_PAGES, globalPageLabel } from './TopBar'
import { usePreferences } from '../preferences'
import { spaceNodes } from '../matter-board'
import { localNodeLabel } from '../workspace-nodes'
import { workTabKey } from '../workspace-tabs'
import './files-panel.css'

const SEARCH_DELAY_MS = 120

// Where a match sits under its project; empty at the top level, where the name says it all.
function folderOf(relative: string): string {
  return relative.replace(/[\\/]?[^\\/]*$/, '')
}

// ⌘P: a file of the files panel's folders by a few letters of its name, opened there.
export function FileQuickOpen() {
  const contextScope = useFilesScope()
  const { space } = useActiveSpace()
  const command = useCore(s => s.workspaceCommand)
  const conversations = useCore(s => s.conversations)
  const matters = useCore(s => s.matters)
  const nodes = useCore(s => s.nodes)
  const tabs = usePreferences(s => s.workspaceTabs[space.id]?.tabs)
  const scope = contextScope ?? (command ? { conversationId: null, roots: space.projectPaths } : null)
  const rpc = useCore((s) => s.rpc)
  const dark = useSyncExternalStore(onThemeChange, isDarkTheme, () => false)
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<ProjectFileMatch[] | null>(null)
  const [selected, setSelected] = useState(0)
  const roots = scope?.roots ?? []

  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    if (!rpc || roots.length === 0 || (command && !query.trim())) { setMatches([]); return }
    let current = true
    const timer = setTimeout(() => {
      void rpc.call('projects.searchFiles', { roots: [...roots], query: query.trim() }).catch(() => []).then((found) => {
        if (current) setMatches(found)
      })
    }, SEARCH_DELAY_MS)
    return () => { current = false; clearTimeout(timer) }
  }, [rpc, query, command, roots.join('\0')])

  const close = () => setFileQuickOpen(false)
  const choose = (match: ProjectFileMatch | undefined) => {
    if (!match || !scope) return
    close()
    if (match.kind === 'file') {
      showResolvedFile(scope, { path: match.path, root: match.root, relative: match.relative, kind: 'file' }, null)
    } else {
      updateFileTabs(fileScopeKey(scope), (state) => revealedFolder({ ...state, tree: true }, roots, match.path))
      showFilesPanel(scope)
    }
  }
  const q = query.trim()
  const includes = (label: string) => label.toLocaleLowerCase().includes(q.toLocaleLowerCase())
  const actions: { key: string; label: string; run: () => void; testId?: string }[] = []
  if (command) {
    for (const page of GLOBAL_PAGES) actions.push({ key: page, label: globalPageLabel(page), run: () => setSection(page) })
    actions.push(
      { key: 'conversations', label: t('TopBar.conversations'), run: () => setSection('conversations'), testId: 'nav-conversations' },
      { key: 'workbench-settings', label: t('TopBar.configure'), run: () => openWorkspaceDrawer('workflow') },
      { key: 'preferences', label: t('SettingsPage.globalPreferences'), run: () => setSettingsOpen(true) }
    )
    for (const node of spaceNodes(nodes, space.id)) {
      const label = node.id === 'local' ? localNodeLabel() : node.label
      actions.push({ key: 'node:' + node.id, label, run: () => showNodeDetails(node.id) })
      if (node.status !== 'online' || (node.transport.kind !== 'local' && node.transport.kind !== 'core')) continue
      actions.push({ key: 'terminal:' + node.id, label: t('Shell.terminalOnNode', { node: label }), run: () => void openTerminalTab(node.id) })
      if (node.supportsAgentHost) actions.push({ key: 'chat:' + node.id, label: t('Shell.openOnNode', { node: label }), run: () => openConversationDraft(node.transport.kind === 'local' ? undefined : [], null, node.id) })
    }
    for (const tab of tabs ?? []) {
      if (tab.kind !== 'draft' && tab.kind !== 'terminal') continue
      const label = tab.kind === 'draft' ? tab.from?.title ?? t('Shell.readyDraft') : useCore.getState().terminals.find(row => row.id === tab.id)?.title
      if (label) actions.push({ key: workTabKey(tab), label, run: () => activateWorkTab(tab) })
    }
    if (q) {
      for (const matter of matters.filter(row => row.spaceId === space.id && includes(row.title)).slice(0, 6)) {
        actions.push({ key: matter.id, label: matter.title, run: () => selectMatter(matter.id) })
      }
      for (const chat of Object.values(conversations).filter(row => spaceIdOf(row) === space.id && !row.workflowManaged && row.deletion?.state !== 'running' && includes(row.title)).slice(0, 6)) {
        actions.push({ key: chat.id, label: chat.title, run: () => selectConversation(chat.id) })
      }
    }
  }
  const destinations = actions.filter(action => includes(action.label))
  const capture = command && q ? { key: 'capture', label: t('Shell.captureTitle', { title: q.slice(0, 200) }), run: () => setNewMatterOpen(true, q.slice(0, 200)) } : null
  const count = destinations.length + (matches?.length ?? 0) + (capture ? 1 : 0)
  const index = Math.min(selected, count - 1)
  const pick = (action: { run: () => void }) => { close(); action.run() }
  const actionRow = (action: (typeof actions)[number], i: number, icon?: React.ReactNode) => <li key={action.key} id={`file-quick-open-${i}`} role="option" aria-selected={index === i} data-testid={action.testId}
    className="file-quick-open-row" onMouseMove={() => setSelected(i)} onClick={() => pick(action)}>{icon}<span className="file-quick-open-name">{action.label}</span></li>
  const label = t(command ? 'Shell.command' : 'FilesPanel.goToFile')

  return <dialog ref={dialog} className="modal file-quick-open" aria-label={label} onCancel={(event) => { event.preventDefault(); close() }}
    onClick={(event) => { if (event.target === event.currentTarget) close() }}>
    <label className="file-quick-open-field">
      <SearchIcon />
      <input
        autoFocus
        value={query}
        spellCheck={false}
        placeholder={command ? t('Shell.commandHint') : roots.length ? t('FilesPanel.searchFilesIn', { value1: roots.map((root) => root.split(/[\\/]/).at(-1)).join('、') }) : t('FilesPanel.openAConversationWithAProject')}
        aria-label={label}
        aria-controls="file-quick-open-list"
        aria-activedescendant={index >= 0 ? `file-quick-open-${index}` : undefined}
        onChange={(event) => { setQuery(event.target.value); setSelected(0); setMatches(null) }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (count) setSelected((index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count)
          } else if (event.key === 'Enter') {
            event.preventDefault()
            const action = destinations[index]
            if (action) pick(action)
            else if (capture && index === count - 1) pick(capture)
            else choose(matches?.[index - destinations.length])
          }
        }}
      />
    </label>
    <ul id="file-quick-open-list" className="file-quick-open-list" role="listbox" aria-label={command ? label : t('FilesPanel.matchingFiles')}>
      {destinations.map((action, i) => actionRow(action, i))}
      {matches?.map((match, i) => <li key={match.path} id={`file-quick-open-${destinations.length + i}`} role="option" aria-selected={destinations.length + i === index}
        className="file-quick-open-row" onMouseMove={() => setSelected(destinations.length + i)} onClick={() => choose(match)}>
        <FileTypeIcon path={match.path} directory={match.kind === 'directory'} dark={dark} />
        <span className="file-quick-open-name">{match.path.split(/[\\/]/).at(-1)}{match.kind === 'directory' ? '/' : ''}</span>
        {folderOf(match.relative) && <span className="file-quick-open-detail muted">{folderOf(match.relative)}</span>}
      </li>)}
      {capture && actionRow(capture, count - 1, <PlusIcon />)}
      {!command && matches?.length === 0 && roots.length > 0 && <li className="file-quick-open-empty muted" role="presentation">{t('FileTree.noMatchingFiles')}</li>}
    </ul>
  </dialog>
}
