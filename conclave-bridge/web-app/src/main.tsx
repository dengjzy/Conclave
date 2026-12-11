import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AutopilotsPage } from './AutopilotsPage'
import { Board } from './Board'
import { DagCanvas } from './DagCanvas'
import { VaultPage, StatsPage } from './ProjectKnowledge'
import { Inbox } from './Inbox'
import { TaskForm } from './TaskForm'
import { TaskPreview } from './TaskPreview'
import { host } from './host'
import type { Catalog, InboxEvent, InboxView, Task, UI } from './workbench'
import './style.css'

type Page = 'board' | 'inbox' | 'vault' | 'stats' | 'autopilots'
const nav: Record<Page, string> = { board: '看板', inbox: '收件箱', vault: 'Vault', stats: 'Stats', autopilots: '自动任务' }
function readPage(): Page {
  const page = location.hash.slice(1)
  return page === 'inbox' || page === 'vault' || page === 'stats' || page === 'autopilots' ? page : 'board'
}
function readDagId() {
  return /^#dag\/([\w-]+)$/.exec(location.hash)?.[1] ?? ''
}
function App() {
  const [dagId, setDagId] = useState(readDagId)
  const [authenticated, login] = useState(Boolean(host.token()))
  const [page, setPage] = useState<Page>(readPage)
  const [view, setView] = useState<InboxView>('inbox')
  const [catalog, setCatalog] = useState<Catalog>({
    workspaceRoots: [],
    conclaveUrl: '',
    nodes: [],
    agents: [],
  })
  const [tasks, setTasks] = useState<Task[]>([])
  const [events, setEvents] = useState<InboxEvent[]>([])
  const [unread, setUnread] = useState(0)
  const knownEvents = useRef<Set<string> | undefined>(undefined)
  const [revision, refresh] = useState(0)
  const [selected, select] = useState('')
  const [creating, create] = useState(false)
  const [error, setError] = useState('')
  const [online, setOnline] = useState(false)
  const [toast, setToast] = useState<{ message: string; revert: () => Promise<void> } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const refreshAll = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => refresh((n) => n + 1), 40)
  }, [])
  const report = (error: unknown) => setError(error instanceof Error ? error.message : String(error))
  const ui: UI = {
    refresh: refreshAll,
    act: (fn) => {
      setError('')
      void fn().then(refreshAll, report)
    },
    undo: (message, revert) => setToast({ message, revert }),
  }
  const undo = () => {
    if (toast) {
      ui.act(toast.revert)
      setToast(null)
    }
  }
  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(null), 10000)
    return () => clearTimeout(id)
  }, [toast])
  useEffect(() => {
    const changed = () => { setPage(readPage()); setDagId(readDagId()) }
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  }, [])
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
    ]).then(([t, i, v]) => {
      if (!live) return
      setTasks(t.tasks)
      setEvents(v.events)
      const n = i.events.filter((e) => !e.is_read).length
      setUnread(n)
      host.setUnread(n)
      if (document.hidden && knownEvents.current) {
        const attention = i.events.find(event => !knownEvents.current?.has(event.id) && !event.is_read &&
          ['needs_approval', 'needs_question', 'run_failed', 'autopilot_disabled'].includes(event.kind))
        if (attention) host.notify(attention.title)
      }
      knownEvents.current = new Set(i.events.map(event => event.id))
    }, report)
    return () => {
      live = false
    }
  }, [view, revision, authenticated])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        select('')
        create(false)
        setError('')
        return
      }
      if (
        !authenticated ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        creating ||
        selected ||
        (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable=true]'))
      )
        return
      if (e.key.toLowerCase() === 'c') {
        e.preventDefault()
        create(true)
      }
      if (e.key.toLowerCase() === 'z') {
        e.preventDefault()
        undo()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const dagParent = tasks.find(t => t.id === dagId)
  const task = tasks.find((t) => t.id === selected)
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
          <h1>Conclave Bridge</h1>
          <label>
            Bridge Token
            <input autoFocus name="token" type="password" required autoComplete="current-password" />
          </label>
          {error && <p role="alert">{error}</p>}
          <button className="primary">登录</button>
        </form>
      </main>
    )
  return (
    <div className="shell">
      <aside className="rail">
        <strong className="brand">
          Conclave <span>Bridge</span>
        </strong>
        <nav>
          {(Object.keys(nav) as Page[]).map((p) => (
            <button
              key={p}
              aria-current={p === page ? 'page' : undefined}
              onClick={() => {
                location.hash = p
                select('')
              }}
            >
              {nav[p]} {p === 'inbox' && unread > 0 && <small>{unread}</small>}
            </button>
          ))}
        </nav>
        <footer>
          <small>{online ? '● 已连接' : '正在连接…'}</small>
          <button
            onClick={() => {
              knownEvents.current = undefined
              host.setUnread(0)
              host.logout()
              login(false)
            }}
          >
            退出
          </button>
        </footer>
      </aside>
      <main>
        <div className="toolbar">
          <span>工作台 / {dagId ? 'DAG' : nav[page]}</span>
          <button className="primary" onClick={() => create(true)}>
            新建任务 <kbd>C</kbd>
          </button>
        </div>
        {dagParent && <DagCanvas key={dagParent.id} parent={dagParent} revision={revision} catalog={catalog} ui={ui}/>}
        {page === 'board' && !dagId && <Board tasks={tasks} catalog={catalog} open={select} ui={ui} />}
        {page === 'vault' && <VaultPage revision={revision} ui={ui} />}
        {page === 'autopilots' && <AutopilotsPage catalog={catalog} revision={revision} ui={ui} />}
        {page === 'stats' && <StatsPage revision={revision} ui={ui} />}
        {page === 'inbox' && <Inbox events={events.filter(event => event.state === view)} view={view} setView={setView} open={select} ui={ui} />}
      </main>
      {(creating || task) && (
        <div
          className="backdrop"
          onClick={() => {
            create(false)
            select('')
          }}
        />
      )}
      {creating ? (
        <TaskForm
          catalog={catalog}
          close={() => create(false)}
          created={(t) => {
            setTasks((ts) => [t, ...ts.filter((x) => x.id !== t.id)])
            create(false)
            select(t.id)
            refreshAll()
          }}
        />
      ) : (
        task && (
          <TaskPreview
            key={task.id}
            task={task}
            catalog={catalog}
            close={() => select('')}
            revision={revision}
            ui={ui}
          />
        )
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
