import { expect, it } from 'vitest'
import { node, space } from '../test/workbench-fixture'
import { spaceNodes } from './workspace-nodes'

it('includes global nodes in any space', () => {
  expect(spaceNodes([{ ...node, allowedSpaces: null }], 'other')).toHaveLength(1)
})

it('hides nodes with no admitted spaces', () => {
  expect(spaceNodes([{ ...node, allowedSpaces: [] }], space.id)).toEqual([])
})

it('preserves explicit node admission for the active space', () => {
  expect(spaceNodes([node], space.id)).toEqual([node])
})
