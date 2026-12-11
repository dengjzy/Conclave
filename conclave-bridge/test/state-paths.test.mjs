import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { configuredFile } from '../src/paths.mjs'
import { openStore } from '../src/store.mjs'

test('state and configuration use real files and reject linked parents and SQLite sidecars', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ccb-state-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const folder = join(root, 'state')
  mkdirSync(folder)
  const target = join(root, 'other')
  writeFileSync(target, 'unchanged')
  symlinkSync(folder, join(root, 'alias'), 'dir')
  assert.throws(() => openStore(join(root, 'alias', 'db.sqlite')), /real directory/)
  assert.throws(() => configuredFile(join(root, 'alias', 'config.json')), /real directory/)
  const path = join(folder, 'db.sqlite')
  const db = openStore(path)
  db.close()
  symlinkSync(target, path + '-wal')
  assert.throws(() => openStore(path), /regular files/)
})
