export const statuses = [
  'backlog',
  'todo',
  'blocked',
  'in_progress',
  'in_review',
  'done',
  'archived',
] as const
export type Status = (typeof statuses)[number]
export const labels: Record<Status, string> = {
  backlog: 'Backlog',
  todo: 'Todo',
  blocked: 'Blocked',
  in_progress: 'In progress',
  in_review: 'In review',
  done: 'Done',
  archived: 'Archived',
}
export interface Task {
  id: string
  title: string
  description: string
  status: Status
  priority: string
  project_dir: string
  project_id: string | null
  node_id: string
  agent: string | null
  model: string | null
  effort: string | null
  branch: string | null
  use_worktree: number | null
  line_id: string | null
  summary_path: string | null
  last_commit: string | null
  error: string | null
  permission_mode: string
}
export interface Catalog {
  workspaceRoots: string[]
  conclaveUrl: string
  nodes: { id: string; label: string }[]
  agents: { id: string; label: string; nodeId: string }[]
}
export interface Run {
  id: string
  line_id: string
  status: string
  role: string
  node_id: string
  agent: string
  model: string
  started_at: string
  commit_from: string | null
  commit_to: string | null
  usage_json: string | null
}
export type InboxView = 'inbox' | 'snoozed' | 'archived'
export interface InboxEvent {
  id: string
  state: InboxView
  kind: string
  task_id: string | null
  run_id: string | null
  title: string
  payload_json: string
  is_read: number
  created_at: string
  snooze_until: number | null
}
export interface Filters {
  project: string
  node: string
  status: string
  priority: string
}
export function filterTasks(tasks: Task[], filters: Filters) {
  return tasks.filter(
    (t) =>
      (filters.status ? t.status === filters.status : t.status !== 'archived') &&
      (!filters.project || t.project_dir === filters.project) &&
      (!filters.node || t.node_id === filters.node) &&
      (!filters.priority || t.priority === filters.priority),
  )
}
export function nextSelection(length: number, current: number, delta: number) {
  return Math.max(0, Math.min(length - 1, current + delta))
}
export interface UI {
  act: (operation: () => Promise<void>) => void
  refresh: () => void
  undo: (message: string, revert: () => Promise<void>) => void
}
