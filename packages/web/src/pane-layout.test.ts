import { expect, it } from 'vitest'
import { paneLeaves, WorkspaceTabState } from '@conclave/protocol'
import { closePane, equalPanes, initialPanes, replacePane, swapPane } from './pane-layout'

it('splits, swaps and collapses nested panes while retaining targets and the main room', () => {
  const state = initialPanes(false)
  const tree = replacePane(state.tree, 'source', first => ({
    type: 'split', axis: 'vertical', ratio: 0.4, first, second: { type: 'pane', id: 'extra', kind: 'terminal', target: '90d0ac4a-a124-48fe-a8b8-4c4f6b711053' }
  }))
  expect(paneLeaves(tree).map(p => p.id)).toEqual(['room', 'source', 'extra', 'results'])
  const moved = swapPane(tree, 'extra')
  expect(paneLeaves(moved).map(p => p.id)).toEqual(['room', 'source', 'results', 'extra'])
  const equal = equalPanes(moved)
  expect(equal).toMatchObject({ ratio: 0.5, second: { ratio: 0.5 } })
  expect(closePane(equal, 'room')).toEqual(equal)
  const collapsed = closePane(equal, 'extra')
  expect(WorkspaceTabState.parse({ ...state, tree: collapsed }).tree).toMatchObject({ second: { type: 'split' } })
})
