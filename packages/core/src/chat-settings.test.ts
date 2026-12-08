import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_KINDS, ChatSettings } from '@conclave/protocol'
import { ChatSettingsStore } from './chat-settings'

const defaultConcurrency = Object.fromEntries(AGENT_KINDS.map((kind) => [kind, 6]))

describe('ChatSettingsStore', () => {
  let root: string
  let file: string
  let changes: ChatSettings[]

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'conclave-chat-settings-'))
    file = path.join(root, 'chat-settings.json')
    changes = []
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('suggests the next message and lets scheduled runs edit, unless the user changed that, and keeps it', async () => {
    const store = new ChatSettingsStore(file, (settings) => changes.push(settings))
    expect(await store.load()).toEqual({ promptSuggestions: true, titleNaming: 'first', titleModels: {}, unattendedMode: 'acceptEdits', maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, readHistory: false, autoArchiveDays: null, resetAnnouncements: true })

    await store.update({ promptSuggestions: false })
    await store.update({ unattendedMode: 'bypass' })
    expect(changes).toEqual([
      { promptSuggestions: false, titleNaming: 'first', titleModels: {}, unattendedMode: 'acceptEdits', maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, readHistory: false, autoArchiveDays: null, resetAnnouncements: true },
      { promptSuggestions: false, titleNaming: 'first', titleModels: {}, unattendedMode: 'bypass', maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, readHistory: false, autoArchiveDays: null, resetAnnouncements: true }
    ])

    const reopened = new ChatSettingsStore(file, () => {})
    expect(await reopened.load()).toEqual({ promptSuggestions: false, titleNaming: 'first', titleModels: {}, unattendedMode: 'bypass', maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, readHistory: false, autoArchiveDays: null, resetAnnouncements: true })
  })

  it('falls back to the default for a file it cannot read', async () => {
    writeFileSync(file, '{"promptSuggestions": "nope", "unattendedMode": "yolo"}')
    expect(await new ChatSettingsStore(file, () => {}).load()).toEqual({ promptSuggestions: true, titleNaming: 'first', titleModels: {}, unattendedMode: 'acceptEdits', maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, readHistory: false, autoArchiveDays: null, resetAnnouncements: true })
    writeFileSync(file, 'not json')
    expect(await new ChatSettingsStore(file, () => {}).load()).toEqual({ promptSuggestions: true, titleNaming: 'first', titleModels: {}, unattendedMode: 'acceptEdits', maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, readHistory: false, autoArchiveDays: null, resetAnnouncements: true })
  })

  it('keeps per-agent limits when another agent changes, and rejects invalid limits', async () => {
    const store = new ChatSettingsStore(file, () => {})
    await store.load()
    await store.update({ agentConcurrency: { claude: 2 } })
    expect(store.current().agentConcurrency).toEqual({ ...defaultConcurrency, claude: 2 })
    await store.update({ maxConcurrentAgents: 3 })
    expect(store.current().maxConcurrentAgents).toBe(3)
    expect(() => ChatSettings.parse({ promptSuggestions: true, maxConcurrentAgents: 0 })).toThrow()
  })

  it('archives nothing on its own until the user picks a number of days, and turns it off again', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).autoArchiveDays).toBeNull()
    await store.update({ autoArchiveDays: 30 })
    await store.update({ promptSuggestions: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).autoArchiveDays).toBe(30)
    await store.update({ autoArchiveDays: null })
    expect(store.current().autoArchiveDays).toBeNull()
    expect(() => ChatSettings.parse({ promptSuggestions: true, autoArchiveDays: 0 })).toThrow()
  })

  it('requires an explicit history opt-in and persists both choices', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).readHistory).toBe(false)
    await store.update({ readHistory: true })
    expect((await new ChatSettingsStore(file, () => {}).load()).readHistory).toBe(true)
    await store.update({ readHistory: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).readHistory).toBe(false)
  })

  it('keeps no wire log until the user turns it on', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).wireLog).toBe(false)
    await store.update({ wireLog: true })
    expect((await new ChatSettingsStore(file, () => {}).load()).wireLog).toBe(true)
  })

  it('defaults title naming to the first turn and persists the mode and lightweight models', async () => {
    const store = new ChatSettingsStore(file, (settings) => changes.push(settings))
    expect((await store.load()).titleNaming).toBe('first')
    for (const titleNaming of ['first', 'latest', 'off'] as const) {
      await store.update({ titleNaming, titleModels: { claude: 'haiku' } })
      expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ titleNaming, titleModels: { claude: 'haiku' } })
    }
    await store.update({ promptSuggestions: false })
    expect(store.current().titleModels).toEqual({ claude: 'haiku' })
    await store.update({ titleModels: {} })
    expect(store.current().titleModels).toEqual({})
    expect(() => ChatSettings.partial().parse({ titleNaming: 'sometimes' })).toThrow()
    writeFileSync(file, JSON.stringify({ titleNaming: 'invalid', promptSuggestions: false }))
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ titleNaming: 'first', promptSuggestions: false })
  })

  it('reads v18 settings with retired fields', async () => {
    writeFileSync(file, JSON.stringify({ knowledgeBase: { path: '/notes', write: true }, readHistory: false }))
    const settings = await new ChatSettingsStore(file, () => {}).load()
    expect(settings).not.toHaveProperty('knowledgeBase')
    expect(settings.readHistory).toBe(false)
  })

  it.each(['markdown', 'obsidian'])('removes stale %s settings on the next save', async (kind) => {
    writeFileSync(file, JSON.stringify({ knowledgeBase: { path: '/notes', write: true, kind }, resetAnnouncements: false }))
    const store = new ChatSettingsStore(file, (settings) => changes.push(settings))
    expect((await store.load()).resetAnnouncements).toBe(false)
    await store.update({ wireLog: true })
    expect(changes).toHaveLength(1)
    expect(changes[0]).not.toHaveProperty('knowledgeBase')
    expect(JSON.parse(readFileSync(file, 'utf8'))).not.toHaveProperty('knowledgeBase')
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ resetAnnouncements: false, wireLog: true })
  })

  it('updates reset announcements and history independently', async () => {
    const store = new ChatSettingsStore(file, () => {})
    await store.load()
    await store.update({ resetAnnouncements: false })
    expect(store.current().readHistory).toBe(false)
    await store.update({ readHistory: true })
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ readHistory: true, resetAnnouncements: false })
  })

  it('keeps both patches of overlapping updates, in memory and on disk', async () => {
    const store = new ChatSettingsStore(file, (settings) => changes.push(settings))
    await store.load()
    await Promise.all([store.update({ maxConcurrentAgents: 3 }), store.update({ agentConcurrency: { claude: 2 } })])
    expect(store.current()).toMatchObject({ maxConcurrentAgents: 3, agentConcurrency: { ...defaultConcurrency, claude: 2 } })
    expect(changes).toHaveLength(2)
    expect(changes.at(-1)).toMatchObject({ maxConcurrentAgents: 3, agentConcurrency: { ...defaultConcurrency, claude: 2 } })
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ maxConcurrentAgents: 3, agentConcurrency: { ...defaultConcurrency, claude: 2 } })
  })

  it('goes on after a failed write without keeping the patch or blocking the next update', async () => {
    const store = new ChatSettingsStore(file, (settings) => changes.push(settings))
    await store.load()
    // A directory where the file belongs makes the write fail, not the queue.
    mkdirSync(file)
    const failed = [store.update({ maxConcurrentAgents: 3 }), store.update({ agentConcurrency: { claude: 2 } })]
    for (const run of failed) await expect(run).rejects.toThrow()
    expect(store.current()).toMatchObject({ maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency })
    expect(changes).toEqual([])
    rmSync(file, { recursive: true })
    await store.update({ wireLog: true })
    expect(store.current()).toMatchObject({ maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: true })
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: true })
  })
})
