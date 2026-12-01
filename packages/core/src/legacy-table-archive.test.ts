import { DatabaseSync } from 'node:sqlite'
import { archivedCheckouts, boundBranches } from './worktree-bindings'
import { expect, it } from 'vitest'
import { checkArchiveTable } from '../test/migration-fixture'

it('archives tasks with its id column', () => {
  expect(checkArchiveTable('tasks', true)).toContain('id')
})

it('archives task_repos with its task_id column', () => {
  expect(checkArchiveTable('task_repos', true)).toContain('task_id')
})

it('archives task_dependencies with its depends_on column', () => {
  expect(checkArchiveTable('task_dependencies', true)).toContain('depends_on')
})

it('archives task_contracts with its task_id column', () => {
  expect(checkArchiveTable('task_contracts', true)).toContain('task_id')
})

it('archives flows with its id column', () => {
  expect(checkArchiveTable('flows', true)).toContain('id')
})

it('archives routines with its id column', () => {
  expect(checkArchiveTable('routines', true)).toContain('id')
})

it('archives capability_runs with its id column', () => {
  expect(checkArchiveTable('capability_runs', true)).toContain('id')
})

it('archives workbench_spaces with its data column', () => {
  expect(checkArchiveTable('workbench_spaces', true)).toContain('data')
})

it('archives discussions with its id column', () => {
  expect(checkArchiveTable('discussions', true)).toContain('id')
})

it('archives discussion_members with its discussion_id column', () => {
  expect(checkArchiveTable('discussion_members', true)).toContain('discussion_id')
})

it('archives discussion_posts with its discussion_id column', () => {
  expect(checkArchiveTable('discussion_posts', true)).toContain('discussion_id')
})

it('archives bookmarks with its id column', () => {
  expect(checkArchiveTable('bookmarks', true)).toContain('id')
})

it('archives ideas with its id column', () => {
  expect(checkArchiveTable('ideas', true)).toContain('id')
})

it('archives squads with its id column', () => {
  expect(checkArchiveTable('squads', true)).toContain('id')
})

it('archives squad_runs with its id column', () => {
  expect(checkArchiveTable('squad_runs', true)).toContain('id')
})

it('archives squad_work with its id column', () => {
  expect(checkArchiveTable('squad_work', true)).toContain('id')
})

it('archives agent_profiles with its id column', () => {
  expect(checkArchiveTable('agent_profiles', true)).toContain('id')
})

it('archives agent_calls with its id column', () => {
  expect(checkArchiveTable('agent_calls', true)).toContain('id')
})

it('archives todos with its id column', () => {
  expect(checkArchiveTable('todos', true)).toContain('id')
})

it('retains dismissed_issues with its key column', () => {
  expect(checkArchiveTable('dismissed_issues', false)).toContain('key')
})

it('protects workflow branches when either legacy checkout table is absent', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(`CREATE TABLE resources(id,uri_or_path);
      CREATE TABLE worktree_allocations(resource_id,branch);
      INSERT INTO resources VALUES ('repo','/studio');
      INSERT INTO worktree_allocations VALUES ('repo','conclave/build');`)
    const current = {repo:'/studio',branch:'conclave/build'}
    expect(archivedCheckouts(db)).toEqual([])
    expect(boundBranches(db)).toEqual([current])
    db.exec("CREATE TABLE _legacy_tasks(id,status); INSERT INTO _legacy_tasks VALUES ('old','done')")
    expect(archivedCheckouts(db)).toEqual([{id:'old',status:'done',repos:[]}])
    expect(boundBranches(db)).toEqual([current])
    db.exec(`CREATE TABLE _legacy_task_repos(task_id,path,branch,worktree_path,position);
      INSERT INTO _legacy_task_repos VALUES ('old','/studio','legacy/branch','/archive',0)`)
    expect(archivedCheckouts(db)).toEqual([{id:'old',status:'done',repos:[{worktreePath:'/archive'}]}])
    expect(boundBranches(db)).toEqual([current,{repo:'/studio',branch:'legacy/branch'}])
    db.exec('DROP TABLE _legacy_tasks')
    expect(archivedCheckouts(db)).toEqual([])
    expect(boundBranches(db)).toHaveLength(2)
  } finally { db.close() }
})
