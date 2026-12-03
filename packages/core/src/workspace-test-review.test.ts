import { randomUUID } from 'node:crypto'
import { ChatItem, Terminal } from '@conclave/protocol'
import { expect, it } from 'vitest'
import { latestWorkspaceCheck } from './workspace-test-review'

it('selects the latest completed check from the current conversation', () => {
  const id = randomUUID()
  const terminal = Terminal.parse({ id: randomUUID(), sessionId: 'check', cwd: '/repo', title: 'Check', purpose: 'check',
    createdAt: 1, conversationId: id, command: 'make verify', exited: true, exitCode: 0 })
  const item = ChatItem.parse({ id: 'test', at: 2, stageId: 'stage', revision: 1, kind: 'tool', name: 'Bash',
    title: 'cd packages/core && pnpm test', input: null, output: '1 failed', status: 'done', execution: { status: 'completed', exitCode: 1 } })
  expect(latestWorkspaceCheck(id, [], [terminal])).toMatchObject({ passed: true, command: 'make verify' })
  expect(latestWorkspaceCheck(id, [item], [terminal])).toMatchObject({ passed: false, summary: '1 failed' })
  expect(latestWorkspaceCheck(randomUUID(), [], [terminal])).toBeNull()
  expect(latestWorkspaceCheck(id, [ChatItem.parse({ ...item, title: 'echo pnpm test' })], [])).toBeNull()
})
