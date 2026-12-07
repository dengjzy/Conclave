import { expect, it } from 'vitest'
import { chat } from '../../test/workbench-fixture'
import { lineStatus } from '../conversation-history'

const day = 24 * 60 * 60 * 1000
const now = 3 * day

it('labels active turn without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: now - 1, ...{ chat: { turn: 'running' } } }, false, now)).toBe('running')
})

it('labels turn waiting for input without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: now - 1, ...{ chat: { turn: 'awaiting' } } }, false, now)).toBe('waiting')
})

it('labels recent idle turn without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: now - 1, ...{ chat: { turn: 'idle' } } }, false, now)).toBe('review')
})

it('labels unseen reply without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: now - 1, ...{} }, true, now)).toBe('review')
})

it('labels old idle turn without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: 1, chat: { turn: 'idle' } }, false, now)).toBe('idle')
})

it('labels unstarted draft without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: now - 1, ...{ sessionId: null } }, false, now)).toBe('idle')
})

it('labels last command succeeded without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: now - 1, ...{ lastExit: { code: 0, at: now } } }, false, now)).toBe('review')
})

it('labels failed exit without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: now - 1, ...{ lastExit: { code: 1, at: now } } }, false, now)).toBe('idle')
})

it('labels offline run without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: now - 1, ...{ nodeOffline: true, chat: { turn: 'running' } } }, false, now)).toBe('idle')
})

it('labels offline wait without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: now - 1, ...{ nodeOffline: true, chat: { turn: 'awaiting' } } }, false, now)).toBe('idle')
})

it('labels unseen offline line without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: now - 1, ...{ nodeOffline: true } }, true, now)).toBe('review')
})

it('labels day-old idle turn without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: now - day, chat: { turn: 'idle' } }, false, now)).toBe('idle')
})

it('labels recently started agent without a Matter stage', () => {
  expect(lineStatus({ ...chat, updatedAt: now - 1, ...{ starting: true } }, false, now)).toBe('running')
})
