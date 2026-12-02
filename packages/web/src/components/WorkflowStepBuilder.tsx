import { useState, type ReactNode } from 'react'
import {
  AGENT_KINDS, HOURLY_EVERY, PeerPolicy, WorkflowAgentSpec, WorkflowStepSpec,
  type CalendarSchedule, type Node, type Resource, type TriggerRule, type WorkbenchSpaceV2, type WorkflowDefinition
} from '@conclave/protocol'
import { agentLabel } from '../labels'
import { getLocale, t } from '../i18n'
import { ArrowDownIcon, ArrowUpIcon, CloseIcon, PlusIcon } from './icons'

type ParallelStep = Extract<WorkflowStepSpec, { kind: 'parallel' }>
type AgentStep = Extract<WorkflowStepSpec, { kind: 'agent' }>
type ExecStep = Extract<WorkflowStepSpec, { kind: 'exec' }>
type GateStep = Extract<WorkflowStepSpec, { kind: 'gate' }>

const DEFAULT_AGENT = WorkflowAgentSpec.parse({})

function nextStepKey(steps: readonly { key: string }[], prefix: string): string {
  let n = steps.length + 1
  while (steps.some((s) => s.key === `${prefix}_${n}`)) n += 1
  return `${prefix}_${n}`
}

function makeStep(kind: WorkflowStepSpec['kind'], steps: readonly WorkflowStepSpec[], defaultNodeId: string): WorkflowStepSpec {
  const key = nextStepKey(steps, kind)
  if (kind === 'agent') {
    return { kind: 'agent', key, title: t('WorkflowSettings.stepKindAgent'), outputs: [], onFailStep: null, maxRetries: 0, agent: { ...DEFAULT_AGENT, hostNodeId: defaultNodeId } }
  }
  if (kind === 'parallel') {
    return {
      kind: 'parallel',
      key,
      title: t('WorkflowSettings.stepKindParallel'),
      outputs: [],
      onFailStep: null,
      maxRetries: 0,
      lanes: [
        { key: 'dev', title: 'dev', agent: { ...DEFAULT_AGENT, hostNodeId: defaultNodeId } },
        { key: 'reviewer', title: 'reviewer', agent: { ...DEFAULT_AGENT, hostNodeId: defaultNodeId } }
      ]
    }
  }
  if (kind === 'exec') {
    return {
      kind: 'exec',
      key,
      title: t('WorkflowSettings.stepKindExec'),
      outputs: [],
      onFailStep: null,
      maxRetries: 0,
      exec: { nodeId: defaultNodeId, command: ['echo', 'ok'], params: {}, requiresLease: false, inputs: [], requiresGates: [] }
    }
  }
  return {
    kind: 'gate',
    key,
    title: t('WorkflowSettings.review'),
    outputs: [],
    onFailStep: null,
    maxRetries: 0,
    gate: { prompt: t('WorkflowSettings.reviewPrompt'), pinInputs: [], allowModify: true }
  }
}

function AgentSpecFields({
  spec,
  nodes,
  onChange,
  options
}: {
  options?: ReactNode
  spec: WorkflowAgentSpec
  nodes: readonly Node[]
  onChange: (next: WorkflowAgentSpec) => void
}) {
  return (
    <div className="workflow-step-grid">
      <label>{t('WorkflowSettings.executionNode')}
        <select className="input" data-testid="workflow-agent-node" value={spec.hostNodeId} onChange={(e) => onChange({ ...spec, hostNodeId: e.target.value })}>
          {nodes.map((node) => <option key={node.id} value={node.id}>{node.label}</option>)}
        </select>
      </label>
      <label>{t('WorkflowSettings.agentPick')}
        <select
          className="input"
          data-testid="workflow-agent"
          value={spec.agent}
          onChange={(e) => {
            const val = e.target.value
            const picked = val === 'auto' ? 'auto' : AGENT_KINDS.find((k) => k === val)
            if (picked) onChange({ ...spec, agent: picked })
          }}
        >
          <option value="auto">{t('WorkflowSettings.agentAuto')}</option>
          {AGENT_KINDS.map((kind) => <option key={kind} value={kind}>{agentLabel(kind)}</option>)}
        </select>
      </label>
      <details className="workflow-step-span workflow-agent-options" data-testid={options ? 'workflow-lane-identity' : undefined}>
        <summary>{t(options ? 'WorkflowSettings.laneOptions' : 'WorkflowSettings.agentOptions')}</summary>
        {options}
        <label>{t('WorkflowSettings.permissionMode')}
          <select
            className="input"
            value={spec.permissionMode}
            onChange={(e) => {
              const val = e.target.value
              if (val === 'readOnly' || val === 'plan' || val === 'ask' || val === 'autoEdit' || val === 'bypass') {
                onChange({ ...spec, permissionMode: val })
              }
            }}
          >
            <option value="ask">ask</option>
            <option value="autoEdit">autoEdit</option>
            <option value="plan">plan</option>
            <option value="readOnly">readOnly</option>
            <option value="bypass">bypass</option>
          </select>
        </label>
        <label>{t('WorkflowSettings.instructionSuffix')}
          <input className="input" value={spec.instructionSuffix} maxLength={4000} onChange={(e) => onChange({ ...spec, instructionSuffix: e.target.value })} />
        </label>
      </details>
    </div>
  )
}

function ParallelStepBody({
  step,
  nodes,
  onChange
}: {
  step: ParallelStep
  nodes: readonly Node[]
  onChange: (next: ParallelStep) => void
}) {
  return (
    <div className="workflow-lanes-list">
      {step.lanes.map((lane, laneIdx) => (
        <div className="workflow-lane-row" key={laneIdx} role="group" aria-label={lane.title}>
          <div className="workflow-lane-head">
            <strong>{lane.title}</strong>
            {step.lanes.length > 2 && (
              <button
                type="button"
                className="tool-button"
                aria-label={t('ConfirmDialog.delete')}
                onClick={() => onChange({ ...step, lanes: step.lanes.filter((_, idx) => idx !== laneIdx) })}
              >
                <CloseIcon />
              </button>
            )}
          </div>
          <AgentSpecFields
            options={<div className="workflow-step-grid">
              <label>{t('WorkflowSettings.laneKey')}
                <input
                  className="input"
                  required pattern="[a-z][a-z0-9_\-]{0,47}" data-testid="workflow-lane-key"
                  value={lane.key}
                  onChange={(e) => onChange({ ...step, lanes: step.lanes.map((row, idx) => idx === laneIdx
                    ? { ...row, key: e.target.value, title: row.title === row.key ? e.target.value : row.title } : row) })}
                />
              </label>
              <label>{t('WorkflowSettings.laneTitle')}
                <input className="input" required maxLength={80} value={lane.title}
                  onChange={(e) => onChange({ ...step, lanes: step.lanes.map((row, idx) => idx === laneIdx ? { ...row, title: e.target.value } : row) })} />
              </label>
            </div>}
            spec={lane.agent}
            nodes={nodes}
            onChange={(agent) => onChange({ ...step, lanes: step.lanes.map((row, idx) => (idx === laneIdx ? { ...row, agent } : row)) })}
          />
        </div>
      ))}
    </div>
  )
}

function ExecStepBody({ step, nodes, onChange }: { step: ExecStep; nodes: readonly Node[]; onChange: (next: ExecStep) => void }) {
  return (
    <div className="workflow-step-grid">
      <label>{t('WorkflowSettings.executionNode')}
        <select
          className="input"
          value={step.exec.nodeId}
          onChange={(e) => onChange({ ...step, exec: { ...step.exec, nodeId: e.target.value } })}
        >
          {nodes.map((node) => <option key={node.id} value={node.id}>{node.label}</option>)}
        </select>
      </label>
      <label>{t('WorkflowSettings.execArgv')}
        <textarea
          className="input mono"
          rows={2} required={!step.exec.capabilityId} data-testid="workflow-exec-argv"
          value={(step.exec.command ?? []).join('\n')}
          onChange={(e) => {
            onChange({ ...step, exec: { ...step.exec, capabilityId: undefined, command: e.target.value.split('\n') } })
          }}
        />
      </label>
      <label className="workflow-check workflow-step-span">
        <input
          type="checkbox"
          checked={step.exec.requiresLease}
          onChange={(e) => onChange({ ...step, exec: { ...step.exec, requiresLease: e.target.checked } })}
        />
        <span>{t('WorkflowSettings.requiresLease')}</span>
      </label>
    </div>
  )
}

function GateStepBody({ step, onChange }: { step: GateStep; onChange: (next: GateStep) => void }) {
  return (
    <label>{t('WorkflowSettings.gatePrompt')}
      <input
        className="input"
        required
        data-testid="workflow-gate-prompt"
        value={step.gate.prompt}
        onChange={(e) => onChange({ ...step, gate: { ...step.gate, prompt: e.target.value } })}
      />
    </label>
  )
}

function StepBody({
  step,
  nodes,
  onChange
}: {
  step: WorkflowStepSpec
  nodes: readonly Node[]
  onChange: (next: WorkflowStepSpec) => void
}) {
  if (step.kind === 'agent') return <AgentSpecFields spec={step.agent} nodes={nodes} onChange={(agent: AgentStep['agent']) => onChange({ ...step, agent })} />
  if (step.kind === 'parallel') return <ParallelStepBody step={step} nodes={nodes} onChange={onChange} />
  if (step.kind === 'exec') return <ExecStepBody step={step} nodes={nodes} onChange={onChange} />
  return <GateStepBody step={step} onChange={onChange} />
}

function parsedJson(text: string): unknown {
  try { return JSON.parse(text) } catch { return undefined }
}

export function WorkflowFields({ workflow, nodes, defaultNodeId, stages }: {
  workflow?: WorkflowDefinition
  nodes: readonly Node[]
  defaultNodeId: string
  stages?: WorkbenchSpaceV2['stages']
}) {
  const [steps, setSteps] = useState(() => workflow?.steps ?? [{ ...makeStep('gate', [], defaultNodeId), key: 'review' }])
  const [peer, setPeer] = useState(() => workflow?.peerPolicy ?? PeerPolicy.parse({}))
  const [stepsJson, setStepsJson] = useState(() => JSON.stringify(steps, null, 2))
  const [peerJson, setPeerJson] = useState(() => JSON.stringify(peer, null, 2))

  const syncSteps = (next: WorkflowStepSpec[]) => {
    setSteps(next)
    setStepsJson(JSON.stringify(next, null, 2))
  }
  const syncPeer = (enabled: boolean, maxHops: number) => {
    const next = { ...peer, enabled, maxHops }
    setPeer(next)
    setPeerJson(JSON.stringify(next, null, 2))
  }

  const moveStep = (index: number, delta: -1 | 1) => {
    const next = [...steps]
    const target = index + delta
    if (target < 0 || target >= next.length) return
    const [moved] = next.splice(index, 1)
    if (moved) next.splice(target, 0, moved)
    syncSteps(next)
  }

  const applyTemplate = (kind: 'single' | 'gate' | 'peer') => {
    if (kind === 'single') {
      syncSteps([makeStep('agent', [], defaultNodeId)])
      syncPeer(false, 12)
    } else if (kind === 'gate') {
      const work = { ...makeStep('agent', [], defaultNodeId), key: 'implement', title: t('WorkflowSettings.stepKindAgent') }
      const gate = { ...makeStep('gate', [work], defaultNodeId), key: 'review', title: t('WorkflowSettings.review') }
      syncSteps([work, gate])
      syncPeer(false, 12)
    } else {
      syncSteps([makeStep('parallel', [], defaultNodeId)])
      syncPeer(true, 12)
    }
  }

  const updateStep = (index: number, nextStep: WorkflowStepSpec) => {
    syncSteps(steps.map((row, idx) => (idx === index ? nextStep : row)))
  }

  return (
    <>
      <details className="workflow-template-options" open={!workflow}>
        <summary>{t('WorkflowSettings.template')}</summary>
        <div className="workflow-template-bar">
          <button type="button" className="button ghost" onClick={() => applyTemplate('single')}>{t('WorkflowSettings.tplSingle')}</button>
          <button type="button" className="button ghost" onClick={() => applyTemplate('gate')}>{t('WorkflowSettings.tplGate')}</button>
          <button type="button" className="button ghost" data-testid="workflow-template-peer" onClick={() => applyTemplate('peer')}>{t('WorkflowSettings.tplPeer')}</button>
        </div>
      </details>

      <label className="workflow-check workflow-peer-toggle">
        <input type="checkbox" data-testid="workflow-peer-enabled" checked={peer.enabled} onChange={(e) => syncPeer(e.target.checked, peer.maxHops)} />
        <span>{t('WorkflowSettings.peerBusEnable')}</span>
      </label>
      <div className="workflow-steps-builder">
        {steps.map((step, index) => (
          <div className="workflow-step-card" data-testid="workflow-step" data-kind={step.kind} key={step.key}>
            <header className="workflow-step-card-head">
              <span className="matter-tag">{index + 1} · {t(step.kind === 'agent' ? 'WorkflowSettings.stepKindAgent' : step.kind === 'parallel' ? 'WorkflowSettings.stepKindParallel' : step.kind === 'exec' ? 'WorkflowSettings.stepKindExec' : 'WorkflowSettings.stepKindGate')}</span>
              <input
                className="input"
                required
                aria-label={t('WorkflowSettings.stepTitle')}
                value={step.title}
                onChange={(e) => updateStep(index, { ...step, title: e.target.value })}
              />
              <div className="workbench-row-actions">
                {step.kind === 'parallel' && step.lanes.length < 6 && (
                  <button type="button" className="tool-button" aria-label={t('WorkflowSettings.addLane')} title={t('WorkflowSettings.addLane')}
                    onClick={() => {
                      const key = nextStepKey(step.lanes, 'lane')
                      updateStep(index, { ...step, lanes: [...step.lanes, { key, title: key, agent: { ...DEFAULT_AGENT, hostNodeId: defaultNodeId } }] })
                    }}><PlusIcon /></button>
                )}
                <button type="button" className="tool-button" disabled={index === 0} aria-label={t('SchedulesPanel.moveEarlier')} onClick={() => moveStep(index, -1)}><ArrowUpIcon /></button>
                <button type="button" className="tool-button" disabled={index === steps.length - 1} aria-label={t('SchedulesPanel.moveLater')} onClick={() => moveStep(index, 1)}><ArrowDownIcon /></button>
                <button type="button" className="tool-button" disabled={steps.length <= 1} aria-label={t('ConfirmDialog.delete')} onClick={() => syncSteps(steps.filter((_, i) => i !== index))}><CloseIcon /></button>
              </div>
            </header>
            <StepBody step={step} nodes={nodes} onChange={(next) => updateStep(index, next)} />
          </div>
        ))}
        <div className="workflow-add-step-bar">
          <button type="button" className="button ghost" onClick={() => syncSteps([...steps, makeStep('agent', steps, defaultNodeId)])}><PlusIcon />{t('WorkflowSettings.stepKindAgent')}</button>
          <button type="button" className="button ghost" onClick={() => syncSteps([...steps, makeStep('parallel', steps, defaultNodeId)])}><PlusIcon />{t('WorkflowSettings.stepKindParallel')}</button>
          <button type="button" className="button ghost" onClick={() => syncSteps([...steps, makeStep('exec', steps, defaultNodeId)])}><PlusIcon />{t('WorkflowSettings.stepKindExec')}</button>
          <button type="button" className="button ghost" onClick={() => syncSteps([...steps, makeStep('gate', steps, defaultNodeId)])}><PlusIcon />{t('WorkflowSettings.stepKindGate')}</button>
        </div>
      </div>

      {stages && (
        <label>{t('WorkflowSettings.successStage')}
          <select className="input" data-testid="workflow-success-stage" name="onSuccessStage" defaultValue={workflow?.onSuccessStage ?? ''}>
            <option value="">{t('WorkflowSettings.keepStage')}</option>
            {stages.map(stage => <option key={stage.key} value={stage.key}>{stage.title}</option>)}
          </select>
        </label>
      )}
      <details className="workflow-advanced" data-testid="workflow-json">
        <summary>{t('WorkflowSettings.options')}</summary>
        <label>{t('WorkflowSettings.description')}<textarea className="input" rows={2} name="description" defaultValue={workflow?.description} maxLength={400} /></label>
        {peer.enabled && <label>{t('WorkflowSettings.peerMaxHops')}
          <input className="input" type="number" min={1} max={50} value={peer.maxHops} onChange={(e) => syncPeer(true, Math.max(1, Number(e.target.value) || 12))} />
        </label>}
        <label>{t('WorkflowSettings.steps')}
          <textarea className="input mono" name="steps" spellCheck={false} rows={6} value={stepsJson} onChange={(e) => {
            setStepsJson(e.target.value)
            const parsed = WorkflowStepSpec.array().min(1).max(20).safeParse(parsedJson(e.target.value))
            if (parsed.success) setSteps(parsed.data)
          }} />
        </label>
        <label>Peer Bus
          <textarea className="input mono" name="peerPolicy" spellCheck={false} rows={3} value={peerJson} onChange={(e) => {
            setPeerJson(e.target.value)
            const parsed = PeerPolicy.safeParse(parsedJson(e.target.value))
            if (parsed.success) setPeer(parsed.data)
          }} />
        </label>
      </details>
    </>
  )
}

const WEEKDAYS_ZH = ['日', '一', '二', '三', '四', '五', '六'] as const
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

export function TriggerSource({ source, resources }: { source?: TriggerRule['source']; resources: Resource[] }) {
  const [kind, setKind] = useState<string>(source?.kind ?? 'manual')
  const [schedule, setSchedule] = useState<CalendarSchedule>(source?.kind === 'schedule' ? source.schedule : { kind: 'daily', time: '09:00' })
  const weekdayNames = getLocale().startsWith('zh') ? WEEKDAYS_ZH : WEEKDAYS_EN

  return (
    <>
      <label>{t('WorkflowSettings.source')}
        <select className="input" name="source" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="manual">{t('WorkflowSettings.manual')}</option>
          <option value="schedule">{t('WorkflowSettings.triggerSchedule')}</option>
          <option value="watcher">{t('WorkflowSettings.watcher')}</option>
        </select>
      </label>
      {kind === 'schedule' && (
        <div className="workflow-schedule-fields">
          <input type="hidden" name="schedule" value={JSON.stringify(schedule)} />
          <label>{t('WorkflowSettings.scheduleRule')}
            <select
              className="input"
              value={schedule.kind}
              onChange={(e) => {
                const next = e.target.value
                if (next === 'hourly') setSchedule({ kind: 'hourly', every: 4 })
                else if (next === 'daily') setSchedule({ kind: 'daily', time: '09:00' })
                else if (next === 'weekdays') setSchedule({ kind: 'weekdays', time: '09:00' })
                else if (next === 'weekly') setSchedule({ kind: 'weekly', days: [1, 3, 5], time: '09:00' })
                else setSchedule({ kind: 'manual' })
              }}
            >
              <option value="daily">{t('WorkflowSettings.scheduleDaily')}</option>
              <option value="weekdays">{t('WorkflowSettings.scheduleWeekdays')}</option>
              <option value="weekly">{t('WorkflowSettings.scheduleWeekly')}</option>
              <option value="hourly">{t('WorkflowSettings.scheduleHourly')}</option>
              <option value="manual">{t('WorkflowSettings.manual')}</option>
            </select>
          </label>
          {schedule.kind === 'hourly' && (
            <label>{t('WorkflowSettings.everyHours')}
              <select
                className="input"
                value={schedule.every}
                onChange={(e) => setSchedule({ kind: 'hourly', every: Number(e.target.value) })}
              >
                {HOURLY_EVERY.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          )}
          {(schedule.kind === 'daily' || schedule.kind === 'weekdays' || schedule.kind === 'weekly') && (
            <label>{t('WorkflowSettings.timeOfDay')}
              <input
                className="input"
                type="time"
                required
                value={schedule.time}
                onChange={(e) => setSchedule({ ...schedule, time: e.target.value || '09:00' })}
              />
            </label>
          )}
          {schedule.kind === 'weekly' && (
            <div className="workflow-weekday-row" role="group" aria-label={t('WorkflowSettings.weekdays')}>
              {weekdayNames.map((label, day) => {
                const active = schedule.days.includes(day)
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={active}
                    className="button ghost workflow-weekday-pill"
                    onClick={() => {
                      const next = active ? schedule.days.filter((d) => d !== day) : [...schedule.days, day].sort()
                      if (next.length > 0) setSchedule({ ...schedule, days: next })
                    }}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
      {kind === 'watcher' && (
        <label>{t('WorkflowSettings.resourceList')}
          <select className="input" name="resource" required defaultValue={source?.kind === 'watcher' ? source.resourceId : undefined}>
            {resources.filter((r) => r.nodeId === 'local').map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
        </label>
      )}
    </>
  )
}
