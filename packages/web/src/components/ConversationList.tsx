import { localized, t, tr } from '../i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Conversation } from '@conclave/protocol'
import { markAllConversationsRead, openConnectNode, selectConversation, useActiveSpace, useConversationArchiveSupported, useCore } from '../core-store'
import { filterConversationsForSpace } from '../workbench-filter'
import { arrangeHistory, conversationHistory, historyByStatus, historyGroupOf, historyMatches, LINE_FILTERS, lineAwaitsInput, shownHistoryRows, sortHistory, statusBucket, type ConversationHistoryEntry, type LineFilter } from '../conversation-history'
import { conversationState, timeAgo } from '../conversation-state'
import { agentLabel } from '../labels'
import { CONVERSATION_DENSITIES, CONVERSATION_SORTS, setPreference, usePreferences, type Preferences } from '../preferences'
import { archiveConversation, beginHandoff, ConversationContextMenu, renameConversation } from './ConversationActions'
import { ConversationStatus } from './ConversationStatus'
import { ConversationPeek, useConversationPeek } from './ConversationPeek'
import { conversationActivity } from '../work-activity'
import { ContextMenu, MenuItem, menuPoint, MenuRadioItem, MenuSubmenu, MenuSwitchItem, type MenuPoint } from './ContextMenu'
import { AgentIcon, ArchiveIcon, ChatIcon, ChevronDownIcon, CloseIcon, FolderPlusIcon, MoreIcon, SlidersIcon, TerminalIcon } from './icons'
import { projectName, projectNames } from './ProjectPicker'
import { SidebarCollapseButton } from './SidebarCollapseButton'
import { SidebarSearchField, SidebarSearchToggle } from './SidebarSearch'
import { TitleEditor } from './TitleEditor'
import { useNodeLabel } from '../workspace-nodes'
import './line-controls.css'
import { ConversationCreateMenu } from './ConversationCreateMenu'
import { CreateProjectDialog } from './CreateProjectDialog'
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
function ConversationMeta({ conversation, heading = 'none' }: { conversation: Conversation; heading?: GroupBy }) {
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
      {conversation.origin && <span className="line-row-tag muted" title={conversation.origin.source}>{conversation.origin.source === 'conclave://line' ? t('LineChildBar.peer') : 'Bridge'}</span>}
      <span className="conversation-live" data-state={activity?.state}>{state}</span>
    </>
  )
}

// The time, a minute at a time, for how long ago each row last changed.
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

function CustomizeSidebarMenu({ at, trigger, archived, filter, statuses, unreadIds, onFilterChange, onClose }: {
  at: MenuPoint
  trigger: HTMLElement | null
  archived: number
  filter: LineFilter
  statuses: ReturnType<typeof historyByStatus>
  unreadIds: readonly string[]
  onFilterChange: (filter: LineFilter) => void
  onClose: () => void
}) {
  const groupBy = usePreferences((p) => p.conversationGroup)
  const sortBy = usePreferences((p) => p.conversationSort)
  const showArchived = usePreferences((p) => p.showArchivedConversations)
  const density = usePreferences((p) => p.conversationDensity)
  const [open, setOpen] = useState<'group' | 'sort' | 'filter' | 'density' | null>(null)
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
  const unseen = useCore(s => s.unseen)
  const nodes = useCore(s => s.nodes)
  const [collapsed, setCollapsed] = useState(false)
  const allConversations = useCore((s) => s.conversations)
  const { space } = useActiveSpace()
  const conversations = useMemo(
    () => filterConversationsForSpace(allConversations, space.id),
    [allConversations, space.id]
  )
  const selected = useCore((s) => s.selectedConversationId)
  const liveGridOpen = useCore(s => s.liveGridOpen)
  const section = useCore((s) => s.section)
  const groupBy = usePreferences((p) => p.conversationGroup)
  const sortBy = usePreferences((p) => p.conversationSort)
  const archiveSupported = useConversationArchiveSupported()
  const free = conversationHistory(conversations)
  // Archived ones are out of the list unless asked for in the view menu, then in a group of their
  // own at the end; a search finds them either way.
  const all = free.filter((entry) => entry.value.archivedAt == null)
  const archivedAll = sortHistory(free.filter((entry) => entry.value.archivedAt != null), sortBy)
  const showArchived = usePreferences((p) => p.showArchivedConversations)
  const [archivedOpen, setArchivedOpen] = useState(true)
  // Null while the search box is closed. Groups left empty by a search drop out.
  const [query, setQuery] = useState<string | null>(null)
  const needle = query?.trim() ?? ''
  const searching = needle !== ''
  const messageHits = useMessageHits(needle)
  // Null until core has answered this query.
  const snippets = messageHits.query === needle ? messageHits.snippets : null
  const matches = searching
    ? all.filter((entry) => historyMatches(entry, needle) || Boolean(snippets?.has(entry.value.id)))
    : all
  const statuses = historyByStatus(matches, unseen, now)
  const visible = filter === 'all' ? matches : statuses[filter]
  const groups = arrangeHistory(visible, groupBy, sortBy, nodes, unseen)
  const archived = filter !== 'all' ? [] : archivedAll.filter((entry) => searching
    ? historyMatches(entry, needle) || Boolean(snippets?.has(entry.value.id))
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
    const bucket = groupBy === 'status' && conversation.archivedAt == null ? statusBucket(conversation, Boolean(unseen[conversation.id])) : null
    const quickActions = bucket === 'idle' && renamingId !== conversation.id
    const canArchive = archiveSupported && !conversation.taskId && !conversation.discussionId && !conversation.nodeOffline && !conversation.deletion
    const menuLabel = t('ConversationActions.actionsForConversation', { value1: conversation.title })
    return <li key={conversation.id} className={quickActions ? 'line-row-with-actions' : undefined} data-actions-open={quickActions && menu?.id === conversation.id || undefined}>
      {renamingId === conversation.id
        ? <div className="task-row conversation-row" data-renaming>
          <ConversationStatus conversation={conversation} />
          <TitleEditor title={conversation.title} label={t('ConversationList.conversationTitle')} onSave={(title) => void renameConversation(conversation.id, title)} onDone={() => setRenamingId(null)} />
          <span className="task-row-meta"><ConversationMeta conversation={conversation} heading={heading} /></span>
        </div>
        : <button
          type="button"
          className="task-row conversation-row"
          data-conversation-id={conversation.id}
          data-menu-open={menu?.id === conversation.id || undefined}
          aria-current={section === 'conversations' && !liveGridOpen && selected === conversation.id}
          {...rowProps(conversation.id)}
          onClick={() => selectConversation(conversation.id)}
          onContextMenu={(event) => {
            event.preventDefault()
            setMenu({ id: conversation.id, at: menuPoint(event) })
          }}
        >
          {bucket ? <span className="line-row-agent" title={agentLabel(conversation.agent)}><AgentIcon agent={conversation.agent} /></span> : <ConversationStatus conversation={conversation} />}
          <span className="task-row-title">{conversation.title}</span>
          {bucket === 'running' || bucket === 'unread'
            ? <span className="line-row-status"><LineStatusMark status={bucket === 'unread' && lineAwaitsInput(conversation) ? 'awaiting' : bucket} animated /></span>
            : <span className="conversation-age">{timeAgo(conversation.updatedAt, now)}</span>}
          <span className="task-row-meta"><ConversationMeta conversation={conversation} heading={bucket ? 'status' : heading} /></span>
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
          data-active={filter !== 'all' || showArchived || undefined}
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
      <div id="sidebar-conversations" className="sidebar-section-content" hidden={collapsed}>
      {free.length === 0 ? <p className="task-list-empty">{t('ConversationHistory.empty')}</p> :
        visible.length === 0 && archived.length === 0 ? (!searching || snippets) && <p className="task-list-empty">{searching ? tr('ConversationList.noConversationsMatch', { needle }) : t('LineList.noMatches')}</p> :
        groups.map((group) => group.label === null
          ? <ul key={group.key}>{group.items.map((entry) => row(entry))}</ul>
          : <section key={group.key} className="conversation-group" aria-label={group.label}>
            <h3 className="conversation-group-title">
              <button type="button" className="conversation-group-fold" aria-expanded={!isFolded(group.key)} onClick={() => toggleFold(group.key)}>
                <ChevronDownIcon />
                {group.agent && <span className="conversation-group-agent"><AgentIcon agent={group.agent} /></span>}
                {group.label}
                <span className="count">{group.items.length}</span>
              </button>
              {group.project && (
                <ConversationCreateMenu projects={[group.project]} className="icon-button conversation-group-new sidebar-add" label={t('ConversationList.newConversationIn', { value1: group.label })} />
              )}
            </h3>
            {!isFolded(group.key) && <ul>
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
            </ul>}
          </section>)}
      {archived.length > 0 && (
        <section className="conversation-group conversation-archive" aria-label={t('ConversationList.archived')}>
          <h3 className="conversation-group-title">
            <button type="button" className="conversation-group-fold" aria-expanded={searching || archivedOpen} onClick={() => setArchivedOpen(!archivedOpen)}>{tr('ConversationList.archived_718', { value1: <ChevronDownIcon />, value2: <span className="count">{archived.length}</span> })}</button>
          </h3>
          {(searching || archivedOpen) && <ul>{archived.map((entry) => row(entry))}</ul>}
        </section>
      )}
      </div>
      {peek && peeked && <ConversationPeek conversation={peeked} row={peek.row} />}
      {projectMenuAt && <ContextMenu at={projectMenuAt} align="end" trigger={projectButton.current} label={t('CreateProject.createNewProject')} onClose={closeProjectMenu}>
        <MenuItem icon={<FolderPlusIcon />} label={t('CreateProject.newProject')} onSelect={() => { closeProjectMenu(); setCreateProjectOpen(true) }} />
        <MenuItem icon={<TerminalIcon />} label={t('CreateProject.sshHost')} onSelect={() => { closeProjectMenu(); openConnectNode() }} />
      </ContextMenu>}
      {createProjectOpen && <CreateProjectDialog onClose={() => setCreateProjectOpen(false)} />}
      {viewAt && <CustomizeSidebarMenu at={viewAt} trigger={viewButton.current} archived={archivedAll.length}
        filter={filter} statuses={statuses} unreadIds={Object.keys(conversations).filter(id => unseen[id])} onFilterChange={setFilter} onClose={closeView} />}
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
