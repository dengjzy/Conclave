import type { Conversation } from '@conclave/protocol'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WorkingSummary } from './components/WorkingSummary'
import { conversationActivity } from './work-activity'

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const conversation = (n: number, chat: Conversation['chat']): Conversation => ({ id: id(n), title: '', titleLocked: true, agent: 'codex', workspacePath: '/w', projectPaths: ['/w'], managedWorkspace: false, sessionId: 's', createdAt: 0, updatedAt: 0, chat })

describe('who is at work', () => {
  it('reads a chat\'s turn: what it is on, or what it asked', () => {
    expect(conversationActivity(conversation(7, { turn: 'running', doing: { tool: 'Bash', title: 'pnpm test' } }), 'codex')).toEqual({ state: 'running', workers: [{ agent: 'codex', name: 'Codex' }], detail: '命令 pnpm test' })
    expect(conversationActivity(conversation(7, { turn: 'awaiting', request: { requestId: 'r', kind: 'approval', tool: 'Bash', title: 'git push', decisions: [], open: 1 } }), 'codex')).toMatchObject({ state: 'awaiting', detail: 'git push' })
    expect(conversationActivity(conversation(7, { turn: 'idle' }), 'codex')).toBeNull()
    expect(conversationActivity(conversation(7, { turn: 'running' }), 'codex')).toMatchObject({ state: 'running', detail: null })
  })

  it('names who works, or counts them past two', () => {
    const html = (names: string[]) => renderToStaticMarkup(createElement(WorkingSummary, { activity: { state: 'running', workers: names.map((name) => ({ agent: 'codex' as const, name })), detail: '开发：命令 pnpm test' } }))
    expect(html(['开发', '队长'])).toContain('开发、队长 工作中')
    expect(html(['开发', '队长', '审查'])).toContain('3 人工作中')
    expect(html(['开发'])).toContain('开发：命令 pnpm test')
  })

  it('derives the activity label for a running workflow conversation', () => {
    const current = conversation(7, { turn: 'running' })
    const result = conversationActivity(current, current.agent)
    expect(result?.state).toBe('running')
    expect(result?.detail).toBeNull()
    expect(result?.workers).toHaveLength(1)
    expect(result?.workers[0]?.name).toBe('Codex')
  })

  it('includes the actionable approval when a workflow conversation pauses', () => {
    const current = conversation(7, { turn: 'awaiting', request: { kind: 'approval', requestId: 'release', title: 'Verify firmware', tool: 'Bash', decisions: [], open: 1 } })
    const result = conversationActivity(current, current.agent)
    expect(result?.state).toBe('awaiting')
    expect(result?.detail).toBe('Verify firmware')
    expect(result?.workers).toHaveLength(1)
    expect(result?.workers[0]?.agent).toBe('codex')
  })
})
