import { z } from 'zod'
import { LaunchRecipe, SavedWorkbenchView, WorkbenchViewConfig, WorkbenchViewRow } from './saved-workbench-view'
import { SpaceId } from './workbench'

const space = z.object({ spaceId: SpaceId, conversationId: z.string().uuid().optional() })
const count = z.number().int().nonnegative()
const expectedRevision = count
const removed = z.object({ ok: z.literal(true) })

export const SavedWorkbenchViewInput = SavedWorkbenchView.omit({ revision: true, createdAt: true, updatedAt: true })
  .partial({ id: true, schemaVersion: true })
  .extend({ expectedRevision, conversationId: space.shape.conversationId })

export const WorkbenchViewPreviewInput = WorkbenchViewConfig.extend(space.shape)

export const LaunchRecipeInput = LaunchRecipe.omit({ revision: true, createdAt: true, updatedAt: true })
  .partial({ id: true })
  .extend({ expectedRevision, conversationId: space.shape.conversationId })

export const savedWorkbenchRpcMethods = {
  'savedViews.list': { params: space, result: z.array(SavedWorkbenchView.extend({ count })) },
  'savedViews.preview': { params: WorkbenchViewPreviewInput, result: z.object({ rows: z.array(WorkbenchViewRow), count }) },
  'savedViews.save': { params: SavedWorkbenchViewInput, result: SavedWorkbenchView },
  'savedViews.delete': {
    params: space.extend({ id: SavedWorkbenchView.shape.id, expectedRevision: SavedWorkbenchView.shape.revision }),
    result: removed
  },
  'launchRecipes.list': { params: space, result: z.array(LaunchRecipe) },
  'launchRecipes.save': { params: LaunchRecipeInput, result: LaunchRecipe },
  'launchRecipes.delete': {
    params: space.extend({ id: LaunchRecipe.shape.id, expectedRevision: LaunchRecipe.shape.revision }),
    result: removed
  }
}

export const savedWorkbenchNotifications = {
  'savedViews.changed': z.object({ spaceId: SpaceId })
}
