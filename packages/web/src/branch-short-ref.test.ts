import { expect, it } from 'vitest'
import { shortRef } from './git-refs'

it("renders local branches without the heads prefix", () => {
  expect(shortRef('refs/heads/main')).toBe('main')
  expect(shortRef('refs/heads/release/v2')).toBe('release/v2')
  expect(shortRef('refs/heads/candidate-2')).toBe('candidate-2')
})

it("keeps the remote namespace in branch choices", () => {
  expect(shortRef('refs/remotes/origin/main')).toBe('origin/main')
  expect(shortRef('refs/remotes/team/feature/v2')).toBe('team/feature/v2')
  expect(shortRef('refs/remotes/upstream/HEAD')).toBe('upstream/HEAD')
})

it("retains refs outside heads and remotes unchanged", () => {
  expect(shortRef('HEAD')).toBe('HEAD')
  expect(shortRef('main')).toBe('main')
  expect(shortRef('refs/tags/release')).toBe('refs/tags/release')
  expect(shortRef('refs/conclave/checkpoints/chat')).toBe('refs/conclave/checkpoints/chat')
})
