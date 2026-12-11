import { localized, t, tr } from '../i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { spaceProjects, type Conversation } from '@conclave/protocol'
import { markAllConversationsRead, openConnectNode, openConversationDraft, removeSpaceProject, selectConversation, useActiveSpace, useConversationArchiveSupported, useCore, useProjectConfigEditSupported } from '../core-store'
import { filterConversationsForSpace } from '../workbench-filter'
import { arrangeHistory, conversationHistory, historyByStatus, historyGroupOf, historyMatches, LINE_FILTERS, lineNodeLabel, shownHistoryRows, sortHistory, type ConversationHistoryEntry, type LineFilter } from '../conversation-history'
import { aggregateLineStatus, peerChildrenOf } from '../peer-child-lines'
import { conversationState, timeAgo } from '../conversation-state'
import { agentLabel, dayAndTime } from '../labels'
import { CONVERSATION_DENSITIES, CONVERSATION_SORTS, setPreference, usePreferences, type Preferences } from '../preferences'
import { archiveConversation, beginHandoff, ConversationContextMenu, renameConversation } from './ConversationActions'
import { ConversationStatus } from './ConversationStatus'
import { ConversationPeek, useConversationPeek } from './ConversationPeek'
import { conversationActivity } from '../work-activity'
import { ContextMenu, MenuItem, menuPoint, MenuRadioItem, MenuSubmenu, MenuSwitchItem, type MenuPoint } from './ContextMenu'
import { AgentIcon, ArchiveIcon, ChatIcon, ChevronDownIcon, CloseIcon, FolderIcon, FolderPlusIcon, MoreIcon, PlusIcon, SlidersIcon, TerminalIcon } from './icons'
import { projectName, projectNames } from './ProjectPicker'
import { SidebarCollapseButton } from './SidebarCollapseButton'
import { SidebarSearchField, SidebarSearchToggle } from './SidebarSearch'
import { TitleEditor } from './TitleEditor'
import { spaceNodes, useNodeLabel } from '../workspace-nodes'
import './line-controls.css'
import { ConversationCreateMenu } from './ConversationCreateMenu'
import { CreateProjectDialog } from './CreateProjectDialog'
import { ProjectConfigDialog } from './ProjectConfigDialog'
import { LineStatusMark } from './LineStatusMark'

type GroupBy = Preferences['conversationGroup']
type SortBy = Preferences['conversationSort']
type Density = Preferences['conversationDensity']

const GROUP_ORDER: readonly GroupBy[] = ['status', 'project', 'node', 'agent', 'none']
const GROUP_LABEL: Record<GroupBy, string> = localized(() => ({ none: t('ConversationList.noGrouping'), project: t('ChatMentionMenu.project'), node: t('LineShell.nodes'), agent: t('ConversationList.agent'), status: t('ConversationList.runStatus') }))
const SORT_LABEL: Record<SortBy, string> = localized(() => ({ recent: t('ConversationList.recentActivity'), created: t('ConversationList.created'), title: t('ConversationList.title') }))
const DENSITY_LABEL: Record<Density, string> = localized(() => ({ comfortable: t('ConversationList.comfortable'), compact: t('ConversationList.compact') }))

// A group shows its first few rows, and a few more each time it is asked; the open conversation
// stays in sight wherever it falls.
export const GROUP_LIMIT = 6
export function shownRows(items: Conversation[], selected: string | null, limit = GROUP_LIMIT): Conversation[] {
  return items.filter((conversation, index) => index < limit || conversation.id === selected)
}

// Groups keep a fixed order where there is one (running first, agents as listed);
// projects go by name, with conversations that have no project last. A conversation belongs to its
// primary project, where its agent works; the others only lend it folders.
export function groupOf(conversation: Conversation, by: Exclude<GroupBy, 'none'>): { label: string; rank: number } {
  return historyGroupOf({ kind: 'single', value: conversation }, by)
}

const SEARCH_DELAY_MS = 200

// Snippets by conversation id, kept with the query they answer so a slow reply for an older
// query cannot label rows for a newer one.
type MessageHits = { query: string; snippets: Map<string, string> }

// Asks core once typing pauses. An older core without the method answers with no hits,
// which leaves title and project matches.
function useMessageHits(query: string): MessageHits {
  const rpc = useCore((s) => s.rpc)
  const [hits, setHits] = useState<MessageHits>({ query: '', snippets: new Map() })
  useEffect(() => {
    if (!query) return
    if (!rpc) {
      setHits({ query, snippets: new Map() })
      return
    }
    let current = true
    const timer = setTimeout(() => {
      void rpc.call('conversations.search', { query: query.slice(0, 200) })
        .catch(() => [])
        .then((found) => {
          if (current) setHits({ query, snippets: new Map(found.map((hit) => [hit.conversationId, hit.snippet])) })
        })
    }, SEARCH_DELAY_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [rpc, query])
  return hits
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const at = text.toLowerCase().indexOf(query.toLowerCase())
  if (at < 0) return <>{text}</>
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}</>
}

// Under a project's heading, the primary project goes without saying: only the others it reaches.
export function metaProjects(paths: readonly string[], underProject: boolean): string | null {
  if (!underProject) return projectNames(paths)
  const others = paths.slice(1)
  return others.length > 0 ? `+${others.map(projectName).join('、')}` : null
}

// The agent by its mark, which reads faster than its name and leaves room for the project; the name
// is its label and tooltip.
// Its agent and projects, then how it stands: while its agent works, what it is on; while it waits
// on the user, what it asked. `heading` is what the group it is listed under is named after, which
// the row leaves out.
function ConversationMeta({ conversation, childCount, heading = 'none' }: { conversation: Conversation; childCount: number; heading?: GroupBy }) {
  const agent = agentLabel(conversation.agent)
  const activity = conversation.deletion ? null : conversationActivity(conversation, conversation.agent)
  const state = activity?.detail ?? conversationState(conversation).label
  const nodeLabel = useNodeLabel(conversation.nodeId)
  const projects = metaProjects(conversation.projectPaths, heading === 'project')
  return (
    <>
      {heading !== 'agent' && heading !== 'status' && <span className="conversation-agent" role="img" aria-label={agent} title={agent}><AgentIcon agent={conversation.agent} /></span>}
      {projects !== null && <>{projects}{' · '}</>}
      {conversation.nodeId && conversation.nodeId !== 'local' && <span className="node-badge line-row-tag" title={nodeLabel}>{nodeLabel}</span>}
      {conversation.origin && <span className="line-row-tag muted" title={conversation.origin.source}>{conversation.origin.source === 'conclave://line' ? t('LineChildren.child') : 'Bridge'}</span>}
      {childCount > 0 && <span className="line-row-tag line-row-child-count muted" data-testid="line-row-children">{t('LineChildren.count', { count: childCount })}</span>}
      <span className="conversation-live" data-state={activity?.state}>{state}</span>
    </>
  )
}

export function conversationAge(updatedAt: number, now: number): { label: string; title: string } {
  return { label: timeAgo(updatedAt, Math.max(now, updatedAt)), title: dayAndTime(updatedAt) }
}

// Keep relative row ages current across minute boundaries and backgrounded tabs.
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const onVisible = () => { if (!document.hidden) refresh() }
    const timer = setInterval(refresh, 15_000)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return now
}

function CustomizeSidebarMenu({ at, trigger, archived, filter, nodeFilter, nodeFilterLabel, nodeOptions, statuses, unreadIds, onFilterChange, onNodeFilterChange, onClose }: {
  at: MenuPoint
  trigger: HTMLElement | null
  archived: number
  filter: LineFilter
  nodeFilter: string
  nodeFilterLabel: string
  nodeOptions: readonly { id: string; label: string }[]
  statuses: ReturnType<typeof historyByStatus>
  unreadIds: readonly string[]
  onFilterChange: (filter: LineFilter) => void
  onNodeFilterChange: (nodeFilter: string) => void
  onClose: () => void
}) {
  const groupBy = usePreferences((p) => p.conversationGroup)
  const sortBy = usePreferences((p) => p.conversationSort)
  const showArchived = usePreferences((p) => p.showArchivedConversations)
  const density = usePreferences((p) => p.conversationDensity)
  const [open, setOpen] = useState<'group' | 'sort' | 'filter' | 'node-filter' | 'density' | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const closeSubmenu = () => setOpen(null)
  return (
    <ContextMenu at={at} align="end" trigger={trigger} label={t('ConversationList.customizeSidebar')} onClose={onClose}>
      <MenuSubmenu label={t('ConversationList.groupBy')} value={GROUP_LABEL[groupBy]} open={open === 'group'} onOpen={() => setOpen('group')} onClose={closeSubmenu}>
        {GROUP_ORDER.map((value) => (
          <MenuRadioItem
            key={value}
            label={GROUP_LABEL[value]}
            checked={value === groupBy}
            onSelect={() => {
              setPreference('conversationGroup', value)
              onClose()
            }}
          />
        ))}
      </MenuSubmenu>
      <MenuSubmenu label={t('ConversationList.sortBy')} value={SORT_LABEL[sortBy]} open={open === 'sort'} onOpen={() => setOpen('sort')} onClose={closeSubmenu}>
        {CONVERSATION_SORTS.map((value) => (
          <MenuRadioItem
            key={value}
            label={SORT_LABEL[value]}
            checked={value === sortBy}
            onSelect={() => {
              setPreference('conversationSort', value)
              onClose()
            }}
          />
        ))}
      </MenuSubmenu>
      <MenuSwitchItem label={t('ConversationList.showArchivedToggle')} hint={archived > 0 ? String(archived) : undefined}
        checked={showArchived} onMouseEnter={closeSubmenu} onSelect={() => setPreference('showArchivedConversations', !showArchived)} />
      <div className="menu-separator" role="separator" />
      <button type="button" role="menuitem" className="menu-item menu-advanced-toggle" aria-expanded={advancedOpen}
        onMouseEnter={closeSubmenu} onClick={() => { closeSubmenu(); setAdvancedOpen(value => !value) }}>
        <span className="menu-item-title">{t('ConversationList.advanced')}</span>
        <ChevronDownIcon />
      </button>
      {advancedOpen && (
        <>
          <MenuSubmenu label={t('ConversationList.filters')} value={t(`LineList.${filter}`)} open={open === 'filter'} onOpen={() => setOpen('filter')} onClose={closeSubmenu}>
            {LINE_FILTERS.map(value => (
              <MenuRadioItem key={value} label={t(`LineList.${value}`)} hint={String(statuses[value].length)} checked={value === filter}
                onSelect={() => { onFilterChange(value); onClose() }} />
            ))}
          </MenuSubmenu>
          <MenuSubmenu label={t('ConversationList.nodeFilter')} value={nodeFilterLabel} open={open === 'node-filter'} onOpen={() => setOpen('node-filter')} onClose={closeSubmenu}>
            {nodeOptions.map(({ id, label }) => (
              <MenuRadioItem key={id} label={label} checked={id === nodeFilter}
                onSelect={() => { onNodeFilterChange(id); onClose() }} />
            ))}
          </MenuSubmenu>
          <MenuSubmenu label={t('ConversationList.density')} value={DENSITY_LABEL[density]} open={open === 'density'} onOpen={() => setOpen('density')} onClose={closeSubmenu}>
            {CONVERSATION_DENSITIES.map((value) => (
              <MenuRadioItem
                key={value}
                label={DENSITY_LABEL[value]}
                checked={value === density}
                onSelect={() => {
                  setPreference('conversationDensity', value)
                  onClose()
                }}
              />
            ))}
          </MenuSubmenu>
          <MenuItem label={t('ConversationList.markAllRead')} disabled={unreadIds.length === 0} onMouseEnter={closeSubmenu}
            onSelect={() => { markAllConversationsRead(unreadIds); onClose() }} />
        </>
      )}
    </ContextMenu>
  )
}

export function ConversationList() {
  const now = useMinute()
  const [filter, setFilter] = useState<LineFilter>('all')
  const [nodeFilter, setNodeFilter] = useState('all')
  const unseen = useCore(s => s.unseen)
  const nodes = useCore(s => s.nodes)
  const [collapsed, setCollapsed] = useState(false)
  const allConversations = useCore((s) => s.conversations)
  const { space } = useActiveSpace()
  const registeredProjects = useMemo(() => spaceProjects(space), [space])
  const effectiveNodeId = nodeFilter === 'all' ? null : nodeFilter === 'default' ? space.defaultNodeId : nodeFilter
  const filteredRegisteredProjects = effectiveNodeId === null ? registeredProjects : registeredProjects.filter(project => project.nodeId === effectiveNodeId)
  const nodeOptions = [
    { id: 'all', label: t('ConversationList.allNodes') },
    { id: 'default', label: t('ConversationList.currentDefaultNode', { node: lineNodeLabel(space.defaultNodeId, nodes) }) },
    ...spaceNodes(nodes, space.id).map(node => ({ id: node.id, label: node.id === 'local' ? t('Nodes.transportLocal') : node.label }))
  ]
  const nodeFilterLabel = nodeOptions.find(node => node.id === nodeFilter)?.label ?? lineNodeLabel(nodeFilter, nodes)
  const conversations = useMemo(
    () => filterConversationsForSpace(allConversations, space.id),
    [allConversations, space.id]
  )
  const selected = useCore((s) => s.selectedConversationId)
  const section = useCore((s) => s.section)
  const groupBy = usePreferences((p) => p.conversationGroup)
  const sortBy = usePreferences((p) => p.conversationSort)
  const archiveSupported = useConversationArchiveSupported()
  const free = conversationHistory(conversations)
  const nodeEntries = effectiveNodeId === null ? free : free.filter(entry => (entry.value.nodeId ?? 'local') === effectiveNodeId)
  // Archived ones are out of the list unless asked for in the view menu, then in a group of their
  // own at the end; a search finds them either way.
  const all = nodeEntries.filter((entry) => entry.value.archivedAt == null)
  const archivedAll = sortHistory(nodeEntries.filter((entry) => entry.value.archivedAt != null), sortBy)
  const showArchived = usePreferences((p) => p.showArchivedConversations)
  const [archivedOpen, setArchivedOpen] = useState(true)
  const projectConfigSupported = useProjectConfigEditSupported()
  const [configProject, setConfigProject] = useState<string | null>(null)
  const configButton = (path: string, className: string) => projectConfigSupported && (
    <button type="button" className={`icon-button ${className}`} aria-label={t('ProjectConfigDialog.projectConfiguration')}
      data-tooltip={t('ProjectConfigDialog.projectConfiguration')} onClick={() => setConfigProject(path)}><SlidersIcon /></button>
  )
  const [projectsOpen, setProjectsOpen] = useState(true)
  // Null while the search box is closed. Groups left empty by a search drop out.
  const [query, setQuery] = useState<string | null>(null)
  const needle = query?.trim() ?? ''
  const searching = needle !== ''
  const messageHits = useMessageHits(needle)
  // Null until core has answered this query.
  const snippets = messageHits.query === needle ? messageHits.snippets : null
  const matches = searching
    ? all.filter((entry) => historyMatches(entry, needle, conversations) || Boolean(snippets?.has(entry.value.id)))
    : all
  const statuses = historyByStatus(matches, unseen, now, conversations)
  const visible = filter === 'all' ? matches : statuses[filter]
  const arranged = arrangeHistory(visible, groupBy, sortBy, nodes, unseen, filteredRegisteredProjects, conversations)
  const groups = searching ? arranged.filter(group => group.items.length > 0) : arranged
  const archived = filter !== 'all' ? [] : archivedAll.filter((entry) => searching
    ? historyMatches(entry, needle, conversations) || Boolean(snippets?.has(entry.value.id))
    : showArchived)
  // A search opens every group, so nothing it found is folded away.
  const folded = usePreferences((p) => p.foldedConversationGroups)
  const foldKey = (key: string) => `${groupBy}:${key}`
  const isFolded = (key: string) => !searching && folded.includes(foldKey(key))
  const toggleFold = (key: string) => {
    const id = foldKey(key)
    setPreference('foldedConversationGroups', folded.includes(id) ? folded.filter((each) => each !== id) : [...folded, id])
  }
  // How many rows each group shows beyond the first few; a search shows every row anyway.
  const [limits, setLimits] = useState<Record<string, number>>({})
  const limitOf = (key: string) => searching ? Infinity : limits[foldKey(key)] ?? GROUP_LIMIT
  const showMore = (key: string) => setLimits((current) => ({ ...current, [foldKey(key)]: limitOf(key) + GROUP_LIMIT }))
  const showLess = (key: string) => setLimits(({ [foldKey(key)]: _gone, ...rest }) => rest)
  const [menu, setMenu] = useState<{ id: string; at: MenuPoint } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const [projectMenuAt, setProjectMenuAt] = useState<MenuPoint | null>(null)
  const closeProjectMenu = useCallback(() => setProjectMenuAt(null), [])
  const projectButton = useRef<HTMLButtonElement>(null)
  const [createProjectOpen, setCreateProjectOpen] = useState(false)
  const [viewAt, setViewAt] = useState<MenuPoint | null>(null)
  const closeView = useCallback(() => setViewAt(null), [])
  const viewButton = useRef<HTMLButtonElement>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const menuConversation = menu ? conversations[menu.id] : undefined
  const density = usePreferences((p) => p.conversationDensity)
  const { peek, rowProps } = useConversationPeek()
  const peeked = peek && !menu && !renamingId ? conversations[peek.id] : undefined
  const selectedHistory = selected ? `single:${selected}` : null

  // heading: what the group the row is listed under is named after (its primary project, its agent).
  const conversationRow = (conversation: Conversation, heading: GroupBy = 'none') => {
    const snippet = searching ? snippets?.get(conversation.id) : undefined
    const children = peerChildrenOf(conversation.id, conversations)
    const status = aggregateLineStatus(conversation, children, unseen)
    const statusGroup = groupBy === 'status' && conversation.archivedAt == null
    const quickActions = statusGroup && status === 'idle' && renamingId !== conversation.id
    const canArchive = archiveSupported && !conversation.taskId && !conversation.discussionId && !conversation.nodeOffline && !conversation.deletion
    const menuLabel = t('ConversationActions.actionsForConversation', { value1: conversation.title })
    return <li key={conversation.id} className={quickActions ? 'line-row-with-actions' : undefined} data-actions-open={quickActions && menu?.id === conversation.id || undefined}>
      {renamingId === conversation.id
        ? <div className="task-row conversation-row" data-renaming>
          <ConversationStatus conversation={conversation} />
          <TitleEditor title={conversation.title} label={t('ConversationList.conversationTitle')} onSave={(title) => void renameConversation(conversation.id, title)} onDone={() => setRenamingId(null)} />
          <span className="task-row-meta"><ConversationMeta conversation={conversation} childCount={children.length} heading={heading} /></span>
        </div>
        : <button
          type="button"
          className="task-row conversation-row"
          data-conversation-id={conversation.id}
          data-menu-open={menu?.id === conversation.id || undefined}
          aria-current={section === 'conversations' && selected === conversation.id}
          {...rowProps(conversation.id)}
          onClick={() => selectConversation(conversation.id)}
          onContextMenu={(event) => {
            event.preventDefault()
            setMenu({ id: conversation.id, at: menuPoint(event) })
          }}
        >
          {statusGroup ? <span className="line-row-agent" title={agentLabel(conversation.agent)}><AgentIcon agent={conversation.agent} /></span> : children.length > 0 ? <LineStatusMark status={status} /> : <ConversationStatus conversation={conversation} />}
          <span className="task-row-title">{conversation.title}</span>
          {statusGroup && status !== 'idle'
            ? <span className="line-row-status"><LineStatusMark status={status} animated /></span>
            : (() => {
              const age = conversationAge(conversation.updatedAt, now)
              return <span className="conversation-age" title={age.title}>{age.label}</span>
            })()}
          <span className="task-row-meta"><ConversationMeta conversation={conversation} childCount={children.length} heading={statusGroup ? 'status' : heading} /></span>
          {snippet && <span className="conversation-snippet"><Highlighted text={snippet} query={needle} /></span>}
        </button>}
      {quickActions && <div className="line-row-actions">
        {canArchive && <button type="button" className="icon-button" aria-label={t('ConversationActions.archive')} title={t('ConversationActions.archive')}
          onClick={() => void archiveConversation(conversation.id, true)}><ArchiveIcon /></button>}
        <button type="button" className="icon-button" aria-label={menuLabel} title={menuLabel} aria-haspopup="menu" aria-expanded={menu?.id === conversation.id}
          onClick={event => {
            const box = event.currentTarget.getBoundingClientRect()
            setMenu({ id: conversation.id, at: { x: box.left, y: box.bottom } })
          }}><MoreIcon /></button>
      </div>}
    </li>
  }
  const row = (entry: ConversationHistoryEntry, heading: GroupBy = 'none') => conversationRow(entry.value, heading)

  return (
    <nav className="conversation-list" data-collapsed={collapsed} data-density={density} aria-label={t('ConversationList.conversations')}>
      <header className="task-list-header">
        <SidebarCollapseButton icon={<ChatIcon />} label={t('LineShell.conversations')} count={matches.length} collapsed={collapsed} controls="sidebar-conversations" onToggle={() => setCollapsed((value) => !value)} />
        <SidebarSearchToggle
          label={t('ConversationList.searchConversations')}
          query={query}
          onToggle={() => {
            setQuery((current) => (current === null ? '' : null))
            setCollapsed(false)
          }}
        />
        <button
          ref={projectButton}
          type="button"
          className="icon-button sidebar-tool sidebar-project-add"
          data-testid="sidebar-create-project"
          aria-label={t('CreateProject.createNewProject')}
          aria-haspopup="menu"
          aria-expanded={projectMenuAt !== null}
          data-tooltip={t('CreateProject.createNewProject')}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect()
            setProjectMenuAt((current) => (current ? null : { x: box.right, y: box.bottom + 4 }))
          }}
        >
          <FolderPlusIcon />
        </button>
        <button
          ref={viewButton}
          type="button"
          className="icon-button sidebar-tool"
          data-testid="sidebar-customize"
          aria-label={t('ConversationList.customizeSidebar')}
          aria-haspopup="menu"
          aria-expanded={viewAt !== null}
          data-tooltip={t('ConversationList.customizeSidebar')}
          data-active={filter !== 'all' || nodeFilter !== 'all' || showArchived || undefined}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect()
            setViewAt((current) => (current ? null : { x: box.right, y: box.bottom + 4 }))
          }}
        >
          <SlidersIcon />
        </button>
        <ConversationCreateMenu testId="sidebar-new-conversation" />
      </header>
      {query !== null && !collapsed && (
        <SidebarSearchField label={t('ConversationList.searchConversations')} placeholder={t('ConversationList.titleProjectNameOrChatContent')} query={query} onChange={setQuery} />
      )}
      {filter !== 'all' && <div className="line-active-filter">
        <span>{t(`LineList.${filter}`)}</span>
        <span className="count">{statuses[filter].length}</span>
        <button type="button" className="icon-button" aria-label={t('ConversationList.clearFilter')} onClick={() => setFilter('all')}><CloseIcon /></button>
      </div>}
      {nodeFilter !== 'all' && <div className="line-active-filter">
        <span>{nodeFilterLabel}</span>
        <button type="button" className="icon-button" aria-label={`${t('ConversationList.clearFilter')} (${t('ConversationList.nodeFilter')})`} onClick={() => setNodeFilter('all')}><CloseIcon /></button>
      </div>}
      <div id="sidebar-conversations" className="sidebar-section-content" hidden={collapsed}>
      {groups.length === 0 && (free.length === 0 ? <p className="task-list-empty">{t('ConversationHistory.empty')}</p> :
        archived.length === 0 && (!searching || snippets) && <p className="task-list-empty">{searching ? tr('ConversationList.noConversationsMatch', { needle }) : t('LineList.noMatches')}</p>)}
      {groups.map((group) => {
        if (group.label === null) return <ul key={group.key}>{group.items.map((entry) => row(entry))}</ul>
        const project = group.project
        const registeredProject = group.registeredProject
        const newLabel = t('ConversationList.newConversationIn', { value1: group.label })
        return <section key={group.key} className="conversation-group" aria-label={group.label}>
            <h3 className="conversation-group-title">
              <button type="button" className="conversation-group-fold" aria-expanded={!isFolded(group.key)} onClick={() => toggleFold(group.key)}>
                <ChevronDownIcon />
                {group.agent && <span className="conversation-group-agent"><AgentIcon agent={group.agent} /></span>}
                {group.label}
                {group.nodeId && group.nodeId !== 'local' && <span className="node-badge line-project-node-badge">{lineNodeLabel(group.nodeId, nodes)}</span>}
                <span className="count">{group.items.length}</span>
              </button>
              {project && (
                <button type="button" className="icon-button conversation-group-new sidebar-add" aria-label={newLabel} data-tooltip={newLabel}
                  onClick={() => openConversationDraft([project], null, group.nodeId)}><PlusIcon /></button>
              )}
              {project && (group.nodeId ?? 'local') === 'local' && configButton(project, 'conversation-group-project-action')}
              {registeredProject && <button type="button" className="icon-button conversation-group-remove" aria-label={t('ConversationList.removeProject')}
                onClick={() => void removeSpaceProject(space.id, registeredProject)}><CloseIcon /></button>}
            </h3>
            {!isFolded(group.key) && (group.items.length === 0 ? <p className="sidebar-project-empty muted">{t('ConversationList.emptyProject')}</p> : <ul>
              {shownHistoryRows(group.items, selectedHistory, limitOf(group.key)).map((entry) => row(entry, group.key === 'pinned' ? 'none' : groupBy))}
              {!searching && group.items.length > GROUP_LIMIT && (() => {
                const hidden = group.items.length - shownHistoryRows(group.items, selectedHistory, limitOf(group.key)).length
                const more = limitOf(group.key) > GROUP_LIMIT
                return (
                  <li className="conversation-group-more-row">
                    {hidden > 0 && (
                      <button type="button" className="conversation-group-more" onClick={() => showMore(group.key)}>
                        {t('ConversationList.showMore', { hidden })}
                        <ChevronDownIcon />
                      </button>
                    )}
                    {more && (
                      <button type="button" className="conversation-group-more" data-beside={hidden > 0 || undefined} aria-expanded onClick={() => showLess(group.key)}>
                        {t('ConversationList.showLess')}
                        {hidden === 0 && <ChevronDownIcon />}
                      </button>
                    )}
                  </li>
                )
              })()}
            </ul>)}
          </section>
      })}
      {archived.length > 0 && (
        <section className="conversation-group conversation-archive" aria-label={t('ConversationList.archived')}>
          <h3 className="conversation-group-title">
            <button type="button" className="conversation-group-fold" aria-expanded={searching || archivedOpen} onClick={() => setArchivedOpen(!archivedOpen)}>{tr('ConversationList.archived_718', { value1: <ChevronDownIcon />, value2: <span className="count">{archived.length}</span> })}</button>
          </h3>
          {(searching || archivedOpen) && <ul>{archived.map((entry) => row(entry))}</ul>}
        </section>
      )}
      {groupBy !== 'project' && filteredRegisteredProjects.length > 0 && !searching && (
        <section className="sidebar-projects-section" data-testid="sidebar-projects" aria-label={t('ConversationList.projectsSection')}>
          <h3 className="conversation-group-title">
            <button type="button" className="conversation-group-fold" aria-controls="sidebar-project-list" aria-expanded={projectsOpen} onClick={() => setProjectsOpen(open => !open)}>
              <ChevronDownIcon />
              {t('ConversationList.projectsSection')}
              <span className="count">{filteredRegisteredProjects.length}</span>
            </button>
          </h3>
          <ul id="sidebar-project-list" hidden={!projectsOpen}>{projectsOpen && filteredRegisteredProjects.map(project => {
            const label = project.label ?? projectName(project.path)
            const openDraft = () => openConversationDraft([project.path], null, project.nodeId)
            const newLabel = t('ConversationList.newConversationIn', { value1: label })
            return <li key={`${project.nodeId}:${project.path}`} className="sidebar-project-row menu-row">
              <button type="button" className="sidebar-project-main" title={project.path} onClick={openDraft}>
                <FolderIcon />
                <span className="sidebar-project-name">{label}</span>
                {project.nodeId !== 'local' && <span className="node-badge line-project-node-badge">{lineNodeLabel(project.nodeId, nodes)}</span>}
              </button>
              <div className="sidebar-project-actions">
                {project.nodeId === 'local' && configButton(project.path, 'sidebar-project-action')}
                <button type="button" className="icon-button sidebar-project-action" aria-label={newLabel} onClick={openDraft}><PlusIcon /></button>
                <button type="button" className="icon-button sidebar-project-action" aria-label={t('ConversationList.removeProject')}
                  onClick={() => void removeSpaceProject(space.id, project)}><CloseIcon /></button>
              </div>
            </li>
          })}</ul>
        </section>
      )}
      </div>
      {peek && peeked && <ConversationPeek conversation={peeked} row={peek.row} />}
      {configProject && <ProjectConfigDialog projectPath={configProject} onClose={() => setConfigProject(null)} />}
      {projectMenuAt && <ContextMenu at={projectMenuAt} align="end" trigger={projectButton.current} label={t('CreateProject.createNewProject')} onClose={closeProjectMenu}>
        <MenuItem icon={<FolderPlusIcon />} label={t('CreateProject.newProject')} onSelect={() => { closeProjectMenu(); setCreateProjectOpen(true) }} />
        <MenuItem icon={<TerminalIcon />} label={t('CreateProject.sshHost')} onSelect={() => { closeProjectMenu(); openConnectNode() }} />
      </ContextMenu>}
      {createProjectOpen && <CreateProjectDialog onClose={() => setCreateProjectOpen(false)} />}
      {viewAt && <CustomizeSidebarMenu at={viewAt} trigger={viewButton.current} archived={archivedAll.length}
        filter={filter} nodeFilter={nodeFilter} nodeFilterLabel={nodeFilterLabel} nodeOptions={nodeOptions}
        statuses={statuses} unreadIds={Object.keys(conversations).filter(id => unseen[id])}
        onFilterChange={setFilter} onNodeFilterChange={setNodeFilter} onClose={closeView} />}
      {menu && menuConversation && (
        <ConversationContextMenu
          conversation={menuConversation}
          at={menu.at}
          onClose={closeMenu}
          onRename={() => setRenamingId(menuConversation.id)}
          onHandoff={() => beginHandoff(menuConversation)}
        />
      )}
    </nav>
  )
}
