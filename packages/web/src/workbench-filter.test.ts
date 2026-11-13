import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import {
  Conversation,
  createRpcClient,
  DEFAULT_SPACE_ID,
  GENERAL_TEMPLATE_ID,
  Task,
  WorkbenchSpace,
  type RpcConnection
} from '@conclave/protocol'
import { switchSpace, useCore } from './core-store'
import { AgendaDigestView } from './components/AgendaDigestView'
import { AgendaTriagePanel } from './components/AgendaTriagePanel'
import { PluginSettings } from './components/PluginSettings'
import { setAgendaChannel, TaskBoard } from './components/TaskBoard'
import { WorkbenchSwitcher } from './components/WorkbenchSwitcher'
import {
  activeBoardTasks,
  archivedTasksForSpace,
  computeSpaceBadges,
  detectOmnibarUrl,
  FALLBACK_GENERAL_TEMPLATE,
  filterConversationsForSpace,
  filterSourcesForSpace,
  resolveActiveSpace,
  triageTasksForSpace
} from './workbench-filter'

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  const makeHook = <T>(initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign(
      (selector?: (state: T) => unknown) => (selector ? selector(store.getState()) : store.getState()),
      store
    )
  }
  return {
    ...zustand,
    create: <T>(initializer?: StateCreator<T>) =>
      initializer ? makeHook(initializer) : (next: StateCreator<T>) => makeHook(next)
  }
})

const now = Date.UTC(2026, 10, 13, 8, 0, 0)

function makeSpace(overrides: Partial<WorkbenchSpace> & { id: string; name: string }): WorkbenchSpace {
  return WorkbenchSpace.parse({
    templateId: GENERAL_TEMPLATE_ID,
    icon: 'layers',
    color: null,
    defaultAgent: null,
    agentAccounts: {},
    modelProvider: null,
    sourceBindings: [],
    projectPaths: [],
    mcpServers: null,
    privacyBadgeOnly: false,
    createdAt: now,
    updatedAt: now,
    ...overrides
  })
}

function makeTask(overrides: Partial<Task> & { id: string; title: string }): Task {
  return Task.parse({
    details: '',
    status: 'pending',
    agent: 'codex',
    repos: [],
    dependsOn: [],
    createdAt: now,
    updatedAt: now,
    ...overrides
  })
}

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  setAgendaChannel('all')
  switchSpace(DEFAULT_SPACE_ID)
})

describe('Multi-workbench space filtering, omnibar detection, privacy badges, and views', () => {
  it('isolates board tasks, triage pool, archived tasks, and conversations strictly by spaceId', () => {
    const workBoard = makeTask({ id: 't-work', title: 'Fix SPI clock divider', spaceId: 'work' })
    const workTriage = makeTask({ id: 't-triage', title: 'Investigate power rail noise', spaceId: 'work', triage: true })
    const workArchived = makeTask({
      id: 't-arch',
      title: 'Ship v0.2 release',
      spaceId: 'work',
      status: 'done',
      completedAt: now,
      archivedAt: now
    })
    const sideBoard = makeTask({ id: 't-side', title: 'Edit Vite 6 tutorial video', spaceId: 'side' })
    const legacyDefault = makeTask({ id: 't-legacy', title: 'Legacy item without spaceId' })

    const list = [workBoard, workTriage, workArchived, sideBoard, legacyDefault]

    expect(activeBoardTasks(list, 'work').map((t) => t.id)).toEqual(['t-work'])
    expect(triageTasksForSpace(list, 'work').map((t) => t.id)).toEqual(['t-triage'])
    expect(archivedTasksForSpace(list, 'work').map((t) => t.id)).toEqual(['t-arch'])
    expect(activeBoardTasks(list, 'side').map((t) => t.id)).toEqual(['t-side'])
    expect(activeBoardTasks(list, DEFAULT_SPACE_ID).map((t) => t.id)).toEqual(['t-legacy'])

    const convWork = Conversation.parse({
      id: '11111111-1111-4111-8111-111111111111',
      title: 'Work session',
      titleLocked: false,
      agent: 'antigravity',
      spaceId: 'work',
      workspacePath: '/work/fw',
      projectPaths: ['/work/fw'],
      managedWorkspace: false,
      sessionId: null,
      createdAt: now,
      updatedAt: now
    })
    const convSide = Conversation.parse({
      id: '22222222-2222-4222-8222-222222222222',
      title: 'Side session',
      titleLocked: false,
      agent: 'claude',
      spaceId: 'side',
      workspacePath: '/side/video',
      projectPaths: ['/side/video'],
      managedWorkspace: false,
      sessionId: null,
      createdAt: now,
      updatedAt: now
    })
    const convMap = { [convWork.id]: convWork, [convSide.id]: convSide }
    expect(Object.keys(filterConversationsForSpace(convMap, 'work'))).toEqual([convWork.id])
    expect(Object.keys(filterConversationsForSpace(convMap, 'side'))).toEqual([convSide.id])
  })

  it('detects standalone HTTP(S) links in the quick-entry omnibar and ignores prose', () => {
    expect(detectOmnibarUrl('  https://github.com/vitejs/vite/issues/18000  ')).toBe(
      'https://github.com/vitejs/vite/issues/18000'
    )
    expect(detectOmnibarUrl('Check https://github.com/vitejs/vite/issues/18000 please')).toBeNull()
    expect(detectOmnibarUrl('Implement multi-workbench switcher')).toBeNull()
  })

  it('hides sample titles when privacyBadgeOnly is enabled while keeping numeric counts', () => {
    const spaces = [
      makeSpace({ id: 'work', name: '主业研发', privacyBadgeOnly: false }),
      makeSpace({ id: 'side', name: '副业自媒体', privacyBadgeOnly: true })
    ]
    const tasks = {
      a: makeTask({ id: 'a', title: 'Visible work review', spaceId: 'work', status: 'review' }),
      b: makeTask({ id: 'b', title: 'Secret side hustle script', spaceId: 'side', status: 'review' }),
      c: makeTask({ id: 'c', title: 'Side running', spaceId: 'side', status: 'running' })
    }

    const badges = computeSpaceBadges(spaces, tasks, {})
    expect(badges.work?.attentionCount).toBe(1)
    expect(badges.work?.sampleTitles).toEqual(['Visible work review'])
    expect(badges.side?.attentionCount).toBe(1)
    expect(badges.side?.runningCount).toBe(1)
    expect(badges.side?.sampleTitles).toEqual([])
    expect(resolveActiveSpace(spaces, 'missing').id).toBe('work')
  })

  it('renders WorkbenchSwitcher, Triage & Archive tabs on TaskBoard, and Git repository option in PluginSettings', () => {
    const client = createRpcClient(() => {})
    const rpc: RpcConnection = {
      ...client,
      features: ['plugins', 'git-plugins', 'workbenches', 'task-archive', 'source-resolve-url'],
      close: () => {},
      closed: new Promise(() => {})
    }
    const defaultSpace = makeSpace({ id: DEFAULT_SPACE_ID, name: '通用工作台' })
    const sideSpace = makeSpace({ id: 'creator', name: '内容副业', privacyBadgeOnly: true })
    const triageItem = makeTask({ id: 'idea-1', title: 'Explore WebGPU compute shaders', triage: true })
    const doneItem = makeTask({
      id: 'done-1',
      title: 'Ship multi-workbench spaces',
      status: 'done',
      completedAt: now,
      archivedAt: now,
      resolutionSummary: '6-way isolation landed cleanly.'
    })

    useCore.setState({
      connection: 'connected',
      rpc,
      spaces: [defaultSpace, sideSpace],
      templates: [FALLBACK_GENERAL_TEMPLATE],
      tasks: { [triageItem.id]: triageItem, [doneItem.id]: doneItem },
      sources: []
    })

    const switcherHtml = renderToStaticMarkup(createElement(WorkbenchSwitcher))
    expect(switcherHtml).toContain('通用工作台')

    const boardHtml = renderToStaticMarkup(createElement(TaskBoard))
    expect(boardHtml).toContain('点子池')
    expect(boardHtml).toContain('归档与月报')

    const triageHtml = renderToStaticMarkup(
      createElement(AgendaTriagePanel, { items: [triageItem], triageLabel: '点子池' })
    )
    expect(triageHtml).toContain('Explore WebGPU compute shaders')
    expect(triageHtml).toContain('立项推进')

    const digestHtml = renderToStaticMarkup(createElement(AgendaDigestView))
    expect(digestHtml).toContain('复制 Markdown 台账')
    expect(digestHtml).toContain('AI 提炼本月月报')
    expect(digestHtml).toContain('Ship multi-workbench spaces')

    const pluginHtml = renderToStaticMarkup(createElement(PluginSettings))
    expect(pluginHtml).toContain('Git 仓库')
  })

  it('distinguishes global sourceBindings (null), zero external trackers ([]), specific channels, and non-inbox URL extractors', () => {
    const sampleSources = [
      { provider: 'github', name: 'GitHub', settings: [], instances: [] },
      { provider: 'gitlab', name: 'GitLab', settings: [], instances: [] },
      { provider: 'jira', name: 'Jira', settings: [], instances: [] },
      { provider: 'link-extractor', name: 'Link Extractor', inbox: false, settings: [], instances: [] }
    ]

    const generalSpace = makeSpace({ id: DEFAULT_SPACE_ID, name: '通用工作台', sourceBindings: null })
    const creatorSpace = makeSpace({ id: 'creator', name: '自媒体创作台', sourceBindings: [] })
    const firmwareSpace = makeSpace({ id: 'fw', name: '固件研发台', sourceBindings: ['gitlab'] })

    expect(filterSourcesForSpace(sampleSources, generalSpace)?.map((s) => s.provider)).toEqual([
      'github',
      'gitlab',
      'jira'
    ])
    expect(filterSourcesForSpace(sampleSources, creatorSpace)).toEqual([])
    expect(filterSourcesForSpace(sampleSources, firmwareSpace)?.map((s) => s.provider)).toEqual(['gitlab'])
  })
})
