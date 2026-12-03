import { useEffect, useRef, useState } from 'react'
import { workflowHostNodes, type Artifact, type Matter, type PeerMessage, type RpcConnection, type StepRun, type WorkRun } from '@conclave/protocol'
import { loadConversation, perform, refreshSpace, selectMatter, setSettingsOpen, useActiveSpace, useCore } from '../core-store'
import { finishedRun, matterStages, normalizeMatterStage, runStatusText, spaceNodes } from '../matter-board'
import { t } from '../i18n'
import { ConversationView } from './ConversationView'
import { ArrowLeftIcon } from './icons'

function RunTimeline({ run, showChat }: { run: WorkRun; showChat: (id: string) => void }) {
  const rpc = useCore((s) => s.rpc)
  const revision = useCore((s) => s.workflowRevision)
  const [steps, setSteps] = useState<StepRun[]>([])
  const [messages, setMessages] = useState<PeerMessage[]>([])
  useEffect(() => {
    if (!rpc) return
    let live = true
    void perform(async (client) => {
      const [nextSteps, nextMessages] = await Promise.all([
        client.call('runs.steps', { runId: run.id }),
        run.workflowSnapshot.peerPolicy?.enabled ? client.call('peer.messages', { runId: run.id }) : []
      ])
      if (live) {
        setSteps(nextSteps)
        setMessages(nextMessages)
      }
    })
    return () => { live = false }
  }, [rpc, run.id, run.workflowSnapshot.peerPolicy?.enabled, revision])
  return <RunHistory run={run} steps={steps} messages={messages} showChat={showChat} />
}

export function RunHistory({
  run, steps, messages, showChat
}: {
  run: WorkRun
  steps: StepRun[]
  messages: PeerMessage[]
  showChat: (id: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const leases = useCore((state) => state.leases)
  const nodes = useCore((state) => state.nodes)
  const [verifying, setVerifying] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [outcome, setOutcome] = useState<'succeeded' | 'failed'>('succeeded')
  const act = async (action: (client: RpcConnection) => Promise<unknown>) => {
    setBusy(true)
    try {
      await perform(action)
      await refreshSpace()
    } finally {
      setBusy(false)
    }
  }
  const runHosts = [...new Set(steps.map((s) => nodes.find((n) => n.id === s.hostNodeId)?.label ?? s.hostNodeId))]
  return (
    <article className="matter-run" data-status={run.status}>
      <header>
        <div className="matter-run-title">
          <h3>{run.workflowSnapshot.name}</h3>
          <small className="run-status" data-status={run.status}>{runStatusText(run.status)}</small>
          {runHosts.length > 0 && <span className="matter-tag">{runHosts.join(' · ')}</span>}
        </div>
        {!finishedRun(run.status) && (
          <button className="link-button" disabled={busy} onClick={() => void act((client) => client.call('runs.cancel', { id: run.id }))}>
            {t('Matter.cancelRun')}
          </button>
        )}
      </header>
      <ol className="matter-steps">
        {steps.map((step) => {
          const def = run.workflowSnapshot.steps.find((row) => row.key === step.stepKey)
          const gate = def?.kind === 'gate'
          const assigned = [...new Set([step.hostNodeId, ...step.leaseNodeIds])]
          const nodeLabels = assigned.map((id) => nodes.find((node) => node.id === id)?.label ?? id)
          const host = `${t('Matter.host')}: ${step.hostNodeId}`
          const nodeRoles = step.leaseNodeIds.length ? `${host} · ${t('Matter.leased')}: ${step.leaseNodeIds.join(', ')}` : host
          const canAct = !finishedRun(run.status) && !finishedRun(step.status)
          const held = leases.filter((lease) => lease.stepRunId === step.id)
          const verificationRequested = step.nodeVerificationPending || held.some((lease) => lease.verifyNote && lease.status === 'released')
          const canVerify = canAct && def?.kind === 'exec' && step.startedAt != null && !step.externalRunId && verificationRequested && !held.some((lease) => lease.status === 'unverified')
          return (
            <li key={step.id} data-status={step.status}>
              <div className="matter-step-head">
                <b>{def?.title ?? step.stepKey}</b>
                <small className="matter-step-meta">
                  {step.laneKey ? `${step.laneKey} · ` : ''}#{step.attempt} · <span className="matter-step-node" title={nodeRoles}>{nodeLabels.join(', ')}</span>
                </small>
              </div>
              <p className="step-status">
                {runStatusText(step.status)}
                {step.humanPending && !gate && ` · ${t('Matter.paused')}`}
                {step.nodeVerificationPending && ` · ${t('Matter.verification')}`}
              </p>
              {gate && <p className="matter-gate-prompt">{def.gate.prompt}</p>}
              {(step.error || step.outputSummary) && <p className={step.error ? 'matter-step-error' : 'matter-step-output'}>{step.error ?? step.outputSummary}</p>}
              <div className="matter-actions">
                {canAct && gate && step.status === 'waiting_human' && (
                  <button disabled={busy} className="button primary" data-testid="gate-approve" onClick={() => void act((client) => client.call('runs.approve', { stepRunId: step.id }))}>
                    {t('Matter.approve')}
                  </button>
                )}
                {canAct && !gate && (
                  <button disabled={busy} className="link-button" onClick={() => void act((client) => client.call('runs.setHumanPending', { stepRunId: step.id, pending: !step.humanPending }))}>
                    {step.humanPending ? t('Matter.resume') : t('Matter.pause')}
                  </button>
                )}
                {canVerify && <button disabled={busy} className="link-button" onClick={() => { setVerifying(step.id); setNote('') }}>{t('Matter.verify')}</button>}
                {def && step.status === 'failed' && step.attempt <= def.maxRetries && !steps.some((next) => next.stepKey === step.stepKey && next.laneKey === step.laneKey && next.attempt > step.attempt) && run.status !== 'cancelled' && (
                  <button disabled={busy} className="link-button" onClick={() => void act((client) => client.call('runs.retry', { stepRunId: step.id }))}>{t('Matter.retry')}</button>
                )}
                {step.conversationId && (
                  <button className="link-button" onClick={() => { if (step.conversationId) showChat(step.conversationId) }}>
                    {t('Matter.openChat')}
                  </button>
                )}
              </div>
              {verifying === step.id && (
                <form className="matter-verify-form" onSubmit={(event) => {
                  event.preventDefault()
                  void act(async (client) => { await client.call('runs.verifyStep', { stepRunId: step.id, outcome, note }); setVerifying(null) })
                }}>
                  <input required maxLength={1000} aria-label={t('Matter.note')} placeholder={t('Matter.note')} value={note} onChange={(event) => setNote(event.target.value)} />
                  <select aria-label={t('Matter.outcome')} value={outcome} onChange={(event) => setOutcome(event.target.value === 'failed' ? 'failed' : 'succeeded')}>
                    <option value="succeeded">{t('Matter.succeeded')}</option>
                    <option value="failed">{t('Matter.failed')}</option>
                  </select>
                  <button className="button primary" disabled={busy || !note.trim()}>{t('Matter.verify')}</button>
                </form>
              )}
            </li>
          )
        })}
      </ol>
      {run.workflowSnapshot.peerPolicy?.enabled && (
        <section className="peer-messages">
          <h3>{t('Matter.messages')}</h3>
          {messages.map((message) => (
            <p key={message.id}>
              <b>{message.fromPeer} → {message.toPeer}</b> · <small>{message.status}</small>
              <br />
              {message.body}
            </p>
          ))}
        </section>
      )}
    </article>
  )
}

function MatterProperties({ matter }: { matter: Matter }) {
  const { space } = useActiveSpace()
  const resources = useCore((s) => s.resources)
  const nodes = useCore((s) => s.nodes)
  const [draft, setDraft] = useState(matter)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    const saved = await perform((rpc) => rpc.call('matters.save', { ...draft, expectedUpdatedAt: draft.updatedAt }))
    if (saved) {
      setDraft(saved)
      await refreshSpace()
    }
    setBusy(false)
  }
  const changed = JSON.stringify(draft) !== JSON.stringify(matter)
  const currentStage = matterStages(space, [draft]).some((s) => s.key === draft.stage) ? draft.stage : normalizeMatterStage(space, draft.stage)
  return (
    <form className="matter-properties" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <input className="matter-name" aria-label={t('Matter.title')} required maxLength={200} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
      <label>{t('Matter.stage')}
        <select value={currentStage} onChange={(event) => setDraft({ ...draft, stage: event.target.value })}>
          {matterStages(space, [draft]).map((stage) => <option key={stage.key} value={stage.key}>{stage.title}</option>)}
        </select>
      </label>
      {space.fields.map((field) => {
        const props = {
          value: draft.customFields[field.key] ?? '',
          required: field.required,
          placeholder: field.placeholder,
          onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
            setDraft({ ...draft, customFields: { ...draft.customFields, [field.key]: event.target.value } })
          }
        }
        return (
          <label key={field.key}>
            {field.label}
            {field.type === 'select' ? (
              <select {...props}>
                <option value="" />
                {field.options?.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
              </select>
            ) : field.type === 'textarea' ? (
              <textarea {...props} />
            ) : (
              <input type={field.type === 'url' ? 'url' : 'text'} {...props} />
            )}
          </label>
        )
      })}
      <label>{t('Matter.body')}<textarea rows={6} value={draft.body} onChange={(event) => setDraft({ ...draft, body: event.target.value })} /></label>
      {resources.length > 0 && (
        <details>
          <summary>{t('Matter.resources')} · {resources.filter((row) => draft.resourceIds.includes(row.id)).map((row) => row.label).join(', ') || draft.resourceIds.length}</summary>
          <div className="matter-resource-choices">
            {resources.map((resource) => {
              const nodeLabel = nodes.find((n) => n.id === resource.nodeId)?.label ?? resource.nodeId
              return (
                <label className="space-choice" key={resource.id}>
                  <input
                    type="checkbox"
                    checked={draft.resourceIds.includes(resource.id)}
                    onChange={(event) => setDraft({
                      ...draft,
                      resourceIds: event.target.checked
                        ? [...draft.resourceIds, resource.id]
                        : draft.resourceIds.filter((id) => id !== resource.id)
                    })}
                  />
                  <span>{resource.label}</span>
                  <small className="muted">({nodeLabel})</small>
                </label>
              )
            })}
          </div>
        </details>
      )}
      {changed && <button className="button primary" disabled={busy}>{t('Matter.save')}</button>}
    </form>
  )
}

export function MatterDetail({ id }: { id: string }) {
  const { space } = useActiveSpace()
  const matter = useCore((s) => s.matters.find((row) => row.id === id))
  const revision = useCore((s) => s.workflowRevision)
  const workflows = useCore((s) => s.workflows)
  const nodes = useCore((s) => s.nodes)
  const resources = useCore((s) => s.resources)
  const runs = useCore((s) => s.runs).filter((run) => run.matterId === id)
  const triggers = useCore((s) => s.triggers).filter((row) => row.matterId === id)
  const [chosen, setChosen] = useState('')
  const [chosenNode, setChosenNode] = useState('')
  const [busy, setBusy] = useState(false)
  const [chat, setChat] = useState<string | null>(null)
  const [artifacts, setArtifacts] = useState<Artifact[]>([])
  const request = useRef<string | null>(null)
  const selectedWorkflow = workflows.find((row) => row.id === chosen) ?? workflows[0]
  const workflowId = selectedWorkflow?.id
  const scopedNodes = spaceNodes(nodes, space.id).filter(node => node.transport.kind !== 'core')
  const workflowHosts = workflowHostNodes(selectedWorkflow)
  const configuredHost = workflowHosts.length === 1 ? workflowHosts[0] : undefined
  const defaultHost = configuredHost && configuredHost !== 'local' ? configuredHost : space.defaultNodeId
  const effectiveNodeId = scopedNodes.some(n => n.id === chosenNode) ? chosenNode : defaultHost
  const spaceId = matter?.spaceId

  useEffect(() => {
    if (!spaceId) return
    let live = true
    void perform((rpc) => rpc.call('artifacts.list', { spaceId, matterId: id })).then((rows) => { if (live && rows) setArtifacts(rows) })
    return () => { live = false }
  }, [id, revision, spaceId])

  if (!matter) return null

  const attachedResources = resources.filter((row) => matter.resourceIds.includes(row.id) || space.resourceIds.includes(row.id))
  const mismatchedNodes = [...new Set(attachedResources.filter((r) => r.nodeId !== effectiveNodeId).map((r) => nodes.find((n) => n.id === r.nodeId)?.label ?? r.nodeId))]
  const selectedNodeLabel = scopedNodes.find((n) => n.id === effectiveNodeId)?.label ?? effectiveNodeId

  const start = async () => {
    if (busy || !workflowId) return
    setBusy(true)
    request.current ??= crypto.randomUUID()
    const requestId = request.current
    const targetNodeId = workflowHosts.length <= 1 ? effectiveNodeId : undefined
    const run = await perform((rpc) => rpc.call('runs.start', {
      spaceId: matter.spaceId,
      matterId: id,
      workflowId,
      requestId,
      ...(targetNodeId ? { targetNodeId } : {})
    }))
    if (run) {
      request.current = null
      await refreshSpace()
    }
    setBusy(false)
  }

  const toggleArchive = async () => {
    setBusy(true)
    const saved = await perform((rpc) => rpc.call('matters.save', {
      ...matter,
      expectedUpdatedAt: matter.updatedAt,
      archivedAt: matter.archivedAt == null ? Date.now() : null
    }))
    setBusy(false)
    if (saved) {
      await refreshSpace()
      if (saved.archivedAt != null) selectMatter(null)
    }
  }

  return (
    <section className="matter-detail" data-testid="matter-detail">
      <div className="matter-content">
        <div className="matter-detail-nav">
          <button className="link-button" onClick={() => selectMatter(null)}>
            <ArrowLeftIcon />
            {t('Matter.backToBoard')}
          </button>
          <button type="button" className="button ghost" disabled={busy} onClick={() => void toggleArchive()}>
            {matter.archivedAt == null ? t('Matter.archive') : t('Matter.unarchive')}
          </button>
        </div>
        <MatterProperties key={matter.updatedAt} matter={matter} />
        <section className="matter-timeline">
          <h2>{t('Matter.runs')}</h2>
          <div className="matter-actions">
            <select
              aria-label={t('Matter.workflows')}
              data-testid="workflow-select"
              value={workflowId ?? ''}
              onChange={(event) => { setChosen(event.target.value); setChosenNode(''); request.current = null }}
            >
              {!workflows.length && <option>{t('Matter.noWorkflows')}</option>}
              {workflows.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
            {workflowHosts.length > 1 ? (
              <span className="matter-tag" title={workflowHosts.join(' · ')}>{t('Matter.multiNodeRun')}</span>
            ) : scopedNodes.length > 0 && (
              <select
                aria-label={t('Matter.targetNode')}
                data-testid="run-node-select"
                value={effectiveNodeId}
                onChange={(event) => { setChosenNode(event.target.value); request.current = null }}
              >
                {scopedNodes.map((row) => (
                  <option key={row.id} value={row.id}>{row.label} · {t(`Matter.node${row.status}`)}</option>
                ))}
              </select>
            )}
            <button className="button primary" disabled={!workflowId || busy} data-testid="run-start" onClick={() => void start()}>
              {t('Matter.start')}
            </button>
            {workflows.length === 0 && (
              <button type="button" className="link-button" onClick={() => setSettingsOpen(true, 'workflows')}>
                {t('Matter.configureWorkflows')}
              </button>
            )}
          </div>
          {workflowHosts.length <= 1 && mismatchedNodes.length > 0 && workflowId && (
            <p className="matter-launch-note" role="note">
              {t('Matter.resourceNodeMismatch', { nodes: mismatchedNodes.join('、'), target: selectedNodeLabel })}
            </p>
          )}
          {runs.map((run) => <RunTimeline key={run.id} run={run} showChat={(chatId) => { void loadConversation(chatId); setChat(chatId) }} />)}
        </section>
        {chat && (
          <section className="embedded-chat">
            <div className="embedded-chat-bar">
              <button type="button" className="link-button" onClick={() => setChat(null)}>{t('Matter.closeChat')}</button>
            </div>
            <ConversationView id={chat} onClose={() => setChat(null)} />
          </section>
        )}
      </div>
      <aside className="matter-inspector">
        <h2>{t('Matter.artifacts')}</h2>
        {artifacts.length === 0 && <p className="muted">{t('Matter.noArtifacts')}</p>}
        {artifacts.map((item) => (
          <details key={item.id}>
            <summary>{item.title}</summary>
            <p>{item.outputName} · {item.kind} · r{item.revision}</p>
            <code>{item.uriOrPath}</code>
            {item.digest && <p><code>{item.digest}</code></p>}
          </details>
        ))}
        {triggers.length > 0 && (
          <section>
            <h2>{t('Matter.triggers')}</h2>
            {triggers.map((trigger) => (
              <div className="matter-trigger" key={trigger.id}>
                <label className="space-choice">
                  <input
                    type="checkbox"
                    checked={trigger.enabled}
                    onChange={(event) => {
                      const enabled = event.target.checked
                      void perform((rpc) => rpc.call('triggers.save', { ...trigger, enabled }))
                    }}
                  />
                  {trigger.name}
                </label>
                <button
                  className="link-button"
                  disabled={!trigger.enabled}
                  onClick={() => void perform((rpc) => rpc.call('triggers.fire', { id: trigger.id, eventId: crypto.randomUUID() }))}
                >
                  {t('Matter.fire')}
                </button>
              </div>
            ))}
          </section>
        )}
      </aside>
    </section>
  )
}
