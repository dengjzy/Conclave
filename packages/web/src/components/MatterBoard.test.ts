import { expect, it } from 'vitest'
import { chat, id } from '../../test/workbench-fixture'
import { conversationHistory, historyMatches } from '../conversation-history'

it('keeps archived sessions available for the archive view', () => {
  expect(conversationHistory({ clean: chat, old: { ...chat, id: id(29), archivedAt: 3 } }).map(row => row.value.id)).toEqual([chat.id, id(29)])
})

it('excludes workflow-owned sessions from Line history', () => {
  expect(conversationHistory({ clean: chat, old: { ...chat, id: id(29), workflowManaged: true } }).map(row => row.value.id)).toEqual([chat.id])
})

it('excludes task-bound sessions from Line history', () => {
  expect(conversationHistory({ clean: chat, old: { ...chat, id: id(29), taskId: 'old-task' } }).map(row => row.value.id)).toEqual([chat.id])
})

it('excludes squad-bound sessions from Line history', () => {
  expect(conversationHistory({ clean: chat, old: { ...chat, id: id(29), squadRunId: id(90) } }).map(row => row.value.id)).toEqual([chat.id])
})

it('excludes routine-owned sessions from Line history', () => {
  expect(conversationHistory({ clean: chat, old: { ...chat, id: id(29), routineId: id(90) } }).map(row => row.value.id)).toEqual([chat.id])
})

it('excludes helper sessions from Line history', () => {
  expect(conversationHistory({ clean: chat, old: { ...chat, id: id(29), helperOf: id(90) } }).map(row => row.value.id)).toEqual([chat.id])
})

it('excludes delegated sessions from Line history', () => {
  expect(conversationHistory({ clean: chat, old: { ...chat, id: id(29), parentConversationId: id(90) } }).map(row => row.value.id)).toEqual([chat.id])
})

it('excludes discussion member sessions from Line history', () => {
  expect(conversationHistory({ clean: chat, old: { ...chat, id: id(29), discussionId: id(90) } }).map(row => row.value.id)).toEqual([chat.id])
})

it('excludes deleting sessions from Line history', () => {
  expect(conversationHistory({ clean: chat, old: { ...chat, id: id(29), deletion: { state: 'running' } } }).map(row => row.value.id)).toEqual([chat.id])
})

it('matches title in Line search', () => {
  const [entry] = conversationHistory({ line: { ...chat, origin: { source: 'bridge://tickets', externalId: 'one' } } })
  expect(historyMatches(entry!, 'SIDE CHAT')).toBe(true)
})

it('matches project basename in Line search', () => {
  const [entry] = conversationHistory({ line: { ...chat, origin: { source: 'bridge://tickets', externalId: 'one' } } })
  expect(historyMatches(entry!, 'REPO')).toBe(true)
})

it('matches external origin in Line search', () => {
  const [entry] = conversationHistory({ line: { ...chat, origin: { source: 'bridge://tickets', externalId: 'one' } } })
  expect(historyMatches(entry!, 'ticket')).toBe(true)
})

it('matches unrelated legacy label in Line search', () => {
  const [entry] = conversationHistory({ line: { ...chat, origin: { source: 'bridge://tickets', externalId: 'one' } } })
  expect(historyMatches(entry!, 'workflow stage')).toBe(false)
})
