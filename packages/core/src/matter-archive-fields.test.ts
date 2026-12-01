import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AttachmentStore } from './attachment-store'
import { ProjectRegistry } from './project-registry'
import { TaskService } from './task-service'
import { TaskStore } from './task-store'
import { WorkbenchStore } from './workbench-store'

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'author@example.com',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'author@example.com'
    }
  }).trim()
}

describe('Task triage, archiving, git deliverables, and monthly digest', () => {
  let root: string
  let store: TaskStore
  let workbenches: WorkbenchStore
  let service: TaskService

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'conclave-archive-digest-'))
    const dbFile = path.join(root, 'conclave.db')
    store = new TaskStore(dbFile)
    workbenches = new WorkbenchStore(dbFile)
    const projects = new ProjectRegistry(dbFile)
    const attachments = new AttachmentStore(path.join(root, 'attachments'))
    service = new TaskService(store, projects, path.join(root, 'worktrees'), () => {}, attachments)
    service.setWorkbenches(workbenches)
  })

  afterEach(() => {
    workbenches.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('promotes a single triage item or synthesizes multiple triage items into a formal tracked item', () => {
    const studio = workbenches.save({ name: 'Content Studio', defaultAgent: 'claude' })
    const idea1 = service.create({
      title: 'Analyze Vite 6 environment API changes',
      details: 'Focus on SSR module runner ergonomics.',
      spaceId: studio.id,
      triage: true,
      customFields: { format: 'deep-dive' }
    })
    const idea2 = service.create({
      title: 'Benchmark cold-start bundle splitting',
      details: 'Compare with Rollup 4 baseline.',
      spaceId: studio.id,
      triage: true,
      customFields: { channel: 'blog' }
    })
    const singleIdea = service.create({
      title: 'Quick short note',
      spaceId: studio.id,
      triage: true
    })

    expect(idea1.triage).toBe(true)
    const promotedSingle = service.promoteTriage([singleIdea.id])
    expect(promotedSingle.id).toBe(singleIdea.id)
    expect(promotedSingle.triage).toBe(false)
    expect(promotedSingle.status).toBe('pending')

    const merged = service.promoteTriage([idea1.id, idea2.id], 'Vite 6 Architecture Deep Dive')
    expect(merged.id).not.toBe(idea1.id)
    expect(merged.title).toBe('Vite 6 Architecture Deep Dive')
    expect(merged.triage).toBe(false)
    expect(merged.spaceId).toBe(studio.id)
    expect(merged.agent).toBe('claude')
    expect(merged.customFields).toEqual({ format: 'deep-dive', channel: 'blog' })
    expect(merged.details).toContain('Analyze Vite 6 environment API changes')
    expect(merged.details).toContain('Benchmark cold-start bundle splitting')

    // Original triage ideas are marked done & archived so they leave the triage pool cleanly.
    expect(service.get(idea1.id).archivedAt).not.toBeNull()
    expect(service.get(idea2.id).archivedAt).not.toBeNull()
  })

  it('captures git commit deliverables on completion, archives without touching worktrees, and builds per-space monthly digests', () => {
    const repoDir = path.join(root, 'demo-repo')
    const worktreeDir = path.join(root, 'kept-worktree')
    mkdirSync(repoDir, { recursive: true })
    git(repoDir, ['init', '-b', 'main'])
    writeFileSync(path.join(repoDir, 'README.md'), '# Demo\n')
    git(repoDir, ['add', 'README.md'])
    git(repoDir, ['commit', '-m', 'chore: initial commit'])
    const baseSha = git(repoDir, ['rev-parse', 'HEAD'])

    git(repoDir, ['worktree', 'add', '-b', 'feat/omnibar', worktreeDir])
    writeFileSync(path.join(worktreeDir, 'omnibar.ts'), 'export const omnibar = true\n')
    git(worktreeDir, ['add', 'omnibar.ts'])
    git(worktreeDir, ['commit', '-m', 'feat: add URL pull-and-analyze omnibar'])
    writeFileSync(path.join(worktreeDir, 'omnibar.test.ts'), 'export const tested = true\n')
    git(worktreeDir, ['add', 'omnibar.test.ts'])
    git(worktreeDir, ['commit', '-m', 'test: verify URL matcher parsing'])

    const workSpace = workbenches.save({ name: 'Engineering' })
    const sideSpace = workbenches.save({ name: 'Side Hustle' })

    const created = service.importTask({
      title: 'Support direct GitHub issue URL pull',
      agent: 'codex',
      spaceId: workSpace.id,
      repos: [repoDir],
      source: {
        provider: 'github',
        instance: 'default',
        name: 'GitHub',
        key: 'vitejs/vite#18000',
        url: 'https://github.com/vitejs/vite/issues/18000'
      },
      snapshot: {
        markdown: 'Issue body',
        fetchedAt: 1_700_000_000_000,
        images: []
      }
    })

    // Simulate a task that ran in a branch/worktree from baseSha and entered review.
    store.update(created.id, {
      status: 'review',
      resolutionSummary: 'Implemented omnibar URL detection and unauthenticated GitHub fallback.',
      repos: [
        {
          path: repoDir,
          worktreePath: worktreeDir,
          branch: 'feat/omnibar',
          startRef: null,
          start: { ref: 'main', commit: baseSha, note: null, at: 1_700_000_000_000 }
        }
      ]
    })

    const completed = service.move(created.id, 'done')
    expect(completed.completedAt).not.toBeNull()
    expect(completed.deliverables?.repos).toHaveLength(1)
    expect(completed.deliverables?.repos[0]?.commitCount).toBe(2)
    expect(completed.deliverables?.repos[0]?.commits.map((c) => c.subject)).toEqual([
      'test: verify URL matcher parsing',
      'feat: add URL pull-and-analyze omnibar'
    ])

    // Add a completed task in another space to verify strict space isolation in digests.
    const sideTask = service.create({
      title: 'Publish monthly vlog',
      spaceId: sideSpace.id,
      publications: [
        { channel: 'bilibili', url: 'https://example.com/video/1', status: 'published', publishedAt: Date.now(), note: null }
      ]
    })
    store.update(sideTask.id, { status: 'review' })
    service.move(sideTask.id, 'done')

    // Archive completed tasks in workSpace only; worktreeDir must remain untouched on disk.
    const updatedAtBeforeArchive = service.get(created.id).updatedAt
    const batch = service.archiveCompleted(workSpace.id)
    expect(batch.archived).toBe(1)
    const archivedTask = service.get(created.id)
    expect(archivedTask.archivedAt).not.toBeNull()
    expect(archivedTask.updatedAt).toBe(updatedAtBeforeArchive)
    expect(existsSync(worktreeDir)).toBe(true)
    expect(service.get(sideTask.id).archivedAt).toBeNull()

    const workDigest = service.monthlyDigest(workSpace.id)
    expect(workDigest.bucket.totalDone).toBe(1)
    expect(workDigest.bucket.totalArchived).toBe(1)
    expect(workDigest.bucket.totalCommits).toBe(2)
    expect(workDigest.bucket.bySource).toEqual({ GitHub: 1 })
    expect(workDigest.bucket.markdown).toContain('Support direct GitHub issue URL pull')
    expect(workDigest.bucket.markdown).toContain('Implemented omnibar URL detection')
    expect(workDigest.bucket.markdown).toContain('feat: add URL pull-and-analyze omnibar')
    expect(workDigest.bucket.markdown).not.toContain('Publish monthly vlog')

    const sideDigest = service.monthlyDigest(sideSpace.id)
    expect(sideDigest.bucket.totalDone).toBe(1)
    expect(sideDigest.bucket.totalCommits).toBe(0)
    expect(sideDigest.bucket.markdown).toContain('Publish monthly vlog')
    expect(sideDigest.bucket.markdown).toContain('bilibili [published]')
  })
})
