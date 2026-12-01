import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { createRpcClient, Task, WorkbenchTemplate, type RpcConnection, type SourceDescriptor, type SourceInbox, type SourceIssue } from '@conclave/protocol'
import { switchSpace, useCore } from '../core-store'
import { setLocale } from '../i18n'
import { usePreferences } from '../preferences'
import { FALLBACK_DEFAULT_SPACE, FALLBACK_GENERAL_TEMPLATE } from '../workbench-filter'
import { buildTurnStops, ChatTurnRail } from './ChatTurnRail'
import { conversationSessionId } from './ConversationActions'
import { PluginSettings } from './PluginSettings'
import { SidebarTasks } from './SidebarTasks'
import { setAgendaChannel, TaskBoard } from './TaskBoard'

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return {
    ...zustand,
    create: <T>() => (initializer: StateCreator<T>) => {
      const store = zustand.create(initializer)
      return Object.assign(
        (selector?: (state: T) => unknown) => (selector ? selector(store.getState()) : store.getState()),
        store
      )
    }
  }
})

const now = Date.UTC(2026, 10, 12, 12, 0, 0)

function makeSource(provider: string, name: string, configured: boolean): SourceDescriptor {
  return {
    provider,
    name,
    settings: [
      { key: 'query', type: 'text', label: '筛选条件', required: true, default: 'involves:@me' }
    ],
    instances: [
      {
        instance: 'default',
        enabled: true,
        settings: { query: 'involves:@me' },
        credential: { configured, source: configured ? 'env' : null, account: null }
      }
    ]
  }
}

function makeIssue(key: string, type: 'Issue' | 'PR' | 'MR', title: string): SourceIssue {
  return {
    key,
    title,
    url: `https://example.com/${encodeURIComponent(key)}`,
    status: 'Open',
    statusCategory: 'todo',
    type,
    priority: 'P1',
    updatedAt: now,
    conversationId: null
  }
}

function makeInbox(provider: string, active: boolean, items: SourceIssue[]): SourceInbox {
  return {
    provider,
    instance: 'default',
    active,
    items,
    dismissed: [],
    refreshedAt: active ? now : null,
    refreshing: false,
    problem: null
  }
}

function connectWorkbench(): void {
  const client = createRpcClient(() => {})
  const rpc: RpcConnection = {
    ...client,
    features: ['plugins', 'source-investigate', 'source-resolve-url'],
    close: () => {},
    closed: new Promise(() => {})
  }
  const importedPr = Task.parse({
    id: 'gh-pr-task',
    title: 'Fix daemon socket reconnect',
    details: '',
    status: 'running',
    agent: 'codex',
    repos: [{ path: '/work/conclave', worktreePath: null, branch: 'feat/fix' }],
    dependsOn: [],
    source: {
      provider: 'github',
      instance: 'default',
      name: 'GitHub',
      key: 'acme/conclave#10',
      url: 'https://github.com/acme/conclave/pull/10'
    },
    createdAt: now,
    updatedAt: now
  })
  const localReview = Task.parse({
    id: 'local-1',
    title: 'Unify agenda navigation',
    details: '',
    status: 'review',
    awaitingInput: true,
    agent: 'claude',
    repos: [{ path: '/work/conclave', worktreePath: null, branch: null }],
    dependsOn: [],
    createdAt: now,
    updatedAt: now
  })

  useCore.setState({
    connection: 'connected',
    attentionSummaryMode: 'complete',
    rpc,
    tasks: { [importedPr.id]: importedPr, [localReview.id]: localReview },
    sources: [
      makeSource('github', 'GitHub', true),
      makeSource('gitlab', 'GitLab', true),
      makeSource('jira', 'Jira', false)
    ],
    inboxes: {
      'github/default': makeInbox('github', true, [
        makeIssue('acme/conclave#42', 'PR', 'Add GitLab MR channel'),
        makeIssue('acme/conclave#43', 'Issue', 'Support Jira Cloud v3')
      ]),
      'gitlab/default': makeInbox('gitlab', true, [
        makeIssue('platform/conclave!21', 'MR', 'Refine Agenda workbench')
      ]),
      'jira/default': makeInbox('jira', false, [])
    }
  })
}

beforeEach(() => {
  useCore.setState(useCore.getInitialState(), true)
  switchSpace('default')
  setAgendaChannel('all')
})

describe('unified Agenda workbench', () => {
  it('renders unified Agenda sidebar entry counting both attention items and synced remote items', () => {
    connectWorkbench()
    const html = renderToStaticMarkup(createElement(SidebarTasks))
    expect(html).toContain('>事项</span>')
    expect(html).not.toContain('>任务</span>')
    // 1 task in review + 2 GitHub items + 1 GitLab MR = 4
    expect(html).toContain('>4</span>')
  })

  it('renders all built-in channels, plugin slot, and remote banner on the Agenda board', () => {
    connectWorkbench()
    const html = renderToStaticMarkup(createElement(TaskBoard))
    expect(html).toContain('<h2>事项</h2>')
    expect(html).toContain('>全部</span>')
    expect(html).toContain('>本地事项</span>')
    expect(html).toContain('>GitHub</span>')
    expect(html).toContain('>GitLab</span>')
    expect(html).toContain('>Jira</span>')
    expect(html).not.toContain('>自我迭代</span>')
    expect(html).toContain('＋ 接入更多渠道')
    expect(html).toContain('远程渠道有 3 项待立项：')
    expect(html).toContain('GitHub · acme/conclave#10')
  })

  it('renders remote PR/Issue queue and tracked items together when a connected channel is selected', () => {
    connectWorkbench()
    setAgendaChannel('source:github')
    const html = renderToStaticMarkup(createElement(TaskBoard))
    expect(html).toContain('远程待立项 (2)')
    expect(html).toContain('>PR</span>')
    expect(html).toContain('acme/conclave#42')
    expect(html).toContain('>立项执行</button>')
    expect(html).toContain('>收入待办</button>')
    expect(html).toContain('>会话排查</button>')
    expect(html).toContain('已立项推进 (1)')
    expect(html).toContain('Fix daemon socket reconnect')
  })

  it('renders inline connection card when an unconfigured channel such as Jira is selected', () => {
    connectWorkbench()
    setAgendaChannel('source:jira')
    const html = renderToStaticMarkup(createElement(TaskBoard))
    expect(html).toContain('接入 Jira 事项流')
    expect(html).toContain('未连接')
    expect(html).toContain('>登录</button>')
    expect(html).toContain('拉取并分析')
  })

  it('opens the template view with localized fields and isolates channel and view choices by space', () => {
    const template = WorkbenchTemplate.parse({
      templateId: 'publishing',
      pluginId: 'publisher',
      builtin: false,
      name: '出版',
      defaultTarget: 'none',
      presentation: { home: 'editorial', itemsView: 'list', itemsLabel: '选题', itemsLabelEn: 'Story desk' },
      fields: [
        {
          key: 'stage', label: '环节', translations: { en: { label: 'Stage' } }, type: 'select',
          options: [{ value: 'copy_edit', label: '校对', translations: { en: { label: 'Copy editing' } } }]
        },
        { key: 'edition', label: 'Edition', type: 'text', default: 'Sunday' },
        { key: 'notes', label: 'Internal notes', type: 'textarea' }
      ]
    })
    const desk = { ...FALLBACK_DEFAULT_SPACE, id: 'newsroom', templateId: template.templateId }
    const story = Task.parse({
      id: 'story', title: 'Sunday feature', details: '', status: 'pending', spaceId: desk.id, agent: null, repos: [], dependsOn: [],
      customFields: { stage: 'copy_edit', legacyKey: 'retired field value' }, createdAt: now, updatedAt: now
    })
    useCore.setState({ templates: [FALLBACK_GENERAL_TEMPLATE, template], spaces: [FALLBACK_DEFAULT_SPACE, desk], tasks: { [story.id]: story } })
    const renderBoard = () => renderToStaticMarkup(createElement(TaskBoard))
    switchSpace(desk.id)
    setLocale('en')
    try {
      const html = renderBoard()
      expect(html).toContain('<h2>Story desk</h2>')
      expect(html).toContain('class="agenda-list-view"')
      expect(html).toContain('<dt>Stage</dt><dd title="Copy editing">Copy editing</dd>')
      expect(html).toContain('>Sunday</dd>')
      expect(html).not.toContain('Internal notes')
      expect(html).not.toContain('retired field value')
      setAgendaChannel('triage')
      switchSpace(FALLBACK_DEFAULT_SPACE.id)
      expect(renderBoard()).toContain('class="task-board-columns"')
      usePreferences.setState({ agendaViews: { default: { mode: 'list' }, [desk.id]: { mode: 'board', showAbandoned: true } } })
      expect(renderBoard()).toContain('class="agenda-list-view"')
      expect(renderBoard()).not.toContain('data-status="abandoned"')
      switchSpace(desk.id)
      expect(renderBoard()).toContain('class="input agenda-triage-input"')
      setAgendaChannel('all')
      const board = renderBoard()
      expect(board).toContain('class="task-board-columns"')
      expect(board).toContain('data-status="abandoned"')
      expect(board).toContain('>Copy editing</dd>')
    } finally {
      setLocale('zh-CN')
      usePreferences.setState({ agendaViews: {} })
    }
  })

  it('scopes Agenda channels cleanly inside custom workbench spaces', () => {
    connectWorkbench()
    useCore.setState({
      spaces: [
        {
          id: 'alos',
          name: 'ALOS 研发工作台',
          templateId: 'general.agenda',
          icon: 'cpu',
          color: null,
          defaultAgent: null,
          agentAccounts: {},
          modelProvider: null,
          projectPaths: [],
          sourceBindings: null,
          mcpServers: null,
          privacyBadgeOnly: false,
          createdAt: now,
          updatedAt: now
        }
      ]
    })
    switchSpace('alos')
    const html = renderToStaticMarkup(createElement(TaskBoard))
    expect(html).not.toContain('Unify agenda navigation')
    expect(html).not.toContain('>自我迭代</span>')
  })

  it('marks GitHub, GitLab, and Jira as built-in inside PluginSettings instead of uninstalled plugins', () => {
    connectWorkbench()
    const html = renderToStaticMarkup(createElement(PluginSettings))
    expect(html).toContain('内置事项渠道')
    expect(html).toContain('GitHub · GitLab · Jira（已内置）')
    expect(html).toContain('前往事项配置')
  })

  it('prefers underlying CLI providerSessionId for copying session ID and renders multi-turn rail stops', () => {
    expect(
      conversationSessionId({
        id: '11111111-1111-4111-8111-111111111111',
        providerSessionId: 'dfd164ec-2ebf-4623-8400-51e4627faaad'
      })
    ).toEqual({
      full: 'dfd164ec-2ebf-4623-8400-51e4627faaad',
      short: 'dfd164ec…'
    })
    expect(conversationSessionId({ id: '11111111-1111-4111-8111-111111111111' })).toEqual({
      full: '11111111-1111-4111-8111-111111111111',
      short: '11111111…'
    })

    const container = { current: null }
    const single = buildTurnStops([{ key: 'u1', prompt: 'Hello', reply: 'Hi', at: now }])
    expect(renderToStaticMarkup(createElement(ChatTurnRail, { turns: single, container, onJump: () => {} }))).toBe('')

    const turns = buildTurnStops([
      { key: 'u1', prompt: 'Inspect architecture', reply: 'Here is the overview', at: now },
      { key: 'u2', prompt: 'Update agenda channels', reply: 'Built-in GitHub, GitLab, and Jira are active', at: now }
    ])
    const railHtml = renderToStaticMarkup(createElement(ChatTurnRail, { turns, container, onJump: () => {} }))
    expect(railHtml).toContain('aria-label="对话轮次导航"')
    expect(railHtml).toContain('第 1 / 2 轮：Inspect architecture')
    expect(railHtml).toContain('第 2 / 2 轮：Update agenda channels')
  })
})
