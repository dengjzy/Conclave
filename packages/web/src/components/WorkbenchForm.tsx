import { useState } from 'react'
import { StageSemantic, WorkbenchSpaceV2, WORKBENCH_PRESETS, type WorkbenchField } from '@conclave/protocol'
import { activeSpaceSnapshot, closeWorkbenchDialog, perform, saveWorkbench, switchSpace, useCore } from '../core-store'
import { askConfirm } from '../confirm-dialog'
import { inferredStageSemantic, spaceNodes } from '../matter-board'
import { t } from '../i18n'
import { ArrowDownIcon, ArrowUpIcon, CloseIcon, PlusIcon } from './icons'

type StageDraft = WorkbenchSpaceV2['stages'][number]

function nextStageKey(stages: readonly StageDraft[]): string {
  let n = stages.length + 1
  while (stages.some((s) => s.key === `stage_${n}`)) n += 1
  return `stage_${n}`
}

function nextFieldKey(fields: readonly WorkbenchField[]): string {
  let n = fields.length + 1
  while (fields.some((f) => f.key === `field_${n}`)) n += 1
  return `field_${n}`
}

function parseOptionsText(text: string) {
  return text
    .split(/[,，]/)
    .map((raw) => raw.trim())
    .filter(Boolean)
    .map((label) => ({ value: label, label }))
}

export function WorkbenchForm({ existing, inline = false }: { existing?: WorkbenchSpaceV2; inline?: boolean }) {
  const id = existing?.id
  const supportsSemantics = useCore(s => s.rpc?.features.includes('workbench-stage-semantics'))
  const [saved, setSaved] = useState(false)
  const [stageJson, setStageJson] = useState<string | null>(null)
  const first = WORKBENCH_PRESETS[0]!
  const [presetId, setPreset] = useState<string>(existing?.templateId ?? first.id)
  const [name, setName] = useState(existing?.name ?? '')
  const [stages, setDraftStages] = useState<StageDraft[]>(existing?.stages ?? first.stages)
  const [fields, setFields] = useState<WorkbenchField[]>(existing?.fields ?? first.fields)
  const [jsonError, setJsonError] = useState('')
  const [resourceIds, setResources] = useState(existing?.resourceIds ?? [])
  const [workflowIds, setWorkflows] = useState(existing?.workflowIds ?? [])
  const [defaultNodeId, setNode] = useState(existing?.defaultNodeId ?? 'local')
  const [mcpNodeIds, setMcpNodes] = useState(existing?.mcpNodeIds ?? [])
  const resources = useCore((s) => s.resources)
  const workflows = useCore((s) => s.workflows)
  const nodes = useCore((s) => s.nodes)
  const [busy, setBusy] = useState(false)

  const availableNodes = (id ? spaceNodes(nodes, id) : nodes.filter((n) => n.allowedSpaces === null)).filter(node => node.transport.kind !== 'core')

  const setStages = (next: StageDraft[]) => {
    setDraftStages(next)
    setStageJson(null)
    setJsonError('')
    setSaved(false)
  }

  const moveStage = (index: number, target: number) => {
    const next = [...stages]
    if (target < 0 || target >= next.length) return
    const [item] = next.splice(index, 1)
    if (item) next.splice(target, 0, item)
    setStages(next)
  }

  const updateField = (index: number, patch: Partial<WorkbenchField>) => {
    setFields(fields.map((row, idx) => (idx === index ? { ...row, ...patch } : row)))
  }

  const save = async () => {
    if (busy || jsonError) return
    setJsonError('')
    setBusy(true)
    try {
      const cleanedStages = stages
        .map((row) => ({ ...row, key: row.key.trim(), title: row.title.trim() }))
        .filter((row) => row.key && row.title)
      const cleanedFields = fields
        .map((row) => ({ ...row, label: row.label.trim() }))
        .filter((row) => row.label)
      const result = await saveWorkbench(id ?? crypto.randomUUID(), {
        templateId: presetId,
        name,
        stages: cleanedStages.length ? cleanedStages : first.stages,
        fields: cleanedFields,
        workflowIds,
        mcpNodeIds,
        ...(!inline && { resourceIds, defaultNodeId })
      })
      if (result) {
        if (inline) setSaved(true)
        else if (useCore.getState().workbenchDialogOpen) switchSpace(result.id)
      }
    } catch (error) {
      setJsonError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!id || !await askConfirm({ message: t('Matter.deleteSpace', { name: existing?.name ?? name }), danger: true })) return
    setBusy(true)
    try {
      if (!await perform(rpc => rpc.call('workbenchesV2.delete', { id }))) return
      if (activeSpaceSnapshot().space.id === id) switchSpace('default')
      else if (useCore.getState().editingSpaceId === id) closeWorkbenchDialog()
    } finally { setBusy(false) }
  }

  return (
    <form className="workbench-form" data-testid="workbench-form" onChange={() => setSaved(false)} onSubmit={(event) => { event.preventDefault(); void save() }}>
      <label>{t('Matter.name')}
        <input required autoFocus={!inline} maxLength={60} data-testid="space-name" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <label>{t('Matter.preset')}
        <select data-testid="space-preset" value={presetId} onChange={(event) => {
          const preset = WORKBENCH_PRESETS.find((row) => row.id === event.target.value)
          if (!preset) return
          setPreset(preset.id)
          setStages(preset.stages)
          setFields(preset.fields)
          if (!name) setName(preset.name)
        }}>
          {!WORKBENCH_PRESETS.some((row) => row.id === presetId) && <option value={presetId}>{presetId}</option>}
          {WORKBENCH_PRESETS.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>
      </label>
      {!inline && <label>{t('Matter.node')}
        <select value={defaultNodeId} onChange={(event) => setNode(event.target.value)}>
          {availableNodes.map((row) => <option key={row.id} value={row.id}>{row.label}</option>)}
        </select>
      </label>}
      <fieldset data-testid="space-stages">
        <legend>{t('Matter.stages')}</legend>
        <div className="workbench-builder-list">
          {stages.map((stage, index) => (
            <div className="workbench-builder-row" key={stage.key} data-stage-key={stage.key}
              onDragOver={event => { if (event.dataTransfer.types.includes('application/x-conclave-stage')) event.preventDefault() }}
              onDrop={event => {
                const key = event.dataTransfer.getData('application/x-conclave-stage')
                const from = stages.findIndex(row => row.key === key)
                if (from >= 0 && from !== index) { event.preventDefault(); moveStage(from, index) }
              }}>
              <input
                data-testid="stage-title" required
                maxLength={40}
                aria-label={t('Matter.stageTitle')}
                value={stage.title}
                onChange={(event) => setStages(stages.map((row, i) => (i === index ? { ...row, title: event.target.value } : row)))}
              />
              {supportsSemantics && <select className="workbench-stage-semantic" data-testid="stage-semantic" aria-label={t('Drawer.semantic')}
                value={stage.semantic ?? inferredStageSemantic(stage.key)} onChange={event => {
                  const semantic = StageSemantic.parse(event.target.value)
                  setStages(stages.map(row => row.key === stage.key ? { ...row, semantic } : row))
                }}>
                {StageSemantic.options.map(meaning => <option key={meaning} value={meaning}>{t(`Drawer.stage.${meaning}`)}</option>)}
              </select>}
              <div className="workbench-row-actions" draggable onDragStart={event => {
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('application/x-conclave-stage', stage.key)
              }}>
                <button type="button" className="tool-button" aria-label={t('SchedulesPanel.moveEarlier')} disabled={index === 0} onClick={() => moveStage(index, index - 1)}><ArrowUpIcon /></button>
                <button type="button" className="tool-button" aria-label={t('SchedulesPanel.moveLater')} disabled={index === stages.length - 1} onClick={() => moveStage(index, index + 1)}><ArrowDownIcon /></button>
                <button type="button" className="tool-button" aria-label={t('ConfirmDialog.delete')} disabled={stages.length <= 1} onClick={() => setStages(stages.filter((_, i) => i !== index))}><CloseIcon /></button>
              </div>
            </div>
          ))}
        </div>
        <button type="button" className="button ghost" data-testid="space-add-stage" onClick={() => setStages([...stages, { key: nextStageKey(stages), title: t('Matter.open') }])}>
          <PlusIcon />{t('Matter.addStage')}
        </button>
      </fieldset>
      <fieldset data-testid="space-fields" onClick={() => setSaved(false)}>
        <legend>{t('Matter.fields')}</legend>
        <div className="workbench-builder-list">
          {fields.map((field, index) => (
            <div className="workbench-builder-fields" key={field.key}>
              <input
                required
                maxLength={80}
                data-testid="field-label" placeholder={t('Matter.fieldLabel')}
                aria-label={t('Matter.fieldLabel')}
                value={field.label}
                onChange={(event) => updateField(index, { label: event.target.value })}
              />
              <select
                aria-label={t('Matter.fieldType')}
                value={field.type}
                onChange={(event) => {
                  const nextType = event.target.value
                  if (nextType === 'text' || nextType === 'textarea' || nextType === 'url' || nextType === 'select' || nextType === 'tags') {
                    updateField(index, { type: nextType })
                  }
                }}
              >
                <option value="text">text</option>
                <option value="textarea">textarea</option>
                <option value="url">url</option>
                <option value="select">select</option>
                <option value="tags">tags</option>
              </select>
              <label className="space-choice">
                <input type="checkbox" checked={field.required} onChange={(event) => updateField(index, { required: event.target.checked })} />
                <span>{t('Matter.fieldRequired')}</span>
              </label>
              <button type="button" className="tool-button" aria-label={t('ConfirmDialog.delete')} onClick={() => setFields(fields.filter((_, i) => i !== index))}><CloseIcon /></button>
              {field.type === 'select' && (
                <input
                  className="workbench-field-options"
                  placeholder={t('Matter.fieldOptions')}
                  aria-label={t('Matter.fieldOptions')}
                  defaultValue={(field.options ?? []).map((o) => o.label).join(', ')}
                  onChange={(event) => updateField(index, { options: parseOptionsText(event.target.value) })}
                />
              )}
            </div>
          ))}
        </div>
        <button
          type="button"
          className="button ghost"
          data-testid="space-add-field" onClick={() => setFields([...fields, { key: nextFieldKey(fields), label: '', type: 'text', required: false }])}
        >
          <PlusIcon />{t('Matter.addField')}
        </button>
      </fieldset>
      {!inline && <SpaceLinks title={t('Matter.resources')} rows={resources.filter((row) => !row.spaceId || row.spaceId === id)} value={resourceIds} change={setResources} />}
      <SpaceLinks title={t('Matter.workflows')} rows={workflows.filter((row) => !row.spaceId || row.spaceId === id).map((row) => ({ id: row.id, label: row.name }))} value={workflowIds} change={setWorkflows} />
      <SpaceLinks title="MCP" rows={availableNodes} value={mcpNodeIds} change={setMcpNodes} />
      <details>
        <summary>{t('Matter.advancedJson')}</summary>
        <label>{t('Matter.stages')}
          <textarea className="mono" rows={4} value={stageJson ?? JSON.stringify(stages, null, 2)} onChange={(event) => {
            setStageJson(event.target.value)
            try {
              const parsed = WorkbenchSpaceV2.shape.stages.parse(JSON.parse(event.target.value))
              if (!parsed.length || new Set(parsed.map(row => row.key)).size !== parsed.length) throw new Error(t('Drawer.invalidStages'))
              setDraftStages(parsed)
              setJsonError('')
            } catch (error) {
              setJsonError(error instanceof Error ? error.message : String(error))
            }
          }} />
        </label>
      </details>
      {jsonError && <p className="space-form-error" role="alert">{jsonError}</p>}
      <footer>
        {existing && id !== 'default' && <button type="button" className="button ghost workbench-delete" data-testid="space-delete" disabled={busy} onClick={() => void remove()}>{t('Drawer.deleteSpace')}</button>}
        {inline && saved && <span role="status">{t('Drawer.spaceSaved')}</span>}
        <button className="button primary" data-testid="space-save" disabled={busy || !name.trim() || Boolean(jsonError)}>{t(inline ? 'Drawer.saveSpace' : 'Matter.save')}</button>
      </footer>
    </form>
  )
}

export function SpaceLinks({ title, rows, value, change, disabled }: { disabled?: boolean; title: string; rows: { id: string; label: string }[]; value: string[]; change: (ids: string[]) => void }) {
  if (!rows.length) return null
  return (
    <fieldset disabled={disabled}>
      <legend>{title}</legend>
      {rows.map((row) => (
        <label className="space-choice" key={row.id}>
          <input type="checkbox" checked={value.includes(row.id)} onChange={(event) => change(event.target.checked ? [...value, row.id] : value.filter((id) => id !== row.id))} />
          {row.label}
        </label>
      ))}
    </fieldset>
  )
}
