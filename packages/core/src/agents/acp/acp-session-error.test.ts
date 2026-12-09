import { describe, expect, it } from 'vitest'
import { isSessionUnavailable } from './acp-session-error'

describe('ACP session restoration errors', () => {
  it.each([
    'Session not found', 'Invalid session identifier', 'unknown session', 'No session found',
    'Session "old" does not exist', 'SESSIONID old DOES NOT EXIST', 'Invalid sessionId: old',
    'Session with ID old does not exist', 'sessionId=old does not exist', 'Session "gone" not found', 'Unknown sessionId: missing'
  ])('recognizes %s', (message) => {
    expect(isSessionUnavailable(new Error(message))).toBe(true)
  })

  it.each([
    'invalid token for session', 'invalid session parameters', 'unknown session capability',
    'cwd does not exist for session', 'timeout', 'timed out', 'ETIMEDOUT', 'cancel', 'abort',
    '401', 'unauthorized', 'token expired', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND',
    'session not ready', 'cwd not found', '', ' ',
    'Session not found: token expired', 'unknown session: operation cancelled',
    'Session not found: MCP ECONNREFUSED', 'Session data directory does not exist'
  ])('does not discard the session for %j', (message) => {
    expect(isSessionUnavailable(new Error(message))).toBe(false)
  })

  it('requires an Error and honors transport codes alongside the message', () => {
    for (const value of [null, undefined, 'Session not found', { message: 'Session not found' }, 401]) {
      expect(isSessionUnavailable(value)).toBe(false)
    }
    expect(isSessionUnavailable(Object.assign(new Error('Session not found'), { code: 'ECONNRESET' }))).toBe(false)
  })
})
