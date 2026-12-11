import { useEffect, useRef, useState } from 'react'
import { Icon, type IconName } from './Icons'
import type { Catalog, Task } from './workbench'
import { labels } from './workbench'

export const destinations = [
  ['inbox', '收件箱', 'inbox'],
  ['board', '看板', 'board'],
  ['vault', 'Vault', 'book'],
  ['autopilots', '自动任务', 'clock'],
  ['stats', 'Stats', 'stats'],
] as const
export type Page = (typeof destinations)[number][0]
export type ProjectSpace = { dir: string; name: string }

export function IconButton({ name, label, onClick }: { name: IconName; label: string; onClick: () => void }) {
  return (
    <button type="button" className="icon-btn" aria-label={label} title={label} onClick={onClick}>
      <Icon name={name} />
    </button>
  )
}

export function BrandMark() {
  return (
    <span className="brand-mark">
      <Icon name="brand" size={15} />
    </span>
  )
}

interface SidebarProps {
  collapsed: boolean
  toggle: () => void
  dark: boolean
  theme: () => void
  page: Page
  dagTitle?: string
  navigate: (page: Page) => void
  search: () => void
  unread: number
  tasks: Task[]
  projects: ProjectSpace[]
  nodes: Catalog['nodes']
  project: string
  filterProject: (dir: string) => void
  online: boolean
  logout: () => void
}
export function Sidebar(p: SidebarProps) {
  const active = p.tasks.filter((t) => t.status !== 'archived' && t.status !== 'done')
  const collapseLabel = p.collapsed ? '展开侧边栏' : '收起侧边栏'
  const connection = p.online ? 'Core 已连接' : '正在连接…'
  return (
    <aside className="sidebar" aria-label="侧边栏">
      <div className="brand-row">
        <div className="brand" title="Conclave Bridge">
          <BrandMark />
          <span>
            Conclave <em>Bridge</em>
          </span>
        </div>
        {!p.collapsed && <IconButton name="collapse" label={collapseLabel} onClick={p.toggle} />}
      </div>
      <button
        className="search-trigger"
        title="搜索任务"
        aria-label="搜索任务"
        aria-keyshortcuts="Control+K Meta+K"
        onClick={p.search}
      >
        <Icon name="search" />
        <span>搜索任务…</span>
        <kbd>{navigator.platform.startsWith('Mac') ? 'Cmd' : 'Ctrl'} K</kbd>
      </button>
      <nav aria-label="主导航" className="nav-list">
        {destinations.map(([id, label, icon]) => (
          <button
            key={id}
            className="nav-item"
            title={label}
            aria-label={label}
            aria-description={
              id === 'inbox' ? p.unread + ' 条未读' : id === 'board' ? active.length + ' 个活跃任务' : undefined
            }
            aria-current={id === p.page && !p.dagTitle ? 'page' : undefined}
            onClick={() => p.navigate(id)}
          >
            <Icon name={icon} />
            <span>{label}</span>
            {id === 'inbox' && p.unread > 0 && (
              <small className="unread-count" aria-label={p.unread + ' 条未读'}>
                {p.unread}
              </small>
            )}
            {id === 'board' && <small className="task-count">{active.length}</small>}
          </button>
        ))}
        {p.dagTitle && (
          <div className="nav-item current-dag" aria-current="page" title={p.dagTitle}>
            <Icon name="dag" />
            <span>编排画布</span>
          </div>
        )}
      </nav>
      <div className="sidebar-sections">
        <section className="project-spaces">
          <h2>项目空间</h2>
          {p.projects.map((project) => (
            <button
              key={project.dir}
              title={project.dir}
              aria-pressed={p.project === project.dir}
              onClick={() => p.filterProject(p.project === project.dir ? '' : project.dir)}
            >
              <i className="project-dot" />
              <span>{project.name}</span>
              <small>{active.filter((t) => t.project_dir === project.dir).length}</small>
            </button>
          ))}
          {!p.projects.length && <small>暂无项目</small>}
        </section>
        <section className="online-nodes">
          <h2>在线节点</h2>
          {p.nodes.map((node) => {
            const running = active.filter((t) => t.node_id === node.id && t.status === 'in_progress').length
            const blocked = active.filter((t) => t.node_id === node.id && t.status === 'blocked').length
            const workload =
              [running && running + ' 运行', blocked && blocked + ' 阻塞'].filter(Boolean).join(' · ') || '空闲'
            return (
              <div key={node.id} title={node.label + ' · ' + workload}>
                <i className="live-dot" />
                <span>{node.label}</span>
                <small>{workload}</small>
              </div>
            )
          })}
          {!p.nodes.length && <small>暂无在线节点</small>}
        </section>
      </div>
      <footer className="sidebar-foot">
        <span className="connection" title={connection}>
          <i className={'live-dot' + (p.online ? '' : ' pending')} />
          <span>{connection}</span>
        </span>
        <IconButton
          name={p.dark ? 'sun' : 'moon'}
          label={p.dark ? '切换浅色模式' : '切换深色模式'}
          onClick={p.theme}
        />
        {p.collapsed && <IconButton name="expand" label={collapseLabel} onClick={p.toggle} />}
        <IconButton name="logout" label="退出" onClick={p.logout} />
      </footer>
    </aside>
  )
}

export function TaskSearch({
  tasks,
  open,
  close,
}: {
  tasks: Task[]
  open: (id: string) => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const matches = tasks.filter((t) =>
    [t.title, t.project_dir, t.agent, t.model, t.node_id]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  )
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog
      className="task-search"
      ref={dialog}
      aria-label="搜索任务"
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <div>
        <header>
          <Icon name="search" />
          <input
            autoFocus
            type="search"
            aria-label="搜索任务、节点或模型"
            placeholder="搜索任务、节点或模型…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && matches[0]) open(matches[0].id)
            }}
          />
          <IconButton name="close" label="关闭搜索" onClick={close} />
        </header>
        <div className="search-results">
          {matches.map((t) => (
            <button key={t.id} onClick={() => open(t.id)}>
              <span>{t.title}</span>
              <small>{labels[t.status]}</small>
            </button>
          ))}
          {!matches.length && <p>没有匹配的任务</p>}
        </div>
      </div>
    </dialog>
  )
}
