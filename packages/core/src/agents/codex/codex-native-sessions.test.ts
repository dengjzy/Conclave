import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { codexNativeSessions } from './codex-native-sessions'

const ID = '01a15e1a-0000-7000-8000-000000000001'
const OTHER_ID = '01a15e1a-0000-7000-8000-000000000002'
const target = { providerSessionId: ID, cwd: '/project' }

describe.each(['directory scan', 'state database'])('Codex native sessions via %s', (source) => {
  let home: string
  let root: string
  let file: string
  const sessions = codexNativeSessions(() => home)

  beforeEach(() => {
    home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conclave-codex-native-')))
    root = path.join(home, 'sessions')
    file = path.join(root, '2026', '10', '01', `rollout-2026-10-01T10-00-00-${ID}.jsonl`)
    mkdirSync(path.dirname(file), { recursive: true })
    if (source === 'state database') {
      const db = new DatabaseSync(path.join(home, 'state_1.sqlite'))
      try {
        db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)')
        db.prepare('INSERT INTO threads (id, rollout_path) VALUES (?, ?)').run(ID, file)
      } finally { db.close() }
    }
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  it('resolves an empty rollout only after Codex writes its header', async () => {
    writeFileSync(file, '')
    await expect(sessions.resolve(target)).resolves.toBeNull()

    writeFileSync(file, `${JSON.stringify({ type: 'session_meta', payload: { id: ID } })}\n`)
    await expect(sessions.resolve(target)).resolves.toEqual({
      id: ID,
      root,
      locator: JSON.stringify({ file, home, archive: path.join(home, 'archived_sessions') }),
      cwd: target.cwd
    })
  })

  it.each([
    { type: 'event_msg', payload: {} },
    { type: 'session_meta', payload: { id: OTHER_ID } }
  ])('rejects a non-empty rollout without the matching session header ($type)', async (line) => {
    writeFileSync(file, `${JSON.stringify(line)}\n`)
    await expect(sessions.resolve(target)).rejects.toThrow('Codex 会话文件标识不匹配')
  })
})
