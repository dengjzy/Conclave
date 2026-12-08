import { expect, it, vi } from 'vitest'
import { Environment, ScheduledRun } from '@conclave/protocol'
import { beginRender, control, controls, dispatch } from '../../test/workbench-events'
import { chat, id, node, render, seedSpace, space, wire } from '../../test/workbench-fixture'
import { useConfirmDialog } from '../confirm-dialog'
import { useCore } from '../core-store'
import { usePreferences } from '../preferences'
import { ConversationList } from './ConversationList'
import { NodesHubView } from './NodesHubView'
import { SchedulesPanel } from './SchedulesPanel'
import { SettingsPage } from './SettingsPage'

function settingsView() {
  beginRender()
  return render(SettingsPage, {})
}

it('finds Schedules in Settings search only on capable Cores', () => {
  useCore.setState({ settingsSection: 'shortcuts' })
  settingsView()
  dispatch(control('input', 'type', 'search'), 'onChange', { target: { value: '定时发送与续跑' } })
  expect(settingsView()).not.toContain('data-testid="settings-schedules"')
  wire(['schedules'])
  expect(settingsView()).toContain('data-testid="settings-schedules"')
  expect(settingsView()).toContain('data-section="schedules"')
})

it('requests browser permission immediately when enabled and reports blocked delivery', async () => {
  const requestPermission = vi.fn(async () => 'denied')
  vi.stubGlobal('Notification', { permission: 'default', requestPermission })
  try {
    usePreferences.setState({ notifications: false })
    useCore.setState({ settingsSection: 'notifications' })
    expect(settingsView()).not.toContain('Notifications are blocked')
    dispatch(control('input', 'role', 'switch'), 'onChange', { target: { checked: true } })
    expect(requestPermission).toHaveBeenCalledOnce()
    expect(usePreferences.getState().notifications).toBe(true)
    await vi.waitFor(() => expect(settingsView()).toContain('Notifications are blocked'))
  } finally { vi.stubGlobal('Notification', undefined) }
})

it('reports keep-awake failures in both the run preferences and the schedule queue', () => {
  wire(['keep-awake', 'schedules'])
  useCore.setState({ settingsSection: 'run', awake: { mode: 'auto', supported: false, active: false, workingAgents: 0, problem: null } })
  expect(settingsView()).toContain('Keep awake is unavailable on this host')
  useCore.setState({ settingsSection: 'schedules', awake: { mode: 'auto', supported: true, active: false, workingAgents: 0, problem: 'Host wake service failed' } })
  expect(settingsView()).toContain('Host wake service failed')
})

function schedule(title: string, target: ScheduledRun['target'], status: ScheduledRun['status'] = 'waiting') {
  return ScheduledRun.parse({ id: crypto.randomUUID(), target, title, agent: 'claude', status,
    notBefore: null, resetsAt: null, conversationId: null, attempts: 0, error: null, createdAt: 1, settledAt: null })
}

it('renders missing targets as text and old task and routine entries only as history', () => {
  seedSpace()
  const runs = [
    schedule('Present target', { kind: 'conversation', conversationId: chat.id, text: 'Hello' }),
    schedule('Missing target', { kind: 'conversation', conversationId: id(42), text: 'Hello' }),
    schedule('Old task', { kind: 'task', taskId: 'task' }),
    schedule('Old routine', { kind: 'routine', routineId: id(41) })
  ]
  useCore.setState({ schedules: runs })
  const html = render(SchedulesPanel, {})
  expect(html).toContain('<span class="schedule-title">Missing target</span>')
  expect(html).toContain('Waiting · 2')
  expect(html.match(/Legacy record \(no longer runs\)/g)).toHaveLength(2)
  expect(html).toContain('Raise queue priority')
  expect(controls().filter(({ type, props }) => type === 'button' && props.className === 'schedule-title').map(({ props }) => props.children)).toEqual(['Present target'])
})

it('shows a schedule-list error instead of an empty queue and confirms any clearing first', async () => {
  const client = wire(['schedules'])
  useCore.setState({ schedulesError: true })
  const failed = render(SchedulesPanel, {})
  expect(failed).toContain('Could not load scheduled sends or auto-resumes')
  expect(failed).not.toContain('No waiting scheduled sends')
  useCore.setState({ schedulesError: false, schedules: [schedule('Old run', { kind: 'conversation', conversationId: chat.id, text: 'Hello' }, 'started')] })
  beginRender()
  render(SchedulesPanel, {})
  const clear = control('button', 'className', 'link-button')
  dispatch(clear, 'onClick')
  expect(useConfirmDialog.getState().current?.message).toContain('all settled schedule history on this Core')
  expect(client.sent).toHaveLength(0)
  useConfirmDialog.getState().current?.answer(false)
  await Promise.resolve()
  expect(client.sent).toHaveLength(0)
  dispatch(clear, 'onClick')
  useConfirmDialog.getState().current?.answer(true)
  await vi.waitFor(() => expect(client.sent).toContainEqual(expect.objectContaining({ method: 'schedules.clear', params: {} })))
})

it('offers project configuration in both sidebar layouts only for local projects on capable Cores', () => {
  seedSpace()
  useCore.setState({ spaces: [{ ...space, projects: [{ nodeId: 'local', path: '/repo' }, { nodeId: node.id, path: '/peer' }] }] })
  const sidebar = () => {
    beginRender()
    return render(ConversationList, {})
  }
  expect(sidebar()).not.toContain('Project configuration')
  wire(['project-config-edit'])
  expect(sidebar()).toContain('sidebar-project-action" aria-label="Project configuration"')
  expect(sidebar().match(/aria-label="Project configuration"/g)).toHaveLength(1)
  usePreferences.setState({ conversationGroup: 'project' })
  expect(sidebar()).toContain('conversation-group-project-action" aria-label="Project configuration"')
  expect(sidebar().match(/aria-label="Project configuration"/g)).toHaveLength(1)
  dispatch(control('button', 'aria-label', 'Project configuration'), 'onClick')
  expect(sidebar()).toContain('/repo/.conclave/project.json')
})

it('shows missing local Git and only labels an actual install command as a command', () => {
  useCore.setState({ selectedNodeId: 'local', nodes: [{ ...node, id: 'local', allowedSpaces: null }], environment: Environment.parse({
    checkedAt: 1, searchPath: [], checks: [{ tool: 'git', status: 'missing', version: null, path: null, signedIn: null }]
  }) })
  const html = render(NodesHubView, {})
  expect(html).toContain('Git · Not installed · Needed when using Git worktrees')
  expect(html).toContain('aria-label="Copy"')
  expect(html).not.toContain('Copy command')
})
