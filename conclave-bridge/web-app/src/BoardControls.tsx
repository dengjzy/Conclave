import { useEffect, useRef, useState } from 'react'
import { Icon } from './Icons'
import { labels, statuses, type Catalog, type Filters } from './workbench'
import type { ProjectSpace } from './Navigation'

interface Props {
  filters: Filters
  change: (filters: Filters) => void
  projects: ProjectSpace[]
  nodes: Catalog['nodes']
  hideEmpty: boolean
  toggleEmpty: () => void
  list: boolean
}
export function BoardFilters({ filters, change, projects, nodes, hideEmpty, toggleEmpty, list }: Props) {
  const [expanded, expand] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!expanded) return
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) expand(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        expand(false)
        root.current?.querySelector('button')?.focus()
      }
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', key)
    }
  }, [expanded])
  function field(key: keyof Filters, name: string, options: { value: string; label: string }[]) {
    return (
      <label className="filter-chip" data-active={Boolean(filters[key])}>
        <select
          aria-label={'筛选' + name}
          value={filters[key]}
          onChange={(e) => change({ ...filters, [key]: e.target.value })}
        >
          <option value="">{name}</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <Icon name="chevronDown" size={12} />
      </label>
    )
  }
  return (
    <div className="board-filters" ref={root}>
      <button
        className="filter-trigger"
        aria-expanded={expanded}
        aria-label="看板筛选"
        onClick={() => expand(!expanded)}
      >
        <Icon name="filter" />
        筛选
      </button>
      <div className="filter-fields" data-open={expanded}>
        {field(
          'project',
          '项目',
          projects.map((p) => ({ value: p.dir, label: p.name })),
        )}
        {field(
          'node',
          '节点',
          nodes.map((n) => ({ value: n.id, label: n.label })),
        )}
        {field(
          'status',
          '状态',
          statuses.map((s) => ({ value: s, label: labels[s] })),
        )}
        {field('priority', '优先级', [
          { value: 'high', label: '高优先级' },
          { value: 'medium', label: '中优先级' },
          { value: 'low', label: '低优先级' },
        ])}
        {!list && (
          <button className="empty-toggle" aria-pressed={hideEmpty} onClick={toggleEmpty}>
            隐藏空列
          </button>
        )}
      </div>
    </div>
  )
}

export function BoardViews({ list, change }: { list: boolean; change: (v: boolean) => void }) {
  return (
    <div className="segmented view-switch" role="group" aria-label="看板显示方式">
      <button aria-label="看板视图" title="看板视图" aria-pressed={!list} onClick={() => change(false)}>
        <Icon name="board" />
        <span>看板</span>
      </button>
      <button aria-label="列表视图" title="列表视图" aria-pressed={list} onClick={() => change(true)}>
        <Icon name="list" />
        <span>列表</span>
      </button>
    </div>
  )
}
