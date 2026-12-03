import { useId, useState, type FormEvent, type ReactNode } from 'react'
import {
  DATABASE_CONNECTOR_EXAMPLE, Node, ResourceInput, ResourceKind, ResourceAccess, TriggerInput, WorkflowDefinition,
  type NodeLease, type NodeTransport, type Resource, ResourceConnector, type RpcConnection, type TriggerRule
} from '@conclave/protocol'
import { useActiveSpace, useCore, perform, refreshSpace, saveWorkbench } from '../core-store'
import { askConfirm } from '../confirm-dialog'
import { spaceNodes } from '../matter-board'
import { t } from '../i18n'
import { nodeCapacity, nodeTransportText, saveDefaultNode, useFederationSupported } from '../workspace-nodes'
import { Segmented } from './SettingsControls'
import { NodeCardActions, NodeCardSummary } from './NodeCard'
import { PlusIcon, PencilIcon, TrashIcon } from './icons'
import './nodes-hub.css'
import { SpaceLinks } from './WorkbenchForm'
import { TriggerSource, WorkflowFields } from './WorkflowStepBuilder'
import './workflow-settings.css'

const value = (form: FormData, key: string) => String(form.get(key) ?? '').trim()
const jsonText = (data: unknown) => JSON.stringify(data, null, 2)

function resourceKindLabel(kind: Resource['kind']): string {
  if (kind === 'git_repo') return t('WorkflowSettings.kindRepo')
  if (kind === 'directory') return t('WorkflowSettings.kindDir')
  if (kind === 'database') return t('WorkflowSettings.kindDb')
  return t('WorkflowSettings.kindRemote')
}

function resourceAccessLabel(access: Resource['defaultAccess']): string {
  if (access === 'worktree') return t('WorkflowSettings.accessWorktree')
  if (access === 'in_place') return t('WorkflowSettings.accessInPlace')
  return t('WorkflowSettings.accessReadOnly')
}

type RecordCatalog<T> = {
  add: () => void
  edit: (record: T) => void
  erase: (record: T) => void
  busy: boolean
  editor: ReactNode
  closeEditor: () => void
}

type RecordProps<T> = {
  kind: string
  title: string
  records: readonly T[]
  name: (record: T) => string
  summary: (record: T) => ReactNode
  actions?: (record: T) => ReactNode
  addLabel?: ReactNode
  initiallyEdit?: boolean
  renderRecords?: (edit: (record: T) => void, erase: (record: T) => void, busy: boolean) => ReactNode
  renderCatalog?: (catalog: RecordCatalog<T>) => ReactNode
  removable?: (record: T) => boolean
  fields: (record: T | undefined) => ReactNode
  save: (rpc: RpcConnection, form: FormData, id: string, record?: T) => Promise<unknown>
  remove: (rpc: RpcConnection, record: T) => Promise<unknown>
  refresh: () => void | Promise<void>
  onCreated?: (id: string) => void
}

function RecordList<T extends { id: string }>({ kind, title, records, name, summary, actions, addLabel, initiallyEdit, renderRecords, renderCatalog, removable, fields, save, remove, refresh, onCreated }: RecordProps<T>) {
  const [edit, setEdit] = useState<{ id: string; record?: T; focus?: boolean } | undefined>(() => initiallyEdit
    ? { id: records[0]?.id ?? crypto.randomUUID(), record: records[0] } : undefined)
  const beginEdit = (record?: T) => {
    setFormError('')
    setEdit({ record, id: record?.id ?? crypto.randomUUID(), focus: true })
  }
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || !edit) return
    const form = new FormData(event.currentTarget)
    setFormError('')
    setBusy(true)
    try {
      if (await perform((rpc) => save(rpc, form, edit.id, edit.record))) {
        setEdit(undefined)
        await refresh()
        if (!edit.record) onCreated?.(edit.id)
      }
    } catch (error) {
      setFormError(t('WorkflowSettings.invalidJson', { detail: error instanceof Error ? error.message : String(error) }))
    } finally { setBusy(false) }
  }
  const erase = async (record: T) => {
    if (!await askConfirm({ message: t('WorkflowSettings.deleteNamed', { name: name(record) }), danger: true })) return
    if (await perform((rpc) => remove(rpc, record))) refresh()
  }
  const closeEditor = () => { if (!busy) setEdit(undefined) }
  const editor = edit && (
        <form className="workflow-settings-form" aria-label={title} data-testid={kind + '-form'}
          data-compact={Boolean(initiallyEdit && edit.record && !edit.focus)} key={edit.id} onSubmit={(event) => void submit(event)}>
          <label>{t('WorkflowSettings.name')}
            <input className="input" name="name" data-testid={kind + '-name'} required maxLength={kind === 'resource' ? 120 : 80} defaultValue={edit.record && name(edit.record)} autoFocus={edit.focus} />
          </label>
          {fields(edit.record)}
          {formError && <p className="workflow-form-error" role="alert">{formError}</p>}
          <footer>
            {initiallyEdit && <button type="button" className="button" data-testid="workflow-show-json" onClick={event => {
              const details = event.currentTarget.form?.querySelector<HTMLDetailsElement>('.workflow-advanced')
              if (!details) return
              details.open = true
              details.querySelector('summary')?.focus({ preventScroll: true })
              details.scrollIntoView({ block: 'start' })
            }}>{t('WorkflowSettings.viewJson')}</button>}
            <button type="button" className="button ghost" disabled={busy} onClick={closeEditor}>{t('ConfirmDialog.cancel')}</button>
            <button className="button primary" data-testid={kind + '-save'} type="submit" disabled={busy}>
              {t(initiallyEdit ? 'WorkflowSettings.save' : 'FileEditor.save')}
            </button>
          </footer>
        </form>
  )
  if (renderCatalog) return renderCatalog({ add: () => beginEdit(), edit: beginEdit, erase: record => void erase(record), busy, editor, closeEditor })
  return (
    <section className={'workflow-settings-group ' + kind + '-catalog'} aria-label={title} data-testid={kind + '-list'}>
      <header>
        <h3>{title}</h3>
        <button type="button" className="button" data-testid={kind + '-new'} disabled={busy} onClick={() => beginEdit()}>
          {addLabel ?? t('WorkflowSettings.add')}
        </button>
      </header>
      {renderRecords ? renderRecords(beginEdit, record => void erase(record), busy || Boolean(edit)) : records.map((record) => (
        <div key={record.id} className="settings-row" data-node-id={kind === 'node' ? record.id : undefined}>
          <div className="settings-row-text">
            <span className="settings-row-label">{name(record)}</span>
            <div className="settings-row-description">{summary(record)}</div>
          </div>
          <div className="settings-row-control">
            {actions?.(record)}
            <button type="button" className="button ghost" data-testid={kind + '-edit'} disabled={busy} onClick={() => beginEdit(record)}>{t('WorkflowSettings.edit')}</button>
            {(!removable || removable(record)) && <button type="button" className="button ghost" data-testid={kind + '-delete'} disabled={busy} onClick={() => void erase(record)}>{t('ConfirmDialog.delete')}</button>}
          </div>
        </div>
      ))}
      {editor}
    </section>
  )
}

function LeaseRow({ lease, nodeLabel }: { lease: NodeLease; nodeLabel: string }) {
  const [note, setNote] = useState('')
  const [status, setStatus] = useState('')
  const verify = async () => {
    const result = await perform((rpc) => rpc.call('nodes.verifyLease', { leaseId: lease.id }))
    if (result) {
      setStatus(result.released ? '' : t('WorkflowSettings.stillHeld'))
      void refreshSpace()
    }
  }
  const release = async () => {
    if (!note.trim() || !await askConfirm({ message: t('WorkflowSettings.confirmRelease', { node: lease.nodeId }), danger: true, confirmLabel: t('WorkflowSettings.release') })) return
    if (await perform((rpc) => rpc.call('nodes.forceReleaseLease', { leaseId: lease.id, note: note.trim() }))) await refreshSpace()
  }
  return (
    <div className="workflow-settings-form">
      <div className="workflow-lease-head">
        <strong>{nodeLabel}</strong>
        <span className="muted">{lease.nodeId}</span>
        <span className="matter-tag">{lease.holderLabel}</span>
        <span className="matter-tag" data-status={lease.status}>{t(`Nodes.lease.${lease.status}`)}</span>
      </div>
      <label>{t('WorkflowSettings.reason')}
        <input className="input" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
      </label>
      <footer>
        <button type="button" className="button" onClick={() => void verify()}>{t('WorkflowSettings.verify')}</button>
        <button type="button" className="button" disabled={!note.trim()} onClick={() => void release()}>{t('WorkflowSettings.release')}</button>
      </footer>
      {status && <span role="status">{status}</span>}
    </div>
  )
}

function defaultTransportFor(kind: NodeTransport['kind'], prev?: NodeTransport): NodeTransport {
  if (kind === 'local') return { kind: 'local' }
  if (kind === 'ssh') return prev?.kind === 'ssh' ? prev : { kind: 'ssh', host: '', port: 22 }
  if (kind === 'http') return prev?.kind === 'http' ? prev : { kind: 'http', url: 'http://127.0.0.1:8787' }
  if (kind === 'core') return prev?.kind === 'core' ? prev : { kind: 'core', url: '' }
  return prev?.kind === 'custom_command' ? prev : { kind: 'custom_command', command: '', args: [] }
}

function NodeFields({ node, spaceId, remote }: { node?: Node; spaceId: string; remote: boolean }) {
  const transportLabelId = useId()
  const federation = useFederationSupported()
  const isLocalId = node?.id === 'local'
  const [transport, setTransport] = useState<NodeTransport>(node?.transport ?? defaultTransportFor(remote ? 'ssh' : federation ? 'core' : 'local'))
  const [allSpaces, setAllSpaces] = useState<boolean>(node ? node.allowedSpaces === null : false)
  const extrasJson = jsonText({
    capabilities: node?.capabilities ?? [],
    mcpServices: node?.mcpServices ?? [],
    idleProbe: node?.idleProbe ?? null
  })

  return (
    <>
      <input type="hidden" name="transport" value={jsonText(transport)} />
      <input type="hidden" name="allowedSpaces" value={jsonText(allSpaces ? null : node?.allowedSpaces ?? [spaceId])} />
      {!isLocalId && (
        <div className="workflow-field-group">
          <span id={transportLabelId} className="workflow-field-title">{t('WorkflowSettings.transport')}</span>
          <Segmented
            labelId={transportLabelId}
            value={transport.kind}
            options={[
              ...(federation ? [{ value: 'core' as const, label: t('Nodes.coreTransport') }] : []),
              { value: 'local', label: t('WorkflowSettings.transportLocal') },
              { value: 'ssh', label: t('WorkflowSettings.transportSsh') },
              { value: 'http', label: t('WorkflowSettings.transportHttp') },
              { value: 'custom_command', label: t('WorkflowSettings.transportCmd') }
            ]}
            onChange={(next) => setTransport(defaultTransportFor(next, transport))}
          />
        </div>
      )}

      {transport.kind === 'core' && (
        <div className="workflow-step-grid">
          <label className="workflow-step-span">{t('Nodes.coreUrl')}
            <input className="input" data-testid="node-core-url" type="url" required value={transport.url} placeholder="http://127.0.0.1:43552" onChange={e => setTransport({ ...transport, url: e.target.value })} />
          </label>
          <label className="workflow-step-span">{t('Nodes.coreToken')}
            <input className="input" data-testid="node-core-token" type="password" name="token" autoComplete="new-password" required={!node?.hasCredential}
              placeholder={node?.hasCredential ? t('McpSettingsSection.alreadySetLeaveEmptyToKeep') : undefined} />
          </label>
        </div>
      )}

      {transport.kind === 'ssh' && (
        <div className="workflow-step-grid">
          <label>{t('WorkflowSettings.sshHost')}
            <input className="input" data-testid="node-ssh-host" required value={transport.host} placeholder="dev-box.local" onChange={(e) => setTransport({ ...transport, host: e.target.value })} />
          </label>
          <label>{t('WorkflowSettings.sshUser')}
            <input className="input" value={transport.user ?? ''} onChange={(e) => setTransport({ ...transport, user: e.target.value || undefined })} />
          </label>
          <label>{t('WorkflowSettings.sshPort')}
            <input className="input" type="number" min={1} max={65535} value={transport.port ?? ''} placeholder="22" onChange={(e) => setTransport({ ...transport, port: e.target.value ? Number(e.target.value) : undefined })} />
          </label>
          <label>{t('WorkflowSettings.sshIdentity')}
            <input className="input" value={transport.identityFile ?? ''} placeholder="~/.ssh/id_ed25519" onChange={(e) => setTransport({ ...transport, identityFile: e.target.value || undefined })} />
          </label>
          <label className="workflow-step-span">{t('WorkflowSettings.sshCwd')}
            <input className="input" value={transport.defaultCwd ?? ''} placeholder="/home/user/workspace" onChange={(e) => setTransport({ ...transport, defaultCwd: e.target.value || undefined })} />
          </label>
        </div>
      )}

      {transport.kind === 'http' && (
        <div className="workflow-step-grid">
          <label className="workflow-step-span">{t('WorkflowSettings.httpUrl')}
            <input className="input" data-testid="node-http-url" type="url" required value={transport.url} placeholder="http://127.0.0.1:8787" onChange={(e) => setTransport({ ...transport, url: e.target.value })} />
          </label>
          <label className="workflow-step-span">{t('WorkflowSettings.credentialKey')}
            <input className="input" value={transport.credentialKey ?? ''} placeholder="CONCLAVE_NODE_TOKEN" onChange={(e) => setTransport({ ...transport, credentialKey: e.target.value || undefined })} />
          </label>
        </div>
      )}

      {transport.kind === 'custom_command' && (
        <div className="workflow-step-grid">
          <label>{t('WorkflowSettings.customCommand')}
            <input className="input mono" required value={transport.command} onChange={(e) => setTransport({ ...transport, command: e.target.value })} />
          </label>
          <label>{t('WorkflowSettings.customArgs')}
            <input className="input mono" value={transport.args.join(' ')} onChange={(e) => setTransport({ ...transport, args: e.target.value.split(/\s+/).filter(Boolean) })} />
          </label>
        </div>
      )}

      <div className="workflow-step-grid">
        <label>{t('WorkflowSettings.leaseMode')}
          <select className="input" data-testid="node-lease-mode" name="leaseMode" defaultValue={node?.leaseMode ?? 'shared'}>
            <option value="shared">{t('WorkflowSettings.shared')}</option>
            <option value="exclusive">{t('WorkflowSettings.exclusive')}</option>
          </select>
        </label>
        <label>{t('WorkflowSettings.concurrency')}
          <input className="input" data-testid="node-concurrency" name="concurrency" type="number" required min={1} max={64} defaultValue={node?.maxConcurrency ?? 4} />
        </label>
      </div>

      <label className="workflow-check">
        <input type="checkbox" name="supportsAgentHost" defaultChecked={node?.supportsAgentHost ?? true} />
        <span>{t('WorkflowSettings.supportsAgentHost')}</span>
      </label>
      <label className="workflow-check">
        <input type="checkbox" checked={allSpaces} onChange={(e) => setAllSpaces(e.target.checked)} />
        <span>{t('WorkflowSettings.allSpaces')}</span>
      </label>

      <details>
        <summary>{t('WorkflowSettings.nodeConfig')}</summary>
        <label>{t('WorkflowSettings.mountRoot')}
          <input className="input" name="sharedMountRoot" defaultValue={node?.sharedMountRoot ?? ''} />
        </label>
        <label>{t('WorkflowSettings.rawJson')}
          <textarea className="input mono" name="config" spellCheck={false} rows={6} defaultValue={extrasJson} />
        </label>
      </details>
    </>
  )
}

function DrawerNodeCards({ nodes, edit, erase, busy }: {
  nodes: Node[]
  edit: (node: Node) => void
  erase: (node: Node) => void
  busy: boolean
}) {
  const { space } = useActiveSpace()
  const occupancy = useCore(s => s.nodeOccupancy)
  const [switching, setSwitching] = useState(false)
  const current = nodes.find(node => node.id === space.defaultNodeId && node.transport.kind !== 'core')
  const selectNode = async (node: Node) => {
    if (current?.id === node.id) return
    setSwitching(true)
    try { await saveDefaultNode(space, node.id) } finally { setSwitching(false) }
  }
  return (
    <>
      <div className="drawer-node-grid" role="group" aria-label={t('Nodes.switchDefault')}>
        {nodes.map(node => {
          const selected = node.id === current?.id
          return (
            <div key={node.id} className="settings-row drawer-node-card" data-node-id={node.id} data-selected={selected}>
              <button className="drawer-node-choice" type="button" data-testid="node-choice" data-node-id={node.id}
                aria-pressed={selected} disabled={busy || switching || node.transport.kind === 'core'} onClick={() => void selectNode(node)}>
                <strong>{node.label}</strong>
                <span className="node-badge">{t(selected ? 'Nodes.defaultRun' : node.transport.kind === 'core' ? (node.hasCredential ? 'Nodes.credentialReady' : 'Nodes.credentialMissing') : 'Nodes.standby')}</span>
                <span className="drawer-node-status"><span className="node-dot" data-status={node.status} data-held={Boolean(occupancy[node.id])} />
                  {t(`Matter.node${node.status}`)} · {nodeTransportText(node)} · {t(node.leaseMode === 'exclusive' ? 'WorkflowSettings.exclusive' : 'WorkflowSettings.shared')}
                </span>
              </button>
              {!selected && <div className="drawer-node-actions">
                <button className="tool-button" type="button" aria-label={t('WorkflowSettings.edit')} title={t('WorkflowSettings.edit')}
                  data-testid="node-edit" disabled={busy} onClick={() => edit(node)}><PencilIcon /></button>
                {node.id !== 'local' && <button className="tool-button" type="button" aria-label={t('ConfirmDialog.delete')} title={t('ConfirmDialog.delete')}
                  data-testid="node-delete" disabled={busy} onClick={() => erase(node)}><TrashIcon /></button>}
              </div>}
            </div>
          )
        })}
      </div>
      {current && <div className="drawer-node-detail" key={current.id} data-testid="node-detail">
        <div className="drawer-node-detail-actions"><NodeCardActions node={current} /></div>
        <button type="button" className="drawer-node-parameters" data-testid="node-edit" aria-label={t('Nodes.editParameters')} disabled={busy}
          onClick={() => edit(current)}>
          <span><small>{t('WorkflowSettings.transport')}</small><span>{nodeTransportText(current)} <PencilIcon /></span></span>
          <span><small>{t('WorkflowSettings.leaseMode')}</small><span>{nodeCapacity(current, occupancy[current.id] ?? 0)} <PencilIcon /></span></span>
        </button>
      </div>}
    </>
  )
}

export function NodeCatalog({ nodes, drawer = false, renderCatalog, onNodeCreated }: {
  nodes: Node[]
  drawer?: boolean
  renderCatalog?: (catalog: RecordCatalog<Node>) => ReactNode
  onNodeCreated?: (id: string) => void
}) {
  const { space: { id: spaceId } } = useActiveSpace()
  return (
      <RecordList<Node>
        kind="node"
        title={t(drawer ? 'Nodes.spaceNodes' : 'WorkflowSettings.nodeList')}
        records={nodes}
        name={(n) => n.label}
        addLabel={<><PlusIcon />{t(drawer ? 'Nodes.addRemote' : 'Nodes.add')}</>}
        renderRecords={drawer ? (edit, erase, busy) => <DrawerNodeCards nodes={nodes} edit={edit} erase={erase} busy={busy} /> : undefined}
        renderCatalog={renderCatalog}
        summary={(n) => <NodeCardSummary node={n} />}
        actions={(n) => <NodeCardActions node={n} />}
        removable={(n) => n.id !== 'local'}
        refresh={refreshSpace}
        onCreated={onNodeCreated ? id => onNodeCreated('node-' + id) : undefined}
        fields={(n) => <NodeFields node={n} spaceId={spaceId} remote={drawer} />}
        save={(rpc, form, id, n) => rpc.call('nodes.save', { ...Node.parse({
          ...n,
          ...Node.pick({ capabilities: true, mcpServices: true, idleProbe: true }).parse(JSON.parse(value(form, 'config'))),
          transport: JSON.parse(value(form, 'transport')),
          allowedSpaces: JSON.parse(value(form, 'allowedSpaces')),
          supportsAgentHost: form.has('supportsAgentHost'),
          sharedMountRoot: value(form, 'sharedMountRoot') || null,
          id: n?.id ?? 'node-' + id,
          label: value(form, 'name'),
          leaseMode: value(form, 'leaseMode'),
          maxConcurrency: Number(value(form, 'concurrency'))
        }), ...(value(form, 'token') ? { token: value(form, 'token') } : {}) })}
        remove={(rpc, n) => rpc.call('nodes.delete', { id: n.id })}
      />
  )
}

export function NodeLeases({ nodes, nodeId, hideEmpty = false }: { nodes: Node[]; nodeId?: string; hideEmpty?: boolean }) {
  const { space: { id: spaceId } } = useActiveSpace()
  const runs = useCore((s) => s.runs)
  const owners = new Set(runs.filter(run => run.spaceId === spaceId).map(run => run.id))
  const spaceLeases = useCore((s) => s.leases).filter(lease => lease.status !== 'released' && owners.has(lease.runId))
  const leases = nodeId ? spaceLeases.filter(lease => lease.nodeId === nodeId) : spaceLeases
  if (hideEmpty && !leases.length) return null
  return (
      <section className="workflow-settings-group" data-testid="node-leases">
        <h3>{t('WorkflowSettings.leases')}</h3>
        {leases.length === 0 && <p className="muted">{t(spaceLeases.length ? 'Nodes.noNodeLeases' : 'WorkflowSettings.noLeases')}</p>}
        {leases.map((lease) => (
          <LeaseRow
            key={lease.id}
            lease={lease}
            nodeLabel={nodes.find((n) => n.id === lease.nodeId)?.label ?? lease.nodeId}
          />
        ))}
      </section>
  )
}

export function NodeSettings({ drawer = false }: { drawer?: boolean } = {}) {
  const { space: { id: spaceId } } = useActiveSpace()
  const nodes = spaceNodes(useCore((s) => s.nodes), spaceId)
  return (
    <div key={spaceId} className={drawer ? 'drawer-catalogs' : undefined}>
      <NodeCatalog nodes={nodes} drawer={drawer} />
      <NodeLeases nodes={nodes} hideEmpty={drawer} />
    </div>
  )
}

function ResourceFields({ record, nodes }: { record?: Resource; nodes: Node[] }) {
  const [kind, setKind] = useState<Resource['kind']>(record?.kind ?? 'directory')
  const [connectorBase, setConnectorBase] = useState(record?.connector ?? null)
  const [mcpServerName, setMcpServerName] = useState(record?.connector?.mcpServerName ?? '')
  const [mcpHttpUrl, setMcpHttpUrl] = useState(record?.connector?.mcpHttpUrl ?? '')
  const [readTools, setReadTools] = useState(record?.connector?.readOnlyRules?.map((r) => r.tool).join(', ') ?? '')
  const [connectorJson, setConnectorJson] = useState(() => jsonText(record?.connector ?? null))

  const setConnectorFields = (connector: ResourceConnector | null) => {
    setConnectorBase(connector)
    setMcpServerName(connector?.mcpServerName ?? '')
    setMcpHttpUrl(connector?.mcpHttpUrl ?? '')
    setReadTools(connector?.readOnlyRules?.map(rule => rule.tool).join(', ') ?? '')
  }

  const updateConnectorFromFields = (nextName: string, nextUrl: string, nextTools: string) => {
    const names = new Set(nextTools.split(/[,，]/).map(name => name.trim()).filter(Boolean))
    const rules = [...names].flatMap(tool => {
      const existing = connectorBase?.readOnlyRules?.filter(rule => rule.tool === tool)
      return existing?.length ? existing : [{ tool, strictArgs: true, args: {} }]
    })
    const next: ResourceConnector = {
      ...connectorBase,
      mcpServerName: nextName.trim() || undefined,
      mcpHttpUrl: nextUrl.trim() || undefined,
      readOnlyRules: rules.length || connectorBase?.readOnlyRules ? rules : undefined
    }
    setConnectorJson(Object.values(next).some(field => field !== undefined) ? jsonText(next) : 'null')
  }

  const editConnectorJson = (text: string) => {
    setConnectorJson(text)
    try {
      const parsed = ResourceConnector.nullable().safeParse(JSON.parse(text))
      if (parsed.success) setConnectorFields(parsed.data)
    } catch {
      // Incomplete JSON stays editable until it parses.
    }
  }

  return (
    <>
      <div className="workflow-step-grid">
        <label>{t('WorkflowSettings.kind')}
          <select
            className="input"
            name="kind"
            data-testid="resource-kind"
            value={kind}
            onChange={(e) => {
              const found = ResourceKind.options.find((opt) => opt === e.target.value)
              if (found) setKind(found)
            }}
          >
            {ResourceKind.options.map((k) => <option key={k} value={k}>{resourceKindLabel(k)}</option>)}
          </select>
        </label>
        <label>{t('WorkflowSettings.mountNode')}
          <select className="input" name="node" data-testid="resource-node" defaultValue={record?.nodeId ?? 'local'}>
            {nodes.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
          </select>
        </label>
      </div>
      <label>{t('WorkflowSettings.path')}
        <input
          className="input"
          required
          name="path" data-testid="resource-path"
          placeholder={kind === 'database' ? 'sqlite:///path/to/data.db' : kind === 'remote_ref' ? 'https://...' : '/path/to/workspace'}
          defaultValue={record?.uriOrPath}
        />
      </label>
      <label>{t('WorkflowSettings.access')}
        <select className="input" name="access" data-testid="resource-access" defaultValue={record?.defaultAccess ?? 'read_only'}>
          {ResourceAccess.options.map((a) => <option key={a} value={a}>{resourceAccessLabel(a)}</option>)}
        </select>
      </label>
      <details open={kind === 'database'}>
        <summary>{t('WorkflowSettings.connector')}</summary>
        <div className="workflow-step-grid">
          <label>{t('WorkflowSettings.mcpServerName')}
            <input
              className="input"
              data-testid="resource-mcp-server"
              value={mcpServerName}
              placeholder="reporting-db"
              onChange={(e) => {
                setMcpServerName(e.target.value)
                updateConnectorFromFields(e.target.value, mcpHttpUrl, readTools)
              }}
            />
          </label>
          <label>{t('WorkflowSettings.mcpReadOnlyTools')}
            <input
              className="input"
              data-testid="resource-read-tools"
              value={readTools}
              placeholder="list_tables, query"
              onChange={(e) => {
                setReadTools(e.target.value)
                updateConnectorFromFields(mcpServerName, mcpHttpUrl, e.target.value)
              }}
            />
          </label>
          <label className="workflow-step-span">{t('WorkflowSettings.mcpHttpUrl')}
            <input
              className="input"
              type="url"
              data-testid="resource-mcp-url"
              value={mcpHttpUrl}
              placeholder="http://127.0.0.1:9000/mcp"
              onChange={(e) => {
                setMcpHttpUrl(e.target.value)
                updateConnectorFromFields(mcpServerName, e.target.value, readTools)
              }}
            />
          </label>
        </div>
        <button
          className="button ghost"
          type="button"
          onClick={() => {
            setConnectorFields(DATABASE_CONNECTOR_EXAMPLE)
            setConnectorJson(jsonText(DATABASE_CONNECTOR_EXAMPLE))
          }}
        >
          {t('WorkflowSettings.dbExample')}
        </button>
        <details>
          <summary>{t('WorkflowSettings.rawJson')}</summary>
          <label>{t('WorkflowSettings.connector')}
            <textarea className="input mono" name="connector" data-testid="resource-connector-json" rows={5} value={connectorJson} onChange={(e) => editConnectorJson(e.target.value)} />
          </label>
          <label>{t('WorkflowSettings.metadata')}
            <textarea className="input mono" name="metadata" spellCheck={false} rows={3} defaultValue={jsonText(record?.metadata ?? {})} />
          </label>
        </details>
      </details>
    </>
  )
}

export function ResourceSettings() {
  const { space } = useActiveSpace()
  const resources = useCore((s) => s.resources).filter(resource => resource.spaceId === null || resource.spaceId === space.id)
  const nodes = spaceNodes(useCore(s => s.nodes), space.id)
  const [pendingMounts, setPendingMounts] = useState<string[] | null>(null)
  const bind = async (resourceIds: string[]) => {
    setPendingMounts(resourceIds)
    try {
      await saveWorkbench(space.id, { resourceIds })
    } finally {
      setPendingMounts(null)
    }
  }
  return (
    <>
      <RecordList<Resource>
        key={space.id}
        kind="resource"
        title={t('WorkflowSettings.resourceList')}
        records={resources}
        name={(r) => r.label}
        summary={(resource) => (
          <div className="resource-summary" data-resource-kind={resource.kind}>
            <span>{resource.uriOrPath}</span>
            <span>{[resourceKindLabel(resource.kind), nodes.find(node => node.id === resource.nodeId)?.label ?? resource.nodeId, resourceAccessLabel(resource.defaultAccess)].join(' · ')}</span>
          </div>
        )}
        refresh={refreshSpace}
        fields={(record) => <ResourceFields record={record} nodes={nodes} />}
        save={(rpc, form, id, record) => rpc.call('resources.save', ResourceInput.parse({
          id,
          spaceId: record ? record.spaceId : space.id,
          label: value(form, 'name'),
          kind: value(form, 'kind'),
          uriOrPath: value(form, 'path'),
          nodeId: value(form, 'node'),
          defaultAccess: value(form, 'access'),
          connector: JSON.parse(value(form, 'connector') || 'null'),
          metadata: JSON.parse(value(form, 'metadata') || '{}')
        }))}
        remove={(rpc, r) => rpc.call('resources.delete', { id: r.id })}
      />
      {resources.length > 0 && (
        <section className="resource-bindings" data-testid="resource-bindings">
          <SpaceLinks title={t('WorkflowSettings.defaultResources')} rows={resources} value={pendingMounts ?? space.resourceIds} disabled={pendingMounts !== null} change={ids => void bind(ids)} />
        </section>
      )}
    </>
  )
}

export function WorkflowSettings({ drawer = false }: { drawer?: boolean } = {}) {
  const { space } = useActiveSpace()
  const spaceId = space.id
  const workflows = useCore((s) => s.workflows)
  const triggers = useCore((s) => s.triggers)
  const matters = useCore((s) => s.matters)
  const resources = useCore((s) => s.resources)
  const nodes = spaceNodes(useCore(s => s.nodes), spaceId).filter(node => node.transport.kind !== 'core')
  const completionEnabled = useCore(s => s.rpc?.features.includes('workflow-completion-stage') ?? false)
  return (
    <div key={spaceId} className={drawer ? 'drawer-catalogs' : undefined}>
      <RecordList<WorkflowDefinition>
        kind="workflow"
        title={t(drawer ? 'WorkflowSettings.builder' : 'WorkflowSettings.workflowList')}
        initiallyEdit={drawer}
        records={workflows}
        name={(w) => w.name}
        summary={(w) => [w.steps.map((s) => s.title).join(' → '), w.peerPolicy?.enabled ? 'Peer Bus' : ''].filter(Boolean).join(' · ')}
        refresh={refreshSpace}
        fields={(w) => (
          <WorkflowFields
            workflow={w}
            nodes={nodes}
            defaultNodeId={nodes.some(node => node.id === space.defaultNodeId) ? space.defaultNodeId : 'local'}
            stages={completionEnabled && w?.spaceId !== null ? space.stages : undefined}
          />
        )}
        save={(rpc, form, id, w) => rpc.call('workflows.save', WorkflowDefinition.parse({
          id: w?.id ?? 'wf-' + id,
          spaceId: w ? w.spaceId : spaceId,
          name: value(form, 'name'),
          description: value(form, 'description'),
          onSuccessStage: form.has('onSuccessStage') ? value(form, 'onSuccessStage') || undefined : w?.onSuccessStage,
          steps: JSON.parse(value(form, 'steps')),
          peerPolicy: JSON.parse(value(form, 'peerPolicy'))
        }))}
        remove={(rpc, w) => rpc.call('workflows.delete', { id: w.id })}
      />
      <RecordList<TriggerRule>
        kind="trigger"
        title={t('WorkflowSettings.triggers')}
        records={triggers}
        name={(r) => r.name}
        summary={(r) => [
          workflows.find((w) => w.id === r.workflowId)?.name ?? r.workflowId,
          r.source.kind,
          t(r.enabled ? 'WorkflowSettings.enabled' : 'WorkflowSettings.disabled')
        ].join(' · ')}
        refresh={refreshSpace}
        fields={(r) => (
          <>
            <label>{t('WorkflowSettings.workflowList')}
              <select className="input" name="workflow" required defaultValue={r?.workflowId}>
                {workflows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </label>
            <label>{t('WorkflowSettings.matter')}
              <select className="input" name="matter" defaultValue={r?.matterId ?? ''}>
                <option value="">—</option>
                {matters.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
              </select>
            </label>
            <TriggerSource source={r?.source} resources={resources} />
            <label className="workflow-check">
              <input type="checkbox" name="enabled" defaultChecked={r?.enabled ?? true} />
              <span>{t('WorkflowSettings.enabled')}</span>
            </label>
          </>
        )}
        save={(rpc, form, id) => {
          const kind = value(form, 'source')
          const source = kind === 'watcher'
            ? { kind, resourceId: value(form, 'resource') }
            : kind === 'schedule'
              ? { kind, schedule: JSON.parse(value(form, 'schedule')) }
              : { kind }
          return rpc.call('triggers.save', TriggerInput.parse({
            id,
            spaceId,
            name: value(form, 'name'),
            workflowId: value(form, 'workflow'),
            matterId: value(form, 'matter') || null,
            enabled: form.has('enabled'),
            source
          }))
        }}
        remove={(rpc, r) => rpc.call('triggers.delete', { id: r.id })}
      />
    </div>
  )
}
