import { z } from 'zod'
import {
  LaunchRecipeInput, SavedWorkbenchView, SavedWorkbenchViewInput, WorkbenchViewConfig, WORKBENCH_BUILTIN_FIELD_KINDS, WORKBENCH_RELATED_FIELD_KINDS,
  WORKBENCH_SLOT_FIELD_KINDS, type RpcConnection
} from '@conclave/protocol'
import { Rejection } from './rejection'

const Empty = z.strictObject({})
const Update = SavedWorkbenchViewInput.pick({ name: true, query: true, layout: true, slots: true, launchRecipeId: true }).partial().extend({
  id: SavedWorkbenchView.shape.id,
  expectedRevision: SavedWorkbenchView.shape.revision
}).strict()
const SaveRecipe = LaunchRecipeInput.omit({ conversationId: true, spaceId: true }).strict()

export function workbenchViewToolsOverCore(
  withCore: <T>(work: (rpc: RpcConnection) => Promise<T>) => Promise<T>,
  scope: { conversationId: string; spaceId: string },
  writable: boolean
) {
  const read = [
    {
      name: 'conclave_workbench_view_list',
      readOnly: true,
      description: 'Read saved workbench views, available fields and launch recipes in this conversation’s space. Read the current revision before proposing a change.',
      input: Empty,
      call: () => withCore(async rpc => {
        const [views, launchRecipes, spaces] = await Promise.all([
          rpc.call('savedViews.list', scope), rpc.call('launchRecipes.list', scope), rpc.call('workbenchesV2.list', {})
        ])
        return {
          views,
          launchRecipes,
          fields: { builtin: WORKBENCH_BUILTIN_FIELD_KINDS, related: WORKBENCH_RELATED_FIELD_KINDS,
            custom: spaces.find(space => space.id === scope.spaceId)?.fields ?? [], renderers: WORKBENCH_SLOT_FIELD_KINDS }
        }
      })
    },
    {
      name: 'conclave_workbench_view_preview',
      readOnly: true,
      description: 'Validate a draft workbench configuration and preview up to ten matching rows and the total count.',
      input: WorkbenchViewConfig.strict(),
      call: (raw: Record<string, unknown>) => withCore(async rpc => {
        const result = await rpc.call('savedViews.preview', { ...scope, ...WorkbenchViewConfig.parse(raw) })
        return { ...result, rows: result.rows.slice(0, 10) }
      })
    }
  ]
  return !writable ? read : [...read, {
    name: 'conclave_workbench_view_update',
    readOnly: false,
    description: 'Apply changes to an existing saved view only after the user asks to apply them. Supply its currently read revision as expectedRevision. A conflict requires rereading and reconciling the user’s changes before another update. Query, layout and slots each replace their full respective section.',
    input: Update,
    call: (raw: Record<string, unknown>) => withCore(async rpc => {
      const { id, expectedRevision, name, ...patch } = Update.parse(raw)
      const view = (await rpc.call('savedViews.list', scope)).find(current => current.id === id)
      if (!view) throw new Rejection('saved-view-not-found', `No saved view ${id} in this conversation’s space`)
      return rpc.call('savedViews.save', {
        ...view, ...patch, ...scope, id, expectedRevision,
        name: name ?? view.name, nameEn: name === undefined || name === view.name ? view.nameEn : undefined
      })
    })
  }, {
    name: 'conclave_workbench_launch_recipe_save',
    readOnly: false,
    description: 'Save launch suggestions after the user asks to apply them. Create with expectedRevision 0 and an omitted ID, or update a recipe using its current ID and revision from the view list. A view can reference the returned recipe ID.',
    input: SaveRecipe,
    call: (raw: Record<string, unknown>) => withCore(rpc => rpc.call('launchRecipes.save', { ...SaveRecipe.parse(raw), ...scope }))
  }]
}
