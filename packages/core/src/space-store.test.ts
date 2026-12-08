import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { rpcSchemas, spaceProjects } from '@conclave/protocol'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { migrateCoreDatabase } from './core-database'
import { NodeRegistry } from './node-registry'
import { SpaceStore } from './space-store'

let root: string
let file: string
let db: DatabaseSync

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'conclave-spaces-'))
  file = join(root, 'conclave.db')
  db = new DatabaseSync(file)
  migrateCoreDatabase(db)
})

afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it('persists workspace projects and merges legacy paths by node and path', () => {
  const store = new SpaceStore(db, new NodeRegistry(db))
  const input = rpcSchemas['workbenchesV2.save'].params.parse({
    id: 'engineering',
    name: 'Engineering',
    projects: [
      { nodeId: 'dell', path: '/repo', label: ' Remote ' },
      { path: ' /repo ', label: 'Local' },
      { nodeId: 'dell', path: '/repo', label: 'Duplicate' }
    ],
    projectPaths: ['/legacy', '/repo', '/legacy']
  })
  store.save(input)

  db.close()
  db = new DatabaseSync(file)
  migrateCoreDatabase(db)
  const restored = new SpaceStore(db, new NodeRegistry(db)).space(input.id)
  expect(restored.projects).toEqual([
    { nodeId: 'dell', path: '/repo', label: 'Remote' },
    { nodeId: 'local', path: '/repo', label: 'Local' },
    { nodeId: 'dell', path: '/repo', label: 'Duplicate' }
  ])
  expect(restored.projectPaths).toEqual(input.projectPaths)
  expect(spaceProjects(restored)).toEqual([
    { nodeId: 'dell', path: '/repo', label: 'Remote' },
    { nodeId: 'local', path: '/repo', label: 'Local' },
    { nodeId: 'local', path: '/legacy' }
  ])
})

it('reads a legacy workbench space without workspace projects', () => {
  const store = new SpaceStore(db, new NodeRegistry(db))
  const legacy = { id: 'legacy', name: 'Legacy', projectPaths: ['/repo'], createdAt: 1, updatedAt: 2 }
  db.prepare('INSERT INTO workbench_spaces_v2 (id, position, data_json, created_at, updated_at) VALUES (?, 1, ?, 1, 2)')
    .run(legacy.id, JSON.stringify(legacy))

  expect(store.spaces()).toContainEqual(expect.objectContaining({ ...legacy, projects: [] }))
  expect(spaceProjects(store.space(legacy.id))).toEqual([{ nodeId: 'local', path: '/repo' }])
  expect(rpcSchemas['workbenchesV2.save'].params.parse({ id: legacy.id, name: legacy.name }).projects).toEqual([])
})
