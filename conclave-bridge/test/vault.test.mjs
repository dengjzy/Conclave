import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createVault } from '../src/vault.mjs'

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-vault-'))
  const project = { id: 'project-a', vault_slug: 'notes-project-a', name: 'Notes', project_dir: join(dir, 'repo') }
  await mkdir(project.project_dir)
  const vaultDir = join(dir, 'vaults')
  return { project, dir, vaultDir, vault: createVault({ vaultDir, workspaceRoots: [project.project_dir], memoryToken: 'edit-memory' }) }
}

test('protects memory with an independent credential and compare-and-swap revision', async () => {
  const { project, vault } = await fixture()
  const { files } = await vault.snapshot(project)
  const revision = files.find(f => f.path === 'MEMORY.md').revision
  const input = { expectedRevision: revision, content: '# Memory\nShared decision\n' }
  await assert.rejects(vault.memory(project, input, 'board-token'), { status: 403 })
  const edit = await vault.memory(project, input, 'edit-memory')
  assert.equal(edit.content, input.content)
  await assert.rejects(vault.memory(project, input, 'edit-memory'), { status: 409 })
  assert.equal((await vault.context(project)).memory, edit.content)
})

test('distills two accepted tasks into one topic once per Run and archives a task note', async () => {
  const { project, vault, dir } = await fixture()
  const first = { id: 'task-a', title: 'One' }, next = { id: 'task-b', title: 'Two' }
  await vault.decision(project, first, 'event-one', '- Colour — green')
  await vault.decision(project, first, 'event-one', '- Colour — green')
  await Promise.all([
    vault.distill(project, first, 'run-one', 'colour', 'Keep the primary colour green.'),
    vault.distill(project, next, 'run-two', 'colour', 'Use amber for warnings.'),
    vault.distill(project, first, 'run-one', 'colour', 'Keep the primary colour green.'),
  ])
  await vault.archive(project, first.id)
  await vault.accept(project, first, { id: 'accepted' }, { content: 'Late index delivery' })
  const snapshot = await vault.snapshot(project)
  const byName = Object.fromEntries(snapshot.files.map(f => [f.path, f.content]))
  assert.equal(byName['topics/colour.md'].match(/primary colour/g).length, 1)
  assert.match(byName['topics/colour.md'], /Use amber/)
  assert.match(byName['understanding.md'], /Keep the primary colour green/)
  assert.equal(byName['archive/lines/task-a.md'].match(/Colour — green/g).length, 1)
  assert.match(byName['archive/lines/task-a.md'], /## Decided by you/)
  assert.match(byName['archive/lines/task-a.md'], /Late index delivery/)
  assert.match(byName['topics/colour.md'], /\.\.\/archive\/lines\/task-a.md/)
  assert.ok(!byName['lines/task-a.md'])
  assert.ok(snapshot.root.startsWith(join(dir, 'vaults')))
})

test('blocks traversal, code-directory overlap and symlinked roots, directories and files', async () => {
  const { project, vault, dir, vaultDir } = await fixture()
  const root = await vault.ready(project)
  await assert.rejects(vault.distill(project, { id: 'a', title: 'One' }, 'r', '../other', 'x'), { status: 400 })
  assert.throws(() => vault.location({ ...project, vault_dir: project.project_dir }), { status: 403 })
  assert.throws(() => vault.location({ ...project, project_dir: vaultDir, vault_dir: root }), { status: 403 })
  const otherRepo = join(dir, 'other-repo')
  await mkdir(otherRepo)
  await writeFile(join(otherRepo, '.git'), 'gitdir: elsewhere')
  const custom = createVault({ vaultDir, vaultRoots: [dir] })
  await assert.rejects(custom.ready({ ...project, vault_dir: join(otherRepo, 'notes') }), { status: 403 })
  const outside = join(dir, 'outside.md')
  await writeFile(outside, 'untouched')
  await symlink(outside, join(root, 'topics', 'leak.md'))
  await assert.rejects(vault.distill(project, { id: 'a', title: 'One' }, 'r', 'leak', 'x'), { status: 403 })
  assert.equal(await readFile(outside, 'utf8'), 'untouched')
  await symlink(project.project_dir, join(vaultDir, 'unsafe'), 'dir')
  await assert.rejects(vault.ready({ ...project, vault_dir: join(vaultDir, 'unsafe') }), { status: 403 })
})
