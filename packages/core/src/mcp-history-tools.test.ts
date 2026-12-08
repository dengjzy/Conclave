import { describe, expect, it } from 'vitest'
import type { RpcConnection } from '@conclave/protocol'
import { clipMiddle, historyToolsOverCore, parseWhen } from './mcp-history-tools'
import { createMcpHandler } from './mcp-server'

const day = (date: number, hour = 12) => new Date(2026, 9, date, hour).getTime()
const CHAT = 'aaaaaaaa-0000-4000-8000-000000000001'
const OLD = '00000000-0000-4000-8000-000000000002'

const conversation = (id: string, title: string, at: number, agent = 'claude') => ({ id, title, agent, projectPaths: ['/code/conclave'], createdAt: at, updatedAt: at, archivedAt: null })
const message = (conversationId: string, role: 'user' | 'assistant', text: string, at: number, agent = 'codex') => ({ conversationId, role, text, agent, createdAt: at })

type Answers = Record<string, (params: { id?: string; query?: string }) => unknown>

// A core that answers each method as the test says, and remembers what was asked of it.
function fakeCore(answers: Answers) {
  const calls: string[] = []
  const connection = Object.assign(Object.create(null), {
    call: async (method: string, params: { id?: string; query?: string }) => {
      calls.push(method)
      return answers[method]?.(params)
    }
  })
  const withCore = async <T>(work: (rpc: RpcConnection) => Promise<T>): Promise<T> => work(connection)
  return { calls, withCore }
}

// The methods a retired core rejects: history must not touch them at all.
const retired = (): never => {
  throw new Error('workflow-runs-retired: 这个接口已经移除')
}

const core = fakeCore({
  'conversations.list': () => [conversation(CHAT, '修登录页', day(8), 'codex'), conversation(OLD, '上个月的事', day(1))],
  'conversations.search': ({ query }) => (query === 'redis' ? [{ conversationId: CHAT, snippet: 'redis' }] : []),
  'conversations.get': () => conversation(CHAT, '修登录页', day(8), 'codex'),
  'conversations.messages': ({ id }) => id === CHAT
    ? [message(CHAT, 'user', '按钮点不了', day(8, 9)), message(CHAT, 'assistant', '修好了，是 z-index', day(8, 10)), message(CHAT, 'user', '再看看手机上', day(9, 9))]
    : [],
  'workbenchesV2.list': retired,
  'matters.list': retired,
  'matters.get': retired
})

describe('history tools', () => {
  const tools = historyToolsOverCore(core.withCore, CHAT, () => day(10))

  it('lists conversations only, newest first, the asking one marked, without the retired workbench and matter methods', async () => {
    const { text, isError } = await tools.call('list', { since: '2026-10-05', until: '2026-10-11' })
    expect(isError).toBeFalsy()
    expect(text).toContain('现在是 2026-10-10 12:00。共 1 条：')
    expect(text).toContain(`会话 ${CHAT}「修登录页」· Codex · conclave · 就是这条会话`)
    expect(text).not.toContain('上个月的事')
    expect(text).not.toContain('事项')
    expect(core.calls).not.toContain('workbenchesV2.list')
    expect(core.calls).not.toContain('matters.list')
    expect(core.calls).not.toContain('matters.get')
    expect((await tools.call('list', { since: 'last week' })).isError).toBe(true)
  })

  it('searches the user\'s conversations by what they said, and filters by time', async () => {
    const found = await tools.call('list', { query: 'redis' })
    expect(found.isError).toBeFalsy()
    expect(found.text).toContain(`共 1 条：\n- 会话 ${CHAT}`)
    const empty = await tools.call('list', { query: 'kubernetes' })
    expect(empty.text).toContain('这段时间里没有会话。')
    expect((await tools.call('list', { until: '2026-10-02' })).text).toContain(`会话 ${OLD}`)
    expect((await tools.call('list', { since: '2026-10-09' })).text).toContain('这段时间里没有会话。')
  })

  it('reads what was said, by any agent, within the stretch asked', async () => {
    const chat = (await tools.call('read', { id: CHAT.slice(0, 8), until: '2026-10-08' })).text
    expect(chat).toContain('会话「修登录页」· Codex')
    expect(chat).toContain('[2026-10-08 09:00] 用户：\n按钮点不了\n\n[2026-10-08 10:00] Codex：\n修好了，是 z-index')
    expect(chat).not.toContain('再看看手机上')
    expect(await tools.call('read', { id: 'ffffffff' })).toMatchObject({ isError: true })
    expect(core.calls).not.toContain('matters.get')
  })

  it('keeps the head and the tail of what is too long', () => {
    expect(clipMiddle('a'.repeat(10) + 'b'.repeat(10), 10)).toBe('aaaaa\n\n……（中间省略 10 字）……\n\nbbbbb')
    expect(parseWhen('2026-10-05', true)).toBe(new Date(2026, 9, 6).getTime() - 1)
  })

  it('reads an explicit conversation URL and refuses a deleted id without substituting a matching title', async () => {
    expect((await tools.call('read', { id: `conclave://conversation/${CHAT}` })).text).toContain('修好了，是 z-index')
    const gone = await tools.call('read', { id: 'conclave://conversation/ffffffff-0000-4000-8000-000000000001' })
    expect(gone.isError).toBe(true)
    expect(gone.text).toContain('可能已删除')
    expect(gone.text).toContain('没有 id 为 ffffffff-0000-4000-8000-000000000001 的会话')
    expect(gone.text).not.toContain('修好了')
  })

  it('is offered only where the user allows it, planning included', async () => {
    const listed = async (history: boolean) => {
      const handle = createMcpHandler({ preview: async () => {}, planOnly: true, ...(history ? { history: tools } : {}) })
      const response = await handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))
      return JSON.stringify(response?.result)
    }
    expect(await listed(true)).toContain('history_read')
    expect(await listed(true)).toContain('conclave://conversation/<id>')
    expect(await listed(false)).not.toContain('history_')
  })

  it('refuses both tools once the user turns reading their records off', async () => {
    let readHistory = true
    const gated = fakeCore({ 'system.chatSettings': () => ({ promptSuggestions: true, readHistory }), 'conversations.list': () => [conversation(CHAT, '修登录页', day(8))] })
    const history = historyToolsOverCore(gated.withCore, CHAT, () => day(10))
    expect((await history.call('list', {})).isError).toBeFalsy()
    readHistory = false
    for (const kind of ['list', 'read'] as const) {
      const refused = await history.call(kind, { id: CHAT })
      expect(refused.isError).toBe(true)
      expect(refused.text).toContain('关闭了读取 Conclave 记录')
    }
    expect((await history.call('read', { id: `conclave://conversation/${CHAT}` })).isError).toBe(true)
    expect(gated.calls.filter((method) => method === 'conversations.get' || method === 'conversations.messages')).toEqual([])
  })
})
