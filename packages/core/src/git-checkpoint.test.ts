import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureHiddenCheckpoint, checkpointBaseline, checkpointRefName, deleteHiddenCheckpoints, diffHiddenCheckpoints, restoreHiddenCheckpoint } from './git-checkpoint'
import { CheckpointStore } from './checkpoint-store'
import { CoreDatabase } from './core-database'
import { ConversationStore } from './conversation-store'
import { ConversationService } from './conversation-service'
import { ProjectRegistry } from './project-registry'
import { AttachmentStore } from './attachment-store'
import { fakeChatDaemon } from './fake-chat-agent'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initRepo(): string {
  const repo = makeTempDir('conclave-cp-repo-')
  execFileSync('git', ['-C', repo, 'init', '-b', 'main'], { encoding: 'utf8' })
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test User'], { encoding: 'utf8' })
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com'], { encoding: 'utf8' })
  writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n.env\n')
  writeFileSync(path.join(repo, 'app.ts'), 'export const version = 1\n')
  execFileSync('git', ['-C', repo, 'add', '.gitignore', 'app.ts'], { encoding: 'utf8' })
  execFileSync('git', ['-C', repo, 'commit', '-m', 'initial'], { encoding: 'utf8' })
  return repo
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('git-checkpoint', () => {
  it('captures dirty and untracked files into a hidden ref without adding commits to HEAD', () => {
    const repo = initRepo()
    const headBefore = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    mkdirSync(path.join(repo, 'node_modules'), { recursive: true })
    writeFileSync(path.join(repo, 'node_modules', 'pkg.js'), 'keep me\n')
    writeFileSync(path.join(repo, 'app.ts'), 'export const version = 2\n')
    writeFileSync(path.join(repo, 'notes.txt'), 'untracked checkpoint note\n')

    const ref1 = checkpointRefName('chat', 'conv-1', 'turn-1')
    const cp1 = captureHiddenCheckpoint({ cwd: repo, ref: ref1, message: 'turn 1' })
    expect(cp1).not.toBeNull()
    expect(cp1?.cleanHead).toBe(false)
    expect(execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()).toBe(headBefore)
    expect(execFileSync('git', ['-C', repo, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim()).toBe('1')
    // User's real index stays untouched.
    expect(execFileSync('git', ['-C', repo, 'diff', '--cached', '--name-only'], { encoding: 'utf8' }).trim()).toBe('')

    writeFileSync(path.join(repo, 'app.ts'), 'export const version = 3\n')
    writeFileSync(path.join(repo, 'extra.tmp'), 'remove on rollback\n')
    const ref2 = checkpointRefName('chat', 'conv-1', 'turn-2')
    const cp2 = captureHiddenCheckpoint({ cwd: repo, ref: ref2, previousRef: ref1, message: 'turn 2' })
    expect(cp2).not.toBeNull()

    const diff = diffHiddenCheckpoints({ cwd: repo, fromRef: ref1, toRef: ref2 })
    expect(diff).toContain('export const version = 2')
    expect(diff).toContain('export const version = 3')
    expect(diff).toContain('extra.tmp')

    expect(restoreHiddenCheckpoint({ cwd: repo, refOrCommit: ref1 })).toBe(true)
    expect(readFileSync(path.join(repo, 'app.ts'), 'utf8')).toBe('export const version = 2\n')
    expect(readFileSync(path.join(repo, 'notes.txt'), 'utf8')).toBe('untracked checkpoint note\n')
    expect(readFileSync(path.join(repo, 'node_modules', 'pkg.js'), 'utf8')).toBe('keep me\n')
    expect(() => readFileSync(path.join(repo, 'extra.tmp'), 'utf8')).toThrow()

    deleteHiddenCheckpoints(repo, [ref1, ref2])
    const refs = execFileSync('git', ['-C', repo, 'for-each-ref', 'refs/conclave/checkpoints'], { encoding: 'utf8' }).trim()
    expect(refs).toBe('')
  })

  it('fast-paths clean working tree to HEAD ref and persists records in CheckpointStore', () => {
    const repo = initRepo()
    const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    const ref = checkpointRefName('flow', 'task-1', 'attempt-1')
    const cp = captureHiddenCheckpoint({ cwd: repo, ref })
    expect(cp).toEqual({ ref, commit: head, cleanHead: true })

    const dbDir = makeTempDir('conclave-cp-db-')
    const dbFile = path.join(dbDir, 'conclave.db')
    const tasks = new CoreDatabase(dbFile)
    const store = new CheckpointStore(dbFile)
    const recorded = store.record({
      conversationId: 'conv-a',
      stageId: 'stage-a',
      turnItemId: 'turn:1',
      repoPath: repo,
      ref,
      commit: head,
      previousRef: null
    })
    expect(store.list('conv-a')).toHaveLength(1)
    expect(store.latest('conv-a')?.id).toBe(recorded.id)
    expect(store.removeForConversation('conv-a')).toHaveLength(1)
    expect(store.list('conv-a')).toHaveLength(0)
    store.close()
    tasks.close()
  })

  it('captures turn checkpoints on ConversationService and rolls back safely', async () => {
    const repo = initRepo()
    const root = makeTempDir('conclave-cp-conv-')
    const dbFile = path.join(root, 'conclave.db')
    const tasks = new CoreDatabase(dbFile)
    const convStore = new ConversationStore(dbFile)
    const projects = new ProjectRegistry(dbFile)
    const checkpoints = new CheckpointStore(dbFile)
    const attachmentsDir = path.join(root, 'attachments')
    mkdirSync(attachmentsDir, { recursive: true })
    const daemon = fakeChatDaemon()
    const conversations = new ConversationService(
      convStore,
      daemon,
      path.join(root, 'sessions'),
      () => {},
      projects,
      new AttachmentStore(attachmentsDir),
      null,
      path.join(root, 'worktrees')
    )
    conversations.setCheckpoints(checkpoints)
    daemon.deliver = (event) => {
      if (event.event === 'data') conversations.handleData(event)
      else if (event.event === 'exit') conversations.handleExit(event.sessionId, event.exitCode)
      else conversations.handleStderr(event.sessionId, event.data)
    }

    const created = await conversations.create('claude', [repo], false)
    await conversations.send(created.id, 'turn one')
    await vi.waitFor(() => expect(conversations.checkpoints(created.id)).toHaveLength(1), { timeout: 10_000 })
    writeFileSync(path.join(repo, 'app.ts'), 'export const version = 200\n')
    await conversations.send(created.id, 'turn two')
    await vi.waitFor(() => expect(conversations.checkpoints(created.id)).toHaveLength(2), { timeout: 10_000 })

    const list = conversations.checkpoints(created.id)
    expect(list.length).toBeGreaterThanOrEqual(2)
    const newest = list[0]!
    const older = list[list.length - 1]!
    expect(await checkpointBaseline(created.workspacePath, list)).toBe(older.commit)
    const diff = conversations.diffCheckpoint(created.id, older.ref, newest.ref)
    expect(diff.diff).toContain('export const version = 200')

    const rollback = await conversations.rollbackCheckpoint(created.id, older.id)
    expect(rollback.ok).toBe(true)
    expect(readFileSync(path.join(repo, 'app.ts'), 'utf8')).toBe('export const version = 1\n')

    await conversations.delete(created.id)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(execFileSync('git', ['-C', repo, 'for-each-ref', 'refs/conclave/checkpoints'], { encoding: 'utf8' }).trim()).toBe('')
    checkpoints.close()
    projects.close()
    convStore.close()
    tasks.close()
  })
})
