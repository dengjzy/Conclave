import { expect, it } from 'vitest'
import { roundtripResource } from '../test/workflow-roundtrip-fixture'

it('round-trips repository worktree access', () => {
  const fields = { kind: 'git_repo', uriOrPath: '/projects/app', defaultAccess: 'worktree' }
  expect(roundtripResource(fields)).toMatchObject(fields)
})

it('round-trips a local content directory', () => {
  const fields = { kind: 'directory', uriOrPath: '/media/inbox', defaultAccess: 'in_place' }
  expect(roundtripResource(fields)).toMatchObject(fields)
})

it('round-trips a database URI with read-only access', () => {
  const fields = { kind: 'database', uriOrPath: 'sqlite:///reports.db', defaultAccess: 'read_only' }
  expect(roundtripResource(fields)).toMatchObject(fields)
})

it('round-trips an external reference URI', () => {
  const fields = { kind: 'remote_ref', uriOrPath: 'https://example.org/releases' }
  expect(roundtripResource(fields)).toMatchObject(fields)
})
