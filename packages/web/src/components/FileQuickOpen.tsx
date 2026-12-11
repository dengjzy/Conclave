import { t } from '../i18n'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { canReuseConversation, spaceIdOf, type ProjectFileMatch } from '@conclave/protocol'
import {
  activateWorkTab, openConversationDraft, openTerminal, selectConversation, setFileQuickOpen,
  setSection, setSettingsOpen, showFilesPanel, showNodeDetails, showTerminal, switchSpace, useActiveSpace, useCore, useFilesScope, useUserTerminals
} from '../core-store'
import { showResolvedFile } from '../file-actions'
import { fileScopeKey, revealedFolder, updateFileTabs, type FileScope } from '../file-tabs'
import { isDarkTheme, onThemeChange } from '../appearance'
import { FileTypeIcon } from './FileTypeIcon'
import { SearchIcon } from './icons'
import { usePreferences } from '../preferences'
import { spaceNodes } from '../workspace-nodes'
import { localNodeLabel } from '../workspace-nodes'
import { composerDraft } from '../composer-drafts'
import { LINE_PAGES, linePageLabel, workTabKey } from '../workspace-tabs'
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
  const spaces = useCore(s => s.spaces)
  const terminals = useUserTerminals()
  const nodes = useCore(s => s.nodes)
  const tabs = usePreferences(s => s.workspaceTabs[space.id]?.tabs)
  const scope: FileScope | null = contextScope ?? (command ? { conversationId: null, roots: space.projectPaths } : null)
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
      void rpc.call('projects.searchFiles', { nodeId: scope?.nodeId, spaceId: scope?.spaceId, roots: [...roots], query: query.trim() }).catch(() => []).then((found) => {
        if (current) setMatches(found)
      })
    }, SEARCH_DELAY_MS)
    return () => { current = false; clearTimeout(timer) }
  }, [rpc, query, command, scope?.nodeId, scope?.spaceId, roots.join('\0')])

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
    for (const page of LINE_PAGES) actions.push({ key: page, label: linePageLabel(page), run: () => setSection(page) })
    actions.push({ key: 'preferences', label: t('LineShell.settings'), run: () => setSettingsOpen(true) })
    for (const other of spaces) {
      if (other.id === space.id) continue
      actions.push({ key: `space:${other.id}`, label: t('LineShell.switchSpace', { name: other.name }), run: () => switchSpace(other.id), testId: `quick-space-${other.id}` })
    }
    for (const node of spaceNodes(nodes, space.id)) {
      const label = node.id === 'local' ? localNodeLabel() : node.label
      actions.push({ key: 'node:' + node.id, label, run: () => showNodeDetails(node.id) })
      if (node.status !== 'online' || (node.transport.kind !== 'local' && node.transport.kind !== 'core')) continue
      actions.push({ key: 'terminal:' + node.id, label: t('Shell.terminalOnNode', { node: label }), run: () => void openTerminal(undefined, node.id) })
      if (node.supportsAgentHost) actions.push({ key: 'chat:' + node.id, label: t('Shell.openOnNode', { node: label }), run: () => openConversationDraft(node.transport.kind === 'local' ? undefined : [], null, node.id) })
    }
    for (const tab of tabs ?? []) {
      if (tab.kind !== 'draft') continue
      const title = composerDraft(tab.id).text.trim().split('\n')[0]?.slice(0, 80) || tab.from?.title
      const label = title ? t('LineShell.draftTitle', { title }) : t('Shell.readyDraft')
      actions.push({ key: workTabKey(tab), label, run: () => activateWorkTab(tab) })
    }
    for (const terminal of terminals) {
      actions.push({ key: `resume-terminal:${terminal.id}`, label: terminal.title, run: () => showTerminal(terminal.id) })
    }
    if (q) {
      for (const chat of Object.values(conversations).filter(row => spaceIdOf(row) === space.id && canReuseConversation(row) && row.deletion?.state !== 'running' && includes(row.title)).slice(0, 6)) {
        actions.push({ key: chat.id, label: chat.title, run: () => selectConversation(chat.id) })
      }
    }
  }
  const destinations = actions.filter(action => includes(action.label))
  const count = destinations.length + (matches?.length ?? 0)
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
        placeholder={command ? t('LineShell.search') : roots.length ? t('FilesPanel.searchFilesIn', { value1: roots.map((root) => root.split(/[\\/]/).at(-1)).join('、') }) : t('FilesPanel.openAConversationWithAProject')}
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
      {!command && matches?.length === 0 && roots.length > 0 && <li className="file-quick-open-empty muted" role="presentation">{t('FileTree.noMatchingFiles')}</li>}
    </ul>
  </dialog>
}
