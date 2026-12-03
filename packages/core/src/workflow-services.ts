import type { RpcNotificationParams } from '@conclave/protocol'
import type { NodeMesh } from './node-mesh'
import type { PeerBus } from './peer-bus'
import type { RunEngine } from './run-engine'
import { WorkflowCatalog } from './workflow-catalog'
import { DeliveryLedger } from './delivery-ledger'
import { Rejection } from './rejection'
import { WorkspaceToolkits } from './workspace-toolkits'
import { WorkflowTriggers } from './workflow-triggers'
import { IntakeSources } from './intake-sources'
import { SavedWorkbenchViews } from './saved-workbench-views'

type Entity = RpcNotificationParams<'workbenchV2.changed'>['entity']

export class WorkflowServices {
  readonly deliveries: DeliveryLedger
  readonly intake: IntakeSources
  readonly toolkits: WorkspaceToolkits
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
    this.deliveries = new DeliveryLedger(catalog, id => changed('matter', id), (spaceId, id, event) => {
      if (this.triggers.get(id).spaceId !== spaceId) throw new Rejection('trigger-space-mismatch')
      this.triggers.fire(id, event)
    })
    this.intake = new IntakeSources(catalog, event => this.deliveries.ingest(event))
    this.toolkits = new WorkspaceToolkits(catalog, mesh)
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
