import { describe, expect, it } from 'vitest'
import { filterTasks, nextSelection, type Task } from './workbench'
describe('Inbox selection', () => {
  it('stays within the displayed page as events arrive or are archived', () => {
    expect(nextSelection(0, 1, -1)).toBe(0)
    expect(nextSelection(3, 2, 1)).toBe(2)
    expect(nextSelection(3, 1, -1)).toBe(0)
  })
})
it('keeps archived tasks accessible through the combined filters', () => {
  const tasks: Task[] = ['todo', 'archived'].map((_, i) => ({
    id: String(i),
    title: 'One',
    status: i ? 'archived' : 'todo',
    description: '',
    priority: 'high',
    project_id: null,
    project_dir: '/repo',
    node_id: 'local',
    agent: null,
    model: null,
    effort: null,
    branch: null,
    use_worktree: null,
    line_id: null,
    summary_path: null,
    last_commit: null,
    error: null,
    permission_mode: 'ask',
  }))
  const filters = { status: '', priority: 'high', node: 'local', project: '/repo' }
  expect(filterTasks(tasks, filters).map((t) => t.id)).toEqual(['0'])
  expect(filterTasks(tasks, { ...filters, status: 'archived' }).map((t) => t.id)).toEqual(['1'])
  expect(filterTasks(tasks, { ...filters, node: 'offline' })).toEqual([])
})
