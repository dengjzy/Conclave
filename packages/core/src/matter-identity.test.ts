import { expect, it } from 'vitest'
import { roundtripMatter } from '../test/workflow-roundtrip-fixture'

it('keeps a Unicode title verbatim', () => {
  const fields = { title: '修复登录超时' }
  expect(roundtripMatter(fields)).toMatchObject(fields)
})

it('retains a caller-assigned historical UUID', () => {
  const fields = { id: 'd11d96b3-59b9-4c99-89c0-6bb2265eb0e2' }
  expect(roundtripMatter(fields)).toMatchObject(fields)
})

it('retains a custom item kind', () => {
  const fields = { kind: 'release-note' }
  expect(roundtripMatter(fields)).toMatchObject(fields)
})
