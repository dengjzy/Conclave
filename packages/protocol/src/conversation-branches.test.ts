import { describe, expect, it } from 'vitest'
import { canHaveHelper, canReuseConversation, checkEditAdditionalProjects, checkSwitchBranch, Conversation } from './conversation'

describe('checkSwitchBranch', () => {
  const conversation = { taskId: null, sessionId: null, chat: null }

  it('switches while no agent works in the folder: none open, or one idle', () => {
    expect(checkSwitchBranch(conversation)).toBeNull()
    expect(checkSwitchBranch({ ...conversation, sessionId: 's', chat: { turn: 'idle' } })).toBeNull()
  })

  it('waits for the agent to finish, and leaves a task\'s branch alone', () => {
    expect(checkSwitchBranch({ ...conversation, sessionId: 's', chat: { turn: 'running' } })).toBe('chat-busy')
    expect(checkSwitchBranch({ ...conversation, sessionId: 's', chat: { turn: 'awaiting' } })).toBe('chat-busy')
    expect(checkSwitchBranch({ ...conversation, taskId: 't' })).toBe('task-conversation')
  })
})

describe('checkEditAdditionalProjects', () => {
  const conversation = { taskId: null, sessionId: null, chat: null, managedWorkspace: false }

  it('changes them while no agent runs, or one is idle and can restart on its session', () => {
    expect(checkEditAdditionalProjects(conversation)).toBeNull()
    expect(checkEditAdditionalProjects({ ...conversation, sessionId: 's', chat: { turn: 'idle' } })).toBeNull()
  })

  it('waits for a busy agent, and leaves a task\'s and a projectless conversation\'s alone', () => {
    expect(checkEditAdditionalProjects({ ...conversation, sessionId: 's', chat: { turn: 'running' } })).toBe('chat-busy')
    expect(checkEditAdditionalProjects({ ...conversation, taskId: 't' })).toBe('task-conversation')
    expect(checkEditAdditionalProjects({ ...conversation, managedWorkspace: true })).toBe('managed-workspace')
  })
})

it('keeps workflow-owned conversations out of free chat configuration and helpers', () => {
  const chat = Conversation.parse({
    id: '3669cc8c-a010-4804-ba6a-40d29557fe13', title: 'Review', titleLocked: true,
    agent: 'claude', workspacePath: '/lab', projectPaths: [], managedWorkspace: true,
    sessionId: null, createdAt: 1, updatedAt: 1
  })
  expect(canReuseConversation(chat)).toBe(true)
  expect(canHaveHelper(chat)).toBe(true)
  const step = Conversation.parse({ ...chat, workflowManaged: true })
  expect(canReuseConversation(step)).toBe(false)
  expect(canHaveHelper(step)).toBe(false)
})
