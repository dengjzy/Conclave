import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SPACE_ID, GENERAL_TEMPLATE_ID, PluginInfo } from '@conclave/protocol'
import { ConversationStore } from './conversation-store'
import { TaskStore } from './task-store'
import { BUILTIN_GENERAL_TEMPLATE, WorkbenchStore } from './workbench-store'

describe('WorkbenchStore', () => {
  let dir: string
  let dbFile: string
  let taskStore: TaskStore
  let conversationStore: ConversationStore
  let store: WorkbenchStore

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'conclave-workbench-store-'))
    dbFile = path.join(dir, 'conclave.db')
    taskStore = new TaskStore(dbFile, () => 1_000)
    conversationStore = new ConversationStore(dbFile, () => 1_000)
    store = new WorkbenchStore(dbFile, () => 2_000)
  })

  afterEach(() => {
    store.close()
    conversationStore.close()
    taskStore.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('persists per-space opt-ins and qualifies matching action IDs from separate packages', () => {
    const plugins = ['studio.audio', 'research.audio'].map((id) => PluginInfo.parse({
      id, version: '1.0.0', enabled: true, sources: [], versions: ['1.0.0'],
      origin: { kind: 'bundled' }, problem: null,
      workbenchExtension: {
        name: 'Transcription',
        workflows: [{ id: 'review', name: 'Review notes', promptTemplate: 'Review {{title}}' }],
        capabilityActions: [{ id: 'record', title: 'Record', capability: 'audio.transcribe.v1' }]
      }
    }))
    store.setPluginProvider(() => plugins)
    expect(store.list().extensions).toHaveLength(2)
    const ids = plugins.map((p) => p.id)
    const selected = store.save({ name: 'Editorial', extensionIds: ids })
    const other = store.save({ name: 'Research' })
    expect(store.templateFor(other).capabilityActions ?? []).toEqual([])
    expect(store.templateFor(other).workflows).toEqual(BUILTIN_GENERAL_TEMPLATE.workflows)
    expect(store.templateFor(selected).workflows.map((preset) => preset.id)).toEqual([
      ...BUILTIN_GENERAL_TEMPLATE.workflows.map((preset) => preset.id), 'studio.audio:review', 'research.audio:review'
    ])
    expect(store.templateFor(selected).capabilityActions?.map((a) => a.id)).toEqual(['studio.audio:record', 'research.audio:record'])
    expect(() => store.save({ name: 'Unknown', extensionIds: ['unknown.audio'] })).toThrow('workbench-extension-unavailable')
    store.close()
    store = new WorkbenchStore(dbFile)
    store.setPluginProvider(() => [])
    const renamed = store.save({ id: selected.id, name: 'News desk' })
    expect(renamed.extensionIds).toEqual(ids)
    expect(store.templateFor(renamed).capabilityActions ?? []).toEqual([])
    store.setPluginProvider(() => plugins)
    expect(store.templateFor(renamed).capabilityActions).toHaveLength(2)
    const detached = store.save({ id: selected.id, name: renamed.name, extensionIds: [] })
    expect(store.templateFor(detached).capabilityActions ?? []).toEqual([])
  })

  it('seeds the default general space and built-in general template automatically', () => {
    const { spaces, templates } = store.list()
    expect(spaces).toHaveLength(1)
    expect(spaces[0]).toMatchObject({
      id: DEFAULT_SPACE_ID,
      name: '通用工作台',
      templateId: GENERAL_TEMPLATE_ID,
      defaultAgent: null,
      agentAccounts: {},
      modelProvider: null,
      sourceBindings: null,
      projectPaths: [],
      mcpServers: null,
      privacyBadgeOnly: false
    })
    expect(templates).toHaveLength(1)
    expect(templates[0]).toMatchObject({
      templateId: GENERAL_TEMPLATE_ID,
      builtin: true,
      pluginId: null
    })
  })

  it('creates, updates, reorders, and resolves 6-way isolated defaults per space and agent', () => {
    const workSpace = store.save({
      name: 'Engineering Firmware',
      templateId: GENERAL_TEMPLATE_ID,
      defaultAgent: 'antigravity',
      agentAccounts: { antigravity: 'work-corp', codex: 'work-codex' },
      modelProvider: 'internal-gateway',
      sourceBindings: ['github', 'gitlab/default'],
      projectPaths: ['/work/fw-core', '/work/servo-tools'],
      mcpServers: ['servo-mcp'],
      privacyBadgeOnly: true
    })

    const mediaSpace = store.save({
      name: 'Media Studio',
      templateId: 'media.studio',
      defaultAgent: 'claude',
      agentAccounts: { antigravity: 'personal-agy', claude: 'personal-claude' },
      sourceBindings: [],
      projectPaths: ['/personal/videos'],
      mcpServers: null,
      privacyBadgeOnly: false
    })

    expect(workSpace.id).toBe('engineering-firmware')
    expect(mediaSpace.id).toBe('media-studio')

    expect(store.defaultsFor(workSpace.id)).toEqual({
      spaceId: 'engineering-firmware',
      spaceName: 'Engineering Firmware',
      templateId: GENERAL_TEMPLATE_ID,
      defaultAgent: 'antigravity',
      preferredAccount: 'work-corp',
      modelProvider: 'internal-gateway',
      mcpServers: ['servo-mcp'],
      projectPaths: ['/work/fw-core', '/work/servo-tools']
    })

    expect(store.defaultsFor(workSpace.id, 'codex').preferredAccount).toBe('work-codex')
    expect(store.defaultsFor(mediaSpace.id, 'antigravity').preferredAccount).toBe('personal-agy')

    store.reorder([mediaSpace.id, workSpace.id, DEFAULT_SPACE_ID])
    expect(store.listSpaces().map((s) => s.id)).toEqual([mediaSpace.id, workSpace.id, DEFAULT_SPACE_ID])

    const updated = store.save({
      id: workSpace.id,
      name: 'Core Firmware',
      privacyBadgeOnly: false
    })
    expect(updated.name).toBe('Core Firmware')
    expect(updated.privacyBadgeOnly).toBe(false)
    expect(updated.agentAccounts).toEqual({ antigravity: 'work-corp', codex: 'work-codex' })
  })

  it('merges enabled plugin workbench templates and skips disabled ones', () => {
    const mockPlugins: PluginInfo[] = [
      {
        id: 'studio.video',
        version: '1.0.0',
        enabled: true,
        versions: ['1.0.0'],
        origin: { kind: 'git', url: 'https://github.com/example/video-plugin.git' },
        problem: null,
        sources: [],
        workbench: {
          templateId: 'studio.video.flow',
          name: '视频创作工作台',
          nameEn: 'Video Studio',
          description: '灵感收集、脚本拆解与多平台分发',
          defaultTarget: 'directory',
          fields: [{ key: 'hook', label: '开场钩子', type: 'text', required: false }],
          urlMatchers: [],
          workflows: [],
          publishers: [],
          skillPaths: []
        }
      },
      {
        id: 'studio.disabled',
        version: '1.0.0',
        enabled: false,
        versions: ['1.0.0'],
        origin: { kind: 'local', path: '/tmp/disabled' },
        problem: null,
        sources: [],
        workbench: {
          templateId: 'studio.disabled.flow',
          name: '已禁用模具',
          description: '',
          defaultTarget: 'none',
          fields: [],
          urlMatchers: [],
          workflows: [],
          publishers: [],
          skillPaths: []
        }
      }
    ]
    store.setPluginProvider(() => mockPlugins)
    const templates = store.templates()
    expect(templates.map((t) => t.templateId)).toEqual([GENERAL_TEMPLATE_ID, 'studio.video.flow'])
    expect(templates[1]).toMatchObject({
      pluginId: 'studio.video',
      builtin: false,
      defaultTarget: 'directory'
    })
  })

  it('refuses deleting default space and reassigns tasks and conversations on custom space deletion', () => {
    expect(() => store.delete(DEFAULT_SPACE_ID)).toThrow(/cannot be deleted/i)

    const sideSpace = store.save({ name: 'Side Project' })
    const task = taskStore.create('Draft episode script')
    taskStore.update(task.id, { spaceId: sideSpace.id })

    const conv = conversationStore.create('claude', '/personal/side', ['/personal/side'])
    conversationStore.setSpace(conv.id, sideSpace.id)

    expect(taskStore.get(task.id)?.spaceId).toBe(sideSpace.id)
    expect(conversationStore.get(conv.id)?.spaceId).toBe(sideSpace.id)

    store.delete(sideSpace.id)

    expect(store.getSpace(sideSpace.id)).toBeNull()
    expect(taskStore.get(task.id)?.spaceId).toBe(DEFAULT_SPACE_ID)
    expect(conversationStore.get(conv.id)?.spaceId).toBe(DEFAULT_SPACE_ID)
  })
})
