import { randomUUID } from 'node:crypto'
import { LaunchRecipe, SavedWorkbenchView, type RpcParsedParams, type WorkbenchSpaceV2, type WorkbenchViewConfig } from '@conclave/protocol'
import { Rejection } from './rejection'
import { runInTransaction } from './sqlite-transaction'
import type { WorkflowCatalog } from './workflow-catalog'
import { queryWorkbench, validateWorkbenchView } from './workbench-query'

type SavedTable = 'saved_workbench_views' | 'launch_recipes'

export class SavedWorkbenchViews {
  constructor(private readonly catalog: WorkflowCatalog, private readonly changed: (spaceId: string) => void = () => {}) {}

  list(spaceId: string) {
    const data = this.data(this.catalog.space(spaceId))
    return this.catalog.db.prepare('SELECT data_json FROM saved_workbench_views WHERE space_id=? ORDER BY rowid').all(spaceId)
      .map(row => SavedWorkbenchView.parse(JSON.parse(String(row.data_json))))
      .map(view => ({ ...view, count: queryWorkbench(data, view, true).count }))
  }

  preview(spaceId: string, view: WorkbenchViewConfig) {
    const space = this.catalog.space(spaceId)
    this.validate(space, view)
    return queryWorkbench(this.data(space), view)
  }

  save({ id: requestedId, expectedRevision, ...input }: RpcParsedParams<'savedViews.save'>): SavedWorkbenchView {
    const id = this.saveId(requestedId, expectedRevision)
    const { db } = this.catalog
    const result = runInTransaction(db, () => {
      const space = this.catalog.space(input.spaceId)
      const previous = this.previous('saved_workbench_views', input.spaceId, id, expectedRevision)
      this.validate(space, input)
      const now = Date.now()
      const view = SavedWorkbenchView.parse({
        ...input, id, schemaVersion: 1, revision: expectedRevision + 1,
        createdAt: previous ? SavedWorkbenchView.parse(JSON.parse(String(previous.data_json))).createdAt : now,
        updatedAt: now
      })
      db.prepare(`INSERT INTO saved_workbench_views(space_id,id,revision,launch_recipe_id,data_json) VALUES (?,?,?,?,?)
        ON CONFLICT(space_id,id) DO UPDATE SET revision=excluded.revision, launch_recipe_id=excluded.launch_recipe_id, data_json=excluded.data_json`)
        .run(view.spaceId, id, view.revision, view.launchRecipeId ?? null, JSON.stringify(view))
      return view
    })
    this.changed(input.spaceId)
    return result
  }

  delete({ spaceId, id, expectedRevision }: RpcParsedParams<'savedViews.delete'>): void {
    const { db } = this.catalog
    runInTransaction(db, () => {
      this.catalog.requireSpace(spaceId)
      this.previous('saved_workbench_views', spaceId, id, expectedRevision)
      db.prepare('DELETE FROM saved_workbench_views WHERE space_id=? AND id=?').run(spaceId, id)
    })
    this.changed(spaceId)
  }

  recipes(spaceId: string): LaunchRecipe[] {
    this.catalog.requireSpace(spaceId)
    return this.catalog.db.prepare('SELECT data_json FROM launch_recipes WHERE space_id=? ORDER BY rowid').all(spaceId)
      .map(row => LaunchRecipe.parse(JSON.parse(String(row.data_json))))
  }

  saveRecipe({ id: requestedId, expectedRevision, ...input }: RpcParsedParams<'launchRecipes.save'>): LaunchRecipe {
    const id = this.saveId(requestedId, expectedRevision)
    const { db } = this.catalog
    const result = runInTransaction(db, () => {
      this.catalog.requireSpace(input.spaceId)
      const previous = this.previous('launch_recipes', input.spaceId, id, expectedRevision)
      if (input.recommendedNodeId) this.catalog.checkNode(input.recommendedNodeId, input.spaceId)
      const now = Date.now()
      const recipe = LaunchRecipe.parse({
        ...input, id, revision: expectedRevision + 1,
        createdAt: (previous && LaunchRecipe.parse(JSON.parse(String(previous.data_json))).createdAt) ?? now,
        updatedAt: now
      })
      db.prepare(`INSERT INTO launch_recipes(space_id,id,revision,data_json) VALUES (?,?,?,?)
        ON CONFLICT(space_id,id) DO UPDATE SET revision=excluded.revision, data_json=excluded.data_json`)
        .run(recipe.spaceId, id, recipe.revision, JSON.stringify(recipe))
      return recipe
    })
    this.changed(input.spaceId)
    return result
  }

  deleteRecipe({ spaceId, id, expectedRevision }: RpcParsedParams<'launchRecipes.delete'>): void {
    const { db } = this.catalog
    runInTransaction(db, () => {
      this.catalog.requireSpace(spaceId)
      this.previous('launch_recipes', spaceId, id, expectedRevision)
      if (db.prepare('SELECT 1 FROM saved_workbench_views WHERE space_id=? AND launch_recipe_id=? LIMIT 1').get(spaceId, id)) {
        throw new Rejection('launch-recipe-in-use', 'Remove the launch recipe from its saved views before deleting it')
      }
      db.prepare('DELETE FROM launch_recipes WHERE space_id=? AND id=?').run(spaceId, id)
    })
    this.changed(spaceId)
  }

  private previous(table: SavedTable, spaceId: string, id: string, expectedRevision: number) {
    const row = this.catalog.db.prepare(`SELECT revision,data_json FROM ${table} WHERE space_id=? AND id=?`).get(spaceId, id)
    const revision = Number(row?.revision ?? 0)
    if (revision !== expectedRevision) {
      throw new Rejection('saved-view-revision-conflict', revision === 0
        ? `${id} was deleted. Reload before saving again.`
        : `${id} is at revision ${revision}. Reload before saving changes based on revision ${expectedRevision}.`)
    }
    return row
  }

  private saveId(id: string | undefined, revision: number): string {
    if ((id === undefined) !== (revision === 0)) {
      throw new Rejection('saved-view-invalid-identity', 'Create with an omitted ID and revision 0, or update with the saved ID and revision')
    }
    return id ?? randomUUID()
  }

  private validate(space: WorkbenchSpaceV2, view: WorkbenchViewConfig): void {
    validateWorkbenchView(space, view)
    if (view.launchRecipeId && !this.catalog.db.prepare('SELECT 1 FROM launch_recipes WHERE space_id=? AND id=?').get(space.id, view.launchRecipeId)) {
      throw new Rejection('launch-recipe-not-found', `Unknown launch recipe ${view.launchRecipeId} in space ${space.id}`)
    }
  }

  private data(space: WorkbenchSpaceV2) {
    const paths = new Map(this.catalog.resources(space.id).flatMap(resource =>
      resource.kind === 'directory' || resource.kind === 'git_repo' ? [[resource.id, resource.uriOrPath] as const] : []))
    const diffs = new Map<string, string>()
    const rows = this.catalog.db.prepare(`SELECT matter_id,title,json_extract(metadata_json,'$.summary') AS summary
      FROM artifacts WHERE space_id=? AND matter_id IS NOT NULL AND kind='diff_summary' ORDER BY created_at DESC,id`).all(space.id)
    for (const row of rows) {
      const id = String(row.matter_id)
      if (!diffs.has(id)) diffs.set(id, typeof row.summary === 'string' ? row.summary : String(row.title))
    }
    return { space, paths, diffs, matters: this.catalog.matters(space.id) }
  }
}
