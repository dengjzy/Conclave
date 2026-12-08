import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { NativeSessionExecutor } from '../../native-session'
import { adapterOf } from '../index'
import { freehandHome, freehandNativeSessions } from './freehand-sessions'

const ID = 'session-1.a_b'
const OTHER = 'session-2'
const executor: NativeSessionExecutor = {
  command: async () => { throw new Error('Unexpected command') },
  acp: async () => { throw new Error('Unexpected ACP request') }
}

let scratch: string
let root: string
const target = { providerSessionId: ID, cwd: '/project' }

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(path.join(os.tmpdir(), 'conclave-freehand-native-')))
  root = path.join(scratch, 'freehand')
})
afterEach(async () => { await rm(scratch, { recursive: true, force: true }) })

async function write(relative: string, text: string): Promise<void> {
  const file = path.join(root, relative)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, text)
}

describe('Freehand native sessions', () => {
  it('registers cleanup on the Freehand adapter', () => {
    expect(adapterOf('freehand').nativeSessions).toBeDefined()
  })

  it('uses FREEHAND_HOME or defaults to the user home', () => {
    expect(freehandHome({ FREEHAND_HOME: root })).toBe(root)
    expect(freehandHome({})).toBe(path.join(os.homedir(), '.freehand'))
  })

  it('captures an absolute home and resolves against the captured location', async () => {
    const support = freehandNativeSessions(() => path.join(scratch, 'other-home'))
    await write(`sessions/${ID}/events.jsonl`, 'session data')

    const captured = support.capture?.({ ...target, home: path.relative(process.cwd(), root) })
    expect(captured?.home).toBe(root)
    assert(captured)
    await expect(support.resolve(captured)).resolves.toEqual({ id: ID, root, locator: ID, cwd: target.cwd })
  })

  it('removes the requested session and trace while preserving siblings', async () => {
    const support = freehandNativeSessions(() => root)
    await write(`sessions/${ID}/session.json`, JSON.stringify({ id: ID, title: 'Main' }))
    await write(`trace/${ID}/nested/call.json`, 'main trace')
    await write(`sessions/${OTHER}/session.json`, JSON.stringify({ id: OTHER }))
    await write(`trace/${OTHER}/call.json`, 'sibling trace')

    const session = await support.resolve(target)
    expect(session).toEqual({ id: ID, root, locator: ID, cwd: target.cwd })
    assert(session)
    await expect(support.children(session)).resolves.toEqual([])
    await support.remove(session, executor)

    await expect(stat(path.join(root, 'sessions', ID))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(path.join(root, 'trace', ID))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(path.join(root, 'sessions', OTHER, 'session.json'), 'utf8')).resolves.toBe(JSON.stringify({ id: OTHER }))
    await expect(readFile(path.join(root, 'trace', OTHER, 'call.json'), 'utf8')).resolves.toBe('sibling trace')
  })

  it('returns null when the session and trace are missing', async () => {
    const support = freehandNativeSessions(() => root)
    await expect(support.resolve(target)).resolves.toBeNull()
  })

  it('cleans up a leftover trace and allows cleanup to be retried', async () => {
    const support = freehandNativeSessions(() => root)
    await write(`trace/${ID}/call.json`, 'trace')
    const session = await support.resolve(target)
    expect(session).toEqual({ id: ID, root, locator: ID, cwd: target.cwd })
    assert(session)

    await support.remove(session, executor)
    await expect(support.remove(session, executor)).resolves.toBeUndefined()
    await expect(support.resolve(target)).resolves.toBeNull()
    await expect(stat(path.join(root, 'trace', ID))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['../escape', 'a/b', 'a\\b', '..', ''])('rejects invalid session id %j', async (id) => {
    const support = freehandNativeSessions(() => root)
    await expect(support.resolve({ ...target, providerSessionId: id })).rejects.toMatchObject({ reason: 'native-session-id-invalid' })
    await expect(support.remove({ id, root, locator: id, cwd: target.cwd }, executor)).rejects.toMatchObject({ reason: 'native-session-id-invalid' })
  })

  it('rejects removing a mismatched locator', async () => {
    const support = freehandNativeSessions(() => root)
    await expect(support.remove({ id: ID, root, locator: OTHER, cwd: target.cwd }, executor)).rejects.toMatchObject({ reason: 'native-session-id-invalid' })
  })

  it.each(['sessions', 'trace'])('rejects a %s directory linked outside the storage root', async (kind) => {
    const support = freehandNativeSessions(() => root)
    const outside = path.join(scratch, 'outside')
    const storage = path.join(root, kind)
    await mkdir(outside)
    await mkdir(storage, { recursive: true })
    await symlink(outside, path.join(storage, ID), process.platform === 'win32' ? 'junction' : 'dir')

    await expect(support.resolve(target)).rejects.toThrow('会话记录的链接超出')
    await expect(support.remove({ id: ID, root, locator: ID, cwd: target.cwd }, executor)).rejects.toThrow('会话记录的链接超出')
    await expect(stat(outside)).resolves.toBeDefined()
  })

  it('rechecks session.json at removal and preserves data when its id changes', async () => {
    const support = freehandNativeSessions(() => root)
    await write(`sessions/${ID}/session.json`, JSON.stringify({ id: ID }))
    await write(`trace/${ID}/call.json`, 'trace')
    const session = await support.resolve(target)
    assert(session)

    await write(`sessions/${ID}/session.json`, JSON.stringify({ id: OTHER }))

    await expect(support.resolve(target)).rejects.toThrow('Freehand 会话标识不匹配')
    await expect(support.remove(session, executor)).rejects.toThrow('Freehand 会话标识不匹配')
    await expect(readFile(path.join(root, 'sessions', ID, 'session.json'), 'utf8')).resolves.toBe(JSON.stringify({ id: OTHER }))
    await expect(readFile(path.join(root, 'trace', ID, 'call.json'), 'utf8')).resolves.toBe('trace')
  })
})
