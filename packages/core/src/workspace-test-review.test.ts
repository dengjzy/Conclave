import { expect, it } from 'vitest'
import { legacyId, ref, retiredError, retiredWireFixture } from '../test/retired-wire-fixture'

const core = retiredWireFixture()

it('workspace.testReview', async () => {
  expect(await core.call('workspace.testReview', { ...ref, matterId: legacyId }, 'conversations')).toEqual(retiredError('workspace-panes-retired'))
})
