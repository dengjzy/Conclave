import type { DatabaseSync } from 'node:sqlite'
import { savedWorkbenchViewPresets, type SavedWorkbenchView, type WorkbenchSpaceV2 } from '@conclave/protocol'

export const SAVED_WORKBENCH_SCHEMA = `CREATE TABLE launch_recipes (
  space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  data_json TEXT NOT NULL,
  PRIMARY KEY (space_id, id)
);
CREATE TABLE saved_workbench_views (
  space_id TEXT NOT NULL REFERENCES workbench_spaces_v2(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  launch_recipe_id TEXT,
  data_json TEXT NOT NULL,
  PRIMARY KEY (space_id, id),
  FOREIGN KEY (space_id, launch_recipe_id) REFERENCES launch_recipes(space_id, id)
);
CREATE INDEX saved_workbench_views_recipe ON saved_workbench_views(space_id, launch_recipe_id);`

export function seedSavedWorkbenchViews(db: DatabaseSync, space: WorkbenchSpaceV2): void {
  const insert = db.prepare('INSERT INTO saved_workbench_views(space_id,id,revision,data_json) VALUES (?,?,?,?)')
  for (const [index, config] of savedWorkbenchViewPresets(space.templateId).entries()) {
    const view: SavedWorkbenchView = {
      ...config, id: `preset-${index + 1}`, spaceId: space.id, schemaVersion: 1, revision: 1,
      createdAt: space.createdAt, updatedAt: space.createdAt
    }
    insert.run(space.id, view.id, view.revision, JSON.stringify(view))
  }
}
