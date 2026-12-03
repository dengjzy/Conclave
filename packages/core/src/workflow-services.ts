import type { RpcNotificationParams } from '@conclave/protocol'
import type { NodeMesh } from './node-mesh'
import type { PeerBus } from './peer-bus'
import type { RunEngine } from './run-engine'
import { WorkflowCatalog } from './workflow-catalog'
import { WorkflowTriggers } from './workflow-triggers'
import { SavedWorkbenchViews } from './saved-workbench-views'

type Entity = RpcNotificationParams<'workbenchV2.changed'>['entity']

export class WorkflowServices {
  readonly triggers: WorkflowTriggers
  readonly savedViews: SavedWorkbenchViews

  constructor(
    readonly catalog: WorkflowCatalog,
    readonly mesh: NodeMesh,
    readonly engine: RunEngine,
    readonly peers: PeerBus,
    readonly changed: (entity: Entity, id: string) => void,
    viewChanged?: (spaceId: string) => void
  ) {
    this.savedViews = new SavedWorkbenchViews(catalog, viewChanged)
    this.triggers = new WorkflowTriggers(
      catalog,
      (input) => engine.start(input),
      (id) => changed('trigger', id)
    )
  }

  edit<T extends { id: string }>(entity: Entity, write: () => T): T {
    const record = write()
    if (entity === 'resource') this.triggers.resourceChanged(record.id)
    this.changed(entity, record.id)
    return record
  }

  remove(entity: 'resource' | 'matter' | 'workflow' | 'space', id: string): void {
    const tables = {
      resource: 'resources',
      matter: 'matters',
      workflow: 'workflows',
      space: 'workbench_spaces_v2'
    } as const
    this.catalog.remove(tables[entity], id)
    this.changed(entity, id)
  }
}
