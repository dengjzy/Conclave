import { expect, it } from 'vitest'
import { render } from '../../test/workbench-fixture'
import { SpaceFormDialog } from './SpaceFormDialog'
import { useCore } from '../core-store'

it('labels the node dialog and renders its editor', () => {
  expect(render(SpaceFormDialog, { title: 'Pair a node', close: () => {}, children: 'Node fields' })).toMatch(/aria-label="Pair a node".*Node fields/s)
})

it('shows a failed live node save inline', () => {
  useCore.setState({ error: 'node-not-in-space' })
  expect(render(SpaceFormDialog, { title: 'Edit', close: () => {}, children: null })).toContain('role="alert">node-not-in-space')
})
