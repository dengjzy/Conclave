import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'
import { AutopilotsPage } from './AutopilotsPage'
import { Board } from './Board'
import { BoardFilters, BoardViews } from './BoardControls'
import { DagCanvas } from './DagCanvas'
import { VaultPage, StatsPage } from './ProjectKnowledge'
import { Inbox } from './Inbox'
import { Icon } from './Icons'
import { BrandMark, destinations, Sidebar, TaskSearch, type Page } from './Navigation'
import { PulseBar } from './PulseBar'
import { TaskForm } from './TaskForm'
import { TaskPreview } from './TaskPreview'
import { host } from './host'
import {
  filterTasks,
  type Catalog,
  type Filters,
  type InboxEvent,
  type InboxView,
  type Status,
  type Task,
  type UI,
} from './workbench'

function route() {
  const [name, id] = location.hash.slice(1).split('/')
  const page: Page = destinations.find(([key]) => key === name)?.[0] ?? 'board'
  return { page, dagId: name === 'dag' ? id : '', focusId: page === 'inbox' ? id || '' : '' }
}

const emptyFilters: Filters = { project: '', node: '', status: '', priority: '' }
const narrowScreen = window.matchMedia('(max-width: 768px)')
const pageNames: Record<Page, string> = {
  inbox: '收件箱',
  board: '任务看板',
  vault: 'Vault',
  autopilots: '自动任务',
  stats: 'Stats',
}

function App() {
  const [currentRoute, setRoute] = useState(route)
  const { page, dagId } = currentRoute
  const [authenticated, login] = useState(Boolean(host.token()))
  const [dark, setDark] = useState(() => localStorage.getItem('bridge.theme') === 'dark')
  const [compact, setCompact] = useState(() => localStorage.getItem('bridge.sidebar') === 'collapsed')
  const [narrow, setNarrow] = useState(narrowScreen.matches)
  const [mobileExpanded, setMobileExpanded] = useState(false)
  const collapsed = narrow ? !mobileExpanded : compact
  const toggleSidebar = () => (narrow ? setMobileExpanded(!mobileExpanded) : setCompact(!compact))
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('bridge.theme', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => {
    localStorage.setItem('bridge.sidebar', compact ? 'collapsed' : 'expanded')
  }, [compact])
  useEffect(() => {
    const changed = () => {
      setNarrow(narrowScreen.matches)
      setMobileExpanded(false)
    }
    narrowScreen.addEventListener('change', changed)
    return () => narrowScreen.removeEventListener('change', changed)
  }, [])

  const [view, setView] = useState<InboxView>('inbox')
  const [catalog, setCatalog] = useState<Catalog>({ workspaceRoots: [], conclaveUrl: '', nodes: [], agents: [] })
  const [registered, setRegistered] = useState<{ project_dir: string; name: string }[]>([])
  const [tasks, setTasks] = useState<Task[]>([])
  const [events, setEvents] = useState<InboxEvent[]>([])
  const [pending, setPending] = useState<InboxEvent[]>([])
  const unread = pending.filter((e) => !e.is_read).length
  const knownEvents = useRef<Set<string> | undefined>(undefined)
  const [revision, refresh] = useState(0)
  const [selected, select] = useState('')
  const [creating, create] = useState<Status | null>(null)
  const [searching, search] = useState(false)
  const [filters, setFilters] = useState(emptyFilters)
  const [list, showList] = useState(false)
  const [hideEmpty, setHideEmpty] = useState(false)
  const [error, setError] = useState('')
  const [online, setOnline] = useState(false)
  const [toast, setToast] = useState<{ message: string; revert: () => Promise<void> } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const refreshAll = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => refresh((n) => n + 1), 40)
  }, [])
  const report = (err: unknown) => setError(err instanceof Error ? err.message : String(err))
  const ui: UI = {
    refresh: refreshAll,
    act: (fn) => {
      setError('')
      void fn().then(refreshAll, report)
    },
    undo: (message, revert) => setToast({ message, revert }),
  }
  function undo() {
    if (toast) {
      ui.act(toast.revert)
      setToast(null)
    }
  }
  useEffect(() => {
    if (!toast) return
    const timeout = setTimeout(() => setToast(null), 10000)
    return () => clearTimeout(timeout)
  }, [toast])
  const changeRoute = useCallback(() => {
    const next = route()
    select('')
    create(null)
    search(false)
    setMobileExpanded(false)
    setError('')
    if (next.page === 'inbox') setView('inbox')
    setRoute(next)
  }, [])
  useEffect(() => {
    window.addEventListener('hashchange', changeRoute)
    return () => window.removeEventListener('hashchange', changeRoute)
  }, [changeRoute])

  useEffect(() => {
    if (!authenticated) return
    let live = true
    void host.request<Catalog>('conclave/agents').then((c) => {
      if (live) setCatalog(c)
    }, report)
    const stop = host.subscribe(refreshAll, setOnline)
    return () => {
      live = false
      stop()
      clearTimeout(timer.current)
    }
  }, [authenticated, refreshAll])
  useEffect(() => {
    if (!authenticated) return
    let live = true
    const inbox = host.request<{ events: InboxEvent[] }>('inbox')
    Promise.all([
      host.request<{ tasks: Task[] }>('tasks'),
      inbox,
      view === 'inbox' ? inbox : host.request<{ events: InboxEvent[] }>('inbox?view=' + view),
      host.request<{ projects: typeof registered }>('projects'),
    ]).then(
      ([t, i, v, p]) => {
        if (!live) return
        setTasks(t.tasks)
        setPending(i.events)
        setEvents(v.events)
        setRegistered(p.projects)
        host.setUnread(i.events.filter((e) => !e.is_read).length)
        if (document.hidden && knownEvents.current) {
          const attention = i.events.find(
            (e) =>
              !knownEvents.current?.has(e.id) &&
              !e.is_read &&
              ['needs_approval', 'needs_question', 'unblocked', 'run_failed', 'autopilot_disabled'].includes(
                e.kind,
              ),
          )
          if (attention) host.notify(attention.title)
        }
        knownEvents.current = new Set(i.events.map((event) => event.id))
      },
      (err) => {
        if (live) report(err)
      },
    )
    return () => {
      live = false
    }
  }, [view, revision, authenticated])

  function navigate(next: Page | `inbox/${string}`) {
    if (location.hash !== '#' + next) history.pushState(null, '', '#' + next)
    changeRoute()
  }
  function logout() {
    knownEvents.current = undefined
    host.setUnread(0)
    host.logout()
    login(false)
    setOnline(false)
    setTasks([])
    setEvents([])
    setPending([])
    setRegistered([])
    setToast(null)
    setError('')
    setFilters(emptyFilters)
    navigate('board')
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (!authenticated || e.isComposing) return
      if (e.key === 'Escape') {
        if (searching) search(false)
        else if (creating) create(null)
        else if (selected) select('')
        else setMobileExpanded(false)
        setError('')
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !creating) {
        e.preventDefault()
        search((s) => !s)
        return
      }
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        creating ||
        searching ||
        (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable=true]'))
      )
        return
      if (e.key === '[') {
        e.preventDefault()
        toggleSidebar()
      }
      if (selected) return
      if (e.key.toLowerCase() === 'c') {
        e.preventDefault()
        create('backlog')
      }
      if (e.key.toLowerCase() === 'z') {
        e.preventDefault()
        undo()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const dagParent = tasks.find((t) => t.id === dagId)
  const task = tasks.find((t) => t.id === selected)
  const isBoard = page === 'board' && !dagId
  const projects = [...new Set([...registered.map((p) => p.project_dir), ...catalog.workspaceRoots])].map(
    (dir) => ({
      dir,
      name:
        registered.find((p) => p.project_dir === dir)?.name ?? dir.split(/[\\/]/).filter(Boolean).at(-1) ?? dir,
    }),
  )

  if (!authenticated)
    return (
      <main className="login">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const token = String(new FormData(e.currentTarget).get('token'))
            ui.act(async () => {
              await host.login(token)
              login(true)
            })
          }}
        >
          <div className="login-brand">
            <BrandMark />
            <h1>Conclave Bridge</h1>
          </div>
          <label>
            Bridge Token
            <input autoFocus name="token" type="password" required autoComplete="current-password" />
          </label>
          {error && <p role="alert">{error}</p>}
          <button className="primary">
            登录
            <Icon name="arrow-right" />
          </button>
        </form>
      </main>
    )

  return (
    <div className="shell" data-collapsed={collapsed} data-mobile-menu={narrow && mobileExpanded}>
      {narrow && mobileExpanded && (
        <button className="mobile-scrim" onClick={() => setMobileExpanded(false)} aria-label="关闭导航" />
      )}
      <Sidebar
        collapsed={collapsed}
        toggle={toggleSidebar}
        dark={dark}
        theme={() => setDark(!dark)}
        page={page}
        dagTitle={dagId ? dagParent?.title || 'DAG' : undefined}
        navigate={navigate}
        search={() => {
          setMobileExpanded(false)
          search(true)
        }}
        unread={unread}
        tasks={tasks}
        projects={projects}
        nodes={catalog.nodes}
        project={filters.project}
        filterProject={(dir) => {
          setFilters({ ...filters, project: dir })
          navigate('board')
        }}
        online={online}
        logout={logout}
      />
      <main className="workspace">
        <header className="topbar">
          <h1 title={dagParent?.title}>{dagId ? (dagParent?.title ?? 'DAG') : pageNames[page]}</h1>
          {dagId && <span className="dag-caption">DAG</span>}
          {isBoard && (
            <BoardFilters
              filters={filters}
              change={setFilters}
              projects={projects}
              nodes={catalog.nodes}
              list={list}
              hideEmpty={hideEmpty}
              toggleEmpty={() => setHideEmpty(!hideEmpty)}
            />
          )}
          {isBoard && (
            <div className="topbar-end">
              <BoardViews list={list} change={showList} />
              <button className="primary new-task" onClick={() => create('backlog')}>
                <Icon name="plus" />
                新建任务 <kbd>C</kbd>
              </button>
            </div>
          )}
        </header>
        <PulseBar
          openInbox={(id) => navigate(id ? `inbox/${id}` : 'inbox')}
          events={pending}
          tasks={tasks}
          ui={ui}
          handled={(id) => setPending((previous) => previous.filter((e) => e.id !== id))}
        />
        <div className="workspace-body">
          <div className="page-content">
            {dagParent && (
              <DagCanvas key={dagParent.id} parent={dagParent} revision={revision} catalog={catalog} ui={ui} />
            )}
            {dagId && !dagParent && <p className="empty">未找到 DAG 任务</p>}
            {isBoard && (
              <Board
                tasks={filterTasks(tasks, filters)}
                allTasks={tasks}
                selected={selected}
                catalog={catalog}
                open={select}
                ui={ui}
                list={list}
                hideEmpty={hideEmpty}
                status={filters.status}
                create={create}
                revision={revision}
              />
            )}
            {page === 'vault' && <VaultPage revision={revision} ui={ui} />}
            {page === 'autopilots' && <AutopilotsPage catalog={catalog} revision={revision} ui={ui} />}
            {page === 'stats' && <StatsPage revision={revision} ui={ui} />}
            {page === 'inbox' && (
              <Inbox
                events={events.filter((e) => e.state === view)}
                tasks={tasks}
                arrival={currentRoute}
                view={view}
                setView={setView}
                open={select}
                ui={ui}
              />
            )}
          </div>
          {task && (
            <TaskPreview
              key={task.id}
              task={task}
              catalog={catalog}
              close={() => select('')}
              revision={revision}
              ui={ui}
            />
          )}
        </div>
      </main>
      {creating && (
        <TaskForm
          catalog={catalog}
          initialStatus={creating}
          initialProject={filters.project}
          close={() => create(null)}
          created={(t) => {
            setTasks((ts) => [t, ...ts.filter((x) => x.id !== t.id)])
            create(null)
            select(t.id)
            refreshAll()
          }}
        />
      )}
      {searching && (
        <TaskSearch
          tasks={tasks}
          close={() => search(false)}
          open={(id) => {
            search(false)
            select(id)
          }}
        />
      )}
      {error && (
        <div className="toast" role="alert">
          {error}
          <button onClick={() => setError('')}>关闭</button>
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast.message}
          <button onClick={undo}>
            撤销 <kbd>Z</kbd>
          </button>
        </div>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
