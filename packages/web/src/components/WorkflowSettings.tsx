import { useState, type FormEvent, type ReactNode } from 'react'
import {
  DATABASE_CONNECTOR_EXAMPLE, Node, ResourceInput, ResourceKind, ResourceAccess, TriggerInput, WorkflowDefinition,
  type NodeLease, type Resource, type RpcConnection, type TriggerRule
} from '@conclave/protocol'
import { useActiveSpace, useCore, perform, refreshSpace } from '../core-store'
import { askConfirm } from '../confirm-dialog'
import { t } from '../i18n'
import './workflow-settings.css'

const value = (form: FormData, key: string) => String(form.get(key) ?? '').trim()
const jsonText = (data: unknown) => JSON.stringify(data, null, 2)
function JsonField({ name, label, initial }: { name: string; label: string; initial: unknown }) {
  return <label>{label}<textarea className="input mono" name={name} spellCheck={false} rows={7} defaultValue={jsonText(initial)} /></label>
}

type RecordProps<T> = {
  kind: string
  title: string
  records: readonly T[]
  name: (record: T) => string
  summary: (record: T) => string
  removable?: (record: T) => boolean
  fields: (record: T | undefined) => ReactNode
  save: (rpc: RpcConnection, form: FormData, id: string, record?: T) => Promise<unknown>
  remove: (rpc: RpcConnection, record: T) => Promise<unknown>
  refresh: () => void
}

function RecordList<T extends { id: string }>({ kind, title, records, name, summary, removable, fields, save, remove, refresh }: RecordProps<T>) {
  const [edit, setEdit] = useState<{ id: string; record?: T }>()
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || !edit) return
    const form = new FormData(event.currentTarget)
    setBusy(true)
    try {
      if (await perform((rpc) => save(rpc, form, edit.id, edit.record))) {
        setEdit(undefined)
        refresh()
      }
    } finally { setBusy(false) }
  }
  const erase = async (record: T) => {
    if (!await askConfirm({ message: t('WorkflowSettings.deleteNamed', { name: name(record) }), danger: true })) return
    if (await perform((rpc) => remove(rpc, record))) refresh()
  }
  return <section className="workflow-settings-group" aria-label={title} data-testid={kind + '-list'}>
    <header><h3>{title}</h3><button type="button" className="button" data-testid={kind + '-new'} disabled={busy} onClick={() => setEdit({ id: crypto.randomUUID() })}>{t('WorkflowSettings.add')}</button></header>
    {records.map((record) => <div key={record.id} className="settings-row">
      <div className="settings-row-text"><span className="settings-row-label">{name(record)}</span><p className="settings-row-description">{summary(record)}</p></div>
      <div className="settings-row-control">
        <button type="button" className="button ghost" disabled={busy} onClick={() => setEdit({ record, id: record.id })}>{t('WorkflowSettings.edit')}</button>
        {(!removable || removable(record)) && <button type="button" className="button ghost" disabled={busy} onClick={() => void erase(record)}>{t('ConfirmDialog.delete')}</button>}
      </div>
    </div>)}
    {edit && <form className="workflow-settings-form" data-testid={kind + '-form'} key={edit.id} onSubmit={(event) => void submit(event)}>
      <label>{t('WorkflowSettings.name')}<input className="input" name="name" required maxLength={kind === 'resource' ? 120 : 80} defaultValue={edit.record && name(edit.record)} autoFocus /></label>
      {fields(edit.record)}
      <footer><button type="button" className="button ghost" disabled={busy} onClick={() => setEdit(undefined)}>{t('ConfirmDialog.cancel')}</button>
        <button className="button primary" type="submit" disabled={busy}>{t('FileEditor.save')}</button></footer>
    </form>}
  </section>
}

function LeaseRow({ lease, refresh }: { lease: NodeLease; refresh: () => void }) {
  const [note, setNote] = useState('')
  const [status, setStatus] = useState('')
  const verify = async () => {
    const result = await perform((rpc) => rpc.call('nodes.verifyLease', { leaseId: lease.id }))
    if (result) { setStatus(result.released ? '' : t('WorkflowSettings.stillHeld')); refresh() }
  }
  const release = async () => {
    if (!note.trim() || !await askConfirm({ message: t('WorkflowSettings.confirmRelease', { node: lease.nodeId }), danger: true, confirmLabel: t('WorkflowSettings.release') })) return
    if (await perform((rpc) => rpc.call('nodes.forceReleaseLease', { leaseId: lease.id, note: note.trim() }))) refresh()
  }
  return <div className="workflow-settings-form">
    <strong>{lease.nodeId} · {lease.holderLabel}</strong><span>{lease.status}</span>
    <label>{t('WorkflowSettings.reason')}<input className="input" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} /></label>
    <footer><button className="button" onClick={() => void verify()}>{t('WorkflowSettings.verify')}</button>
      <button className="button" disabled={!note.trim()} onClick={() => void release()}>{t('WorkflowSettings.release')}</button></footer>
    {status && <span role="status">{status}</span>}
  </div>
}

export function NodeSettings() {
  const { space: { id: spaceId } } = useActiveSpace()
  const nodes = useCore((s) => s.nodes)
  const leases = useCore((s) => s.leases).filter((lease) => lease.status !== 'released')
  return <div key={spaceId}>
    <RecordList<Node> kind="node" title={t('WorkflowSettings.nodeList')} records={nodes} name={(n) => n.label}
      summary={(n) => [n.id, n.transport.kind, n.status, n.leaseMode].join(' · ')} removable={(n) => n.id !== 'local'} refresh={refreshSpace}
      fields={(n) => <>
        <label>{t('WorkflowSettings.leaseMode')}<select className="input" name="leaseMode" defaultValue={n?.leaseMode ?? 'shared'}><option value="shared">{t('WorkflowSettings.shared')}</option><option value="exclusive">{t('WorkflowSettings.exclusive')}</option></select></label>
        <label>{t('WorkflowSettings.concurrency')}<input className="input" name="concurrency" type="number" required min={1} max={64} defaultValue={n?.maxConcurrency ?? 4} /></label>
        <details><summary>{t('WorkflowSettings.nodeConfig')}</summary>
          <JsonField name="config" label={t('WorkflowSettings.nodeConfig')} initial={{
            transport: n?.transport ?? { kind: 'local' }, allowedSpaces: n ? n.allowedSpaces : [spaceId],
            supportsAgentHost: n?.supportsAgentHost ?? false, sharedMountRoot: n?.sharedMountRoot ?? null,
            capabilities: n?.capabilities ?? [], mcpServices: n?.mcpServices ?? [], idleProbe: n?.idleProbe ?? null
          }} />
        </details>
      </>}
      save={(rpc, form, id, n) => rpc.call('nodes.save', Node.parse({
        ...n, ...JSON.parse(value(form, 'config')), id: n?.id ?? 'node-' + id,
        label: value(form, 'name'), leaseMode: value(form, 'leaseMode'), maxConcurrency: Number(value(form, 'concurrency'))
      }))} remove={(rpc, n) => rpc.call('nodes.delete', { id: n.id })} />
    <section className="workflow-settings-group"><h3>{t('WorkflowSettings.leases')}</h3>
      {leases.length === 0 && <p className="muted">{t('WorkflowSettings.noLeases')}</p>}
      {leases.map((lease) => <LeaseRow key={lease.id} lease={lease} refresh={refreshSpace} />)}
    </section>
  </div>
}

function ResourceFields({ record, nodes }: { record?: Resource; nodes: Node[] }) {
  const [connector, setConnector] = useState(jsonText(record?.connector ?? null))
  return <>
    <label>{t('WorkflowSettings.kind')}<select className="input" name="kind" defaultValue={record?.kind ?? 'directory'}>{ResourceKind.options.map((k) => <option key={k}>{k}</option>)}</select></label>
    <label>{t('WorkflowSettings.path')}<input className="input" required name="path" defaultValue={record?.uriOrPath} /></label>
    <label>{t('WorkflowSettings.nodeList')}<select className="input" name="node" defaultValue={record?.nodeId ?? 'local'}>{nodes.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}</select></label>
    <label>{t('WorkflowSettings.access')}<select className="input" name="access" defaultValue={record?.defaultAccess ?? 'read_only'}>{ResourceAccess.options.map((a) => <option key={a}>{a}</option>)}</select></label>
    <details><summary>{t('WorkflowSettings.connector')}</summary>
      <label>{t('WorkflowSettings.connector')}<textarea className="input mono" name="connector" rows={7} value={connector} onChange={(e) => setConnector(e.target.value)} /></label>
      <button className="button ghost" type="button" onClick={() => setConnector(jsonText(DATABASE_CONNECTOR_EXAMPLE))}>{t('WorkflowSettings.dbExample')}</button>
      <JsonField name="metadata" label={t('WorkflowSettings.metadata')} initial={record?.metadata ?? {}} />
    </details>
  </>
}

export function ResourceSettings() {
  const { space: { id: spaceId } } = useActiveSpace()
  const resources = useCore((s) => s.resources)
  const nodes = useCore((s) => s.nodes)
  return <RecordList<Resource> key={spaceId} kind="resource" title={t('WorkflowSettings.resourceList')}
    records={resources} name={(r) => r.label} summary={(r) => r.kind + ' · ' + r.uriOrPath} refresh={refreshSpace}
    fields={(record) => <ResourceFields record={record} nodes={nodes} />}
    save={(rpc, form, id, record) => rpc.call('resources.save', ResourceInput.parse({
      id, spaceId: record ? record.spaceId : spaceId, label: value(form, 'name'), kind: value(form, 'kind'),
      uriOrPath: value(form, 'path'), nodeId: value(form, 'node'), defaultAccess: value(form, 'access'),
      connector: JSON.parse(value(form, 'connector')), metadata: JSON.parse(value(form, 'metadata'))
    }))} remove={(rpc, r) => rpc.call('resources.delete', { id: r.id })} />
}

export function WorkflowSettings() {
  const { space: { id: spaceId } } = useActiveSpace()
  const workflows = useCore((s) => s.workflows)
  const triggers = useCore((s) => s.triggers)
  const matters = useCore((s) => s.matters)
  const resources = useCore((s) => s.resources)
  return <div key={spaceId}>
    <RecordList<WorkflowDefinition> kind="workflow" title={t('WorkflowSettings.workflowList')} records={workflows}
      name={(w) => w.name} summary={(w) => w.steps.map((s) => s.title).join(' → ')} refresh={refreshSpace}
      fields={(w) => <>
        <JsonField name="steps" label={t('WorkflowSettings.steps')} initial={w?.steps ?? [
          { kind: 'gate', key: 'review', title: t('WorkflowSettings.review'), gate: { prompt: t('WorkflowSettings.reviewPrompt') } }
        ]} />
        <details><summary>{t('WorkflowSettings.options')}</summary>
          <label>{t('WorkflowSettings.description')}<textarea className="input" name="description" defaultValue={w?.description} /></label>
          <JsonField name="peerPolicy" label="Peer Bus" initial={w?.peerPolicy ?? { enabled: false }} />
        </details>
      </>}
      save={(rpc, form, id, w) => rpc.call('workflows.save', WorkflowDefinition.parse({
        id: w?.id ?? 'wf-' + id, spaceId: w ? w.spaceId : spaceId, name: value(form, 'name'),
        description: value(form, 'description'), steps: JSON.parse(value(form, 'steps')), peerPolicy: JSON.parse(value(form, 'peerPolicy'))
      }))} remove={(rpc, w) => rpc.call('workflows.delete', { id: w.id })} />
    <RecordList<TriggerRule> kind="trigger" title={t('WorkflowSettings.triggers')} records={triggers}
      name={(r) => r.name} summary={(r) => [workflows.find((w) => w.id === r.workflowId)?.name ?? r.workflowId, r.source.kind, t(r.enabled ? 'WorkflowSettings.enabled' : 'WorkflowSettings.disabled')].join(' · ')} refresh={refreshSpace}
      fields={(r) => <>
        <label>{t('WorkflowSettings.workflowList')}<select className="input" name="workflow" required defaultValue={r?.workflowId}>{workflows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
        <label>{t('WorkflowSettings.matter')}<select className="input" name="matter" defaultValue={r?.matterId ?? ''}><option value="">—</option>{matters.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}</select></label>
        <TriggerSource source={r?.source} resources={resources} />
        <label className="workflow-check"><input type="checkbox" name="enabled" defaultChecked={r?.enabled ?? true} />{t('WorkflowSettings.enabled')}</label>
      </>}
      save={(rpc, form, id) => {
        const kind = value(form, 'source')
        const source = kind === 'watcher' ? { kind, resourceId: value(form, 'resource') }
          : kind === 'schedule' ? { kind, schedule: JSON.parse(value(form, 'schedule')) } : { kind }
        return rpc.call('triggers.save', TriggerInput.parse({ id, spaceId, name: value(form, 'name'), workflowId: value(form, 'workflow'),
          matterId: value(form, 'matter') || null, enabled: form.has('enabled'), source }))
      }} remove={(rpc, r) => rpc.call('triggers.delete', { id: r.id })} />
  </div>
}

function TriggerSource({ source, resources }: { source?: TriggerRule['source']; resources: Resource[] }) {
  const [kind, setKind] = useState<string>(source?.kind ?? 'manual')
  return <>
    <label>{t('WorkflowSettings.source')}<select className="input" name="source" value={kind} onChange={(e) => setKind(e.target.value)}>
      <option value="manual">{t('WorkflowSettings.manual')}</option><option value="schedule">{t('WorkflowSettings.schedules')}</option><option value="watcher">{t('WorkflowSettings.watcher')}</option>
    </select></label>
    {kind === 'schedule' && <JsonField name="schedule" label={t('WorkflowSettings.scheduleRule')} initial={source?.kind === 'schedule' ? source.schedule : { kind: 'daily', time: '09:00' }} />}
    {kind === 'watcher' && <label>{t('WorkflowSettings.resourceList')}<select className="input" name="resource" required defaultValue={source?.kind === 'watcher' ? source.resourceId : undefined}>
      {resources.filter((r) => r.nodeId === 'local').map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
    </select></label>}
  </>
}
