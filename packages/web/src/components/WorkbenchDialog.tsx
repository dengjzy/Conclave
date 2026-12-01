import { useState } from 'react'
import { WorkflowSpaceInput, WORKBENCH_PRESETS } from '@conclave/protocol'
import { closeWorkbenchDialog, perform, switchSpace, useCore } from '../core-store'
import { askConfirm } from '../confirm-dialog'
import { t } from '../i18n'
import { SpaceFormDialog } from './MatterBoard'

export function WorkbenchDialog() {
  const spaces = useCore(s => s.spaces)
  const id = useCore(s => s.editingSpaceId)
  const existing = spaces.find(row => row.id === id)
  const first = WORKBENCH_PRESETS[0]!
  const [presetId, setPreset] = useState<string>(existing?.templateId ?? first.id)
  const [name, setName] = useState(existing?.name ?? '')
  const [stages, setStages] = useState(JSON.stringify(existing?.stages ?? first.stages, null, 2))
  const [fields, setFields] = useState(JSON.stringify(existing?.fields ?? first.fields, null, 2))
  const [resourceIds, setResources] = useState(existing?.resourceIds ?? [])
  const [workflowIds, setWorkflows] = useState(existing?.workflowIds ?? [])
  const [defaultNodeId, setNode] = useState(existing?.defaultNodeId ?? 'local')
  const [mcpNodeIds, setMcpNodes] = useState(existing?.mcpNodeIds ?? [])
  const resources = useCore(s => s.resources)
  const workflows = useCore(s => s.workflows)
  const nodes = useCore(s => s.nodes)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    const saved = await perform(rpc => rpc.call('workbenchesV2.save', WorkflowSpaceInput.parse({
      ...existing, id: id ?? crypto.randomUUID(), templateId: presetId, name, fields: JSON.parse(fields), stages: JSON.parse(stages),
      resourceIds, workflowIds, defaultNodeId, mcpNodeIds
    })))
    setBusy(false)
    if (!saved) return
    useCore.setState(s => ({ spaces: [...s.spaces.filter(row => row.id !== saved.id), saved] }))
    switchSpace(saved.id)
  }
  const remove = async () => {
    if (!id || !await askConfirm({ message: t('Matter.deleteSpace', { name }), danger: true })) return
    if (await perform(rpc => rpc.call('workbenchesV2.delete', { id }))) switchSpace('default')
  }
  return <SpaceFormDialog title={existing ? t('Workbench.configureSpace') : t('Workbench.newSpace')} close={closeWorkbenchDialog}>
    <form onSubmit={event => { event.preventDefault(); void save() }}>
      <label>{t('Matter.name')}<input required autoFocus maxLength={60} data-testid="space-name" value={name} onChange={event => setName(event.target.value)} /></label>
      <label>{t('Matter.preset')}<select value={presetId} onChange={event => {
        const preset = WORKBENCH_PRESETS.find(row => row.id === event.target.value)
        if (!preset) return
        setPreset(preset.id); setStages(JSON.stringify(preset.stages, null, 2)); setFields(JSON.stringify(preset.fields, null, 2))
        if (!name) setName(preset.name)
      }}>
        {!WORKBENCH_PRESETS.some(row => row.id === presetId) && <option>{presetId}</option>}
        {WORKBENCH_PRESETS.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></label>
      <details><summary>{t('Matter.spaceConfig')}</summary>
        <label>{t('Matter.stages')} (JSON)<textarea rows={4} value={stages} onChange={event => setStages(event.target.value)} /></label>
        <label>{t('Matter.fields')} (JSON)<textarea rows={4} value={fields} onChange={event => setFields(event.target.value)} /></label>
        <label>{t('Matter.node')}<select value={defaultNodeId} onChange={event => setNode(event.target.value)}>
          {nodes.filter(node => !node.allowedSpaces || existing && node.allowedSpaces.includes(existing.id)).map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
        </select></label>
        <SpaceLinks title={t('Matter.resources')} rows={resources.filter(row => !row.spaceId || row.spaceId === id)} value={resourceIds} change={setResources} />
        <SpaceLinks title={t('Matter.workflows')} rows={workflows.filter(row => !row.spaceId || row.spaceId === id).map(row => ({ id: row.id, label: row.name }))} value={workflowIds} change={setWorkflows} />
        <SpaceLinks title="MCP" rows={nodes.filter(node => !node.allowedSpaces || existing && node.allowedSpaces.includes(existing.id))} value={mcpNodeIds} change={setMcpNodes} />
      </details>
      <footer>{existing && id !== 'default' && <button type="button" className="button ghost" onClick={() => void remove()}>{t('ConfirmDialog.delete')}</button>}
        <button className="button primary" data-testid="space-save" disabled={busy || !name.trim()}>{t('Matter.save')}</button></footer>
    </form>
  </SpaceFormDialog>
}

function SpaceLinks({ title, rows, value, change }: { title: string; rows: { id: string; label: string }[]; value: string[]; change: (ids: string[]) => void }) {
  if (!rows.length) return null
  return <fieldset><legend>{title}</legend>{rows.map(row => <label className="space-choice" key={row.id}>
    <input type="checkbox" checked={value.includes(row.id)} onChange={event => change(event.target.checked ? [...value, row.id] : value.filter(id => id !== row.id))} />{row.label}
  </label>)}</fieldset>
}
