import { useState } from 'react'
import { DEFAULT_SPACE_ID, type Node, type NodeInspection, type WorkRun } from '@conclave/protocol'
import {
  activeSpaceSnapshot, openConversationDraft, openTerminalTab, resumeTerminalTab, selectConversation, selectMatter,
  showNodeDetails, showProjectSessions, useActiveSpace, useCore, useModelProvidersSupported, useSessionImportSupported
} from '../core-store'
import { t } from '../i18n'
import { detectedAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { finishedRun, runStatusText, spaceNodes } from '../matter-board'
import { nodeCapacity, nodeTransportText, useFederationSupported, useNodeInspection } from '../workspace-nodes'
import { SpaceFormDialog } from './MatterBoard'
import { ModelProviderSettings } from './ModelProviderSettings'
import { NodeCardActions } from './NodeCard'
import { ProjectSessions } from './ProjectSessions'
import { RunGateAction } from './RunGateAction'
import { NodeCatalog, NodeLeases } from './WorkflowSettings'
import { AgentIcon, PlusIcon, TerminalIcon } from './icons'
import './nodes-hub.css'

function nodeKind(node: Node) {
  if (node.transport.kind === 'core') return t(node.hasCredential ? 'Nodes.credentialReady' : 'Nodes.credentialMissing')
  if (node.transport.kind === 'ssh') return 'SSH'
  if (node.transport.kind === 'http') return 'HTTP'
  return t(node.transport.kind === 'local' ? 'WorkflowSettings.transportLocal' : 'WorkflowSettings.transportCmd')
}

function NodeDot({ node, held }: { node: Node; held?: boolean }) {
  return <span className="node-dot" data-status={node.status} data-held={held} aria-hidden="true" />
}

function NodeChecks({ node, inspection }: { node: Node; inspection?: NodeInspection }) {
  const localEnvironment = useCore(s => s.environment)
  const providers = useCore(s => s.modelProviders)
  const runtime = inspection?.core
  const environment = runtime?.environment ?? (node.id === 'local' ? localEnvironment : null)
  const routes = node.id === 'local' ? providers : runtime?.modelProviders
  const daemon = runtime?.rustDaemon ? 'Rust Daemon' : 'Daemon'
  const checks = environment?.checks.filter(check => check.status !== 'missing')
  const transport = node.transport
  return (
    <div className="node-inspection-grid" data-testid="node-inspection">
      <div className="node-check">
        <span>{t('Nodes.connection')}</span>
        <strong><NodeDot node={node} />{t(`Matter.node${node.status}`)}</strong>
        <small>{nodeTransportText(node)}</small>
      </div>
      <div className="node-check">
        <span>{t('Nodes.runtime')}</span>
        {runtime ? <>
          <strong>{t(runtime.compatible ? 'Nodes.coreVersion' : 'Nodes.incompatible', { version: runtime.serverVersion, protocol: runtime.protocolVersion })}</strong>
          <small>
            {runtime.daemonVersion && runtime.daemonProtocolVersion !== undefined
              ? t('Nodes.daemonVersion', { daemon, version: runtime.daemonVersion, protocol: runtime.daemonProtocolVersion })
              : t(runtime.daemon ? 'Nodes.runtimeReady' : 'Nodes.runtimeUnavailable', { runtime: daemon })}
          </small>
        </> : <small>{t(transport.kind === 'core' || node.id === 'local' ? 'Nodes.checkPending' : 'Nodes.workerOnly')}</small>}
      </div>
      <div className="node-check">
        <span>{t('Nodes.terminalAndCli')}</span>
        {runtime && <strong>{t(runtime.pty ? 'Nodes.runtimeReady' : 'Nodes.runtimeUnavailable', { runtime: 'PTY' })}</strong>}
        <small aria-label={t('Nodes.cliTools')}>
          {checks?.map(check => [check.tool, check.version].filter(Boolean).join(' ')).join(' · ') ||
            t(environment ? 'Nodes.noTools' : 'Nodes.checkPending')}
        </small>
      </div>
      <div className="node-check">
        <span>{t('Nodes.routeSummary')}</span>
        {routes && <strong>{t('Nodes.routeCount', { count: routes.length })}</strong>}
        <small>{routes ? routes.map(provider => `${provider.name} · ${provider.defaultModel}`).join(' · ') || t('Nodes.noRoutes')
          : t(transport.kind === 'core' ? 'Nodes.checkPending' : 'Nodes.workerOnly')}</small>
      </div>
    </div>
  )
}

function assignedTo(run: WorkRun, nodeId: string) {
  const step = run.workflowSnapshot.steps.find(step => step.key === run.currentStepKey) ?? run.workflowSnapshot.steps[0]
  if (step?.kind === 'exec') return step.exec.nodeId === nodeId
  const agents = step?.kind === 'parallel' ? step.lanes.map(lane => lane.agent) : step?.kind === 'agent' ? [step.agent] : []
  return agents.some(agent => [agent.hostNodeId, ...agent.leaseNodeIds, ...agent.mcpNodeIds].includes(nodeId))
}

function NodeRunQueue({ nodeId }: { nodeId: string }) {
  const { space } = useActiveSpace()
  const leases = useCore(s => s.leases)
  const runs = useCore(s => s.runs).filter(run => run.spaceId === space.id && !finishedRun(run.status) &&
    (run.status === 'waiting_human' || assignedTo(run, nodeId) || leases.some(lease => lease.nodeId === nodeId && lease.runId === run.id && lease.status !== 'released')))
  const matters = useCore(s => s.matters)
  return (
    <section className="node-run-queue" aria-label={t('Nodes.queue')} data-testid="node-run-queue">
      <h3>{t('Nodes.queue')} <small>{runs.length}</small></h3>
      {runs.length === 0 && <p className="muted">{t('Nodes.noRuns')}</p>}
      {runs.map(run => {
        const matter = matters.find(row => row.id === run.matterId && row.spaceId === space.id)
        return (
          <article key={run.id} data-run-id={run.id}>
            <header>
              <div>
                {matter && <button type="button" className="link-button" onClick={() => selectMatter(matter.id)}>{matter.title}</button>}
                <strong>{run.workflowSnapshot.name}</strong>
              </div>
              <span className="run-status" data-status={run.status}>{runStatusText(run.status)}</span>
            </header>
            <RunGateAction run={run} />
          </article>
        )
      })}
    </section>
  )
}

function NodeSessions({ node, nodes, project, projectAvailable }: {
  node: Node; nodes: Node[]; project: boolean; projectAvailable: boolean
}) {
  const { space } = useActiveSpace()
  const conversations = useCore(s => s.conversations)
  const active = Object.values(conversations).filter(conversation =>
    (conversation.spaceId ?? DEFAULT_SPACE_ID) === space.id && (conversation.nodeId ?? 'local') === node.id &&
    (conversation.sessionId || conversation.starting) && conversation.archivedAt == null && !conversation.deletion
  ).sort((left, right) => right.updatedAt - left.updatedAt)
  const terminals = useCore(s => s.terminals).filter(terminal =>
    (terminal.spaceId ?? DEFAULT_SPACE_ID) === space.id && (terminal.nodeId ?? 'local') === node.id && !terminal.exited
  )
  const matters = useCore(s => s.matters)
  return (
    <section className="node-session-panel node-surface">
      <div className="node-hub-views" role="group" aria-label={t('Nodes.sessionViews')}>
        <button type="button" className="button ghost" aria-pressed={!project} data-testid="active-sessions-tab"
          onClick={() => showNodeDetails(node.id)}>{t('Nodes.activeSessions', { count: active.length + terminals.length })}</button>
        {projectAvailable && <button type="button" className="button ghost" aria-pressed={project} data-testid="project-sessions-tab"
          onClick={() => showProjectSessions(node.id)}>{t('Nodes.projectSessions')}</button>}
      </div>
      {project && projectAvailable ? <ProjectSessions node={node} /> : (
        <div className="node-session-content">
          {active.length + terminals.length === 0 && <p className="muted">{t('Nodes.noActiveSessions')}</p>}
          {(active.length > 0 || terminals.length > 0) && <div className="node-live-sessions">
            {terminals.map(terminal => (
              <div className="node-live-row" key={terminal.id}>
                <TerminalIcon />
                <div><strong>{terminal.title}</strong><small className="mono">{terminal.cwd}</small></div>
                <button type="button" className="button" data-testid="node-resume-terminal" onClick={() => resumeTerminalTab(terminal.id)}>{t('Nodes.resumeTerminal')}</button>
              </div>
            ))}
            {active.map(conversation => {
              const matter = conversation.workflowManaged ? matters.find(matter => matter.spaceId === space.id && matter.id === conversation.taskId) : undefined
              return <div className="node-live-row" key={conversation.id}>
                <AgentIcon agent={conversation.agent} />
                <div><strong>{conversation.title}</strong><small>{agentLabel(conversation.agent)} · <span className="mono">{conversation.workspacePath}</span></small></div>
                {(!conversation.workflowManaged || matter) && <button type="button" className="button" data-testid="node-resume-conversation"
                  onClick={() => matter ? selectMatter(matter.id) : selectConversation(conversation.id, true)}>
                  {t(matter ? 'Nodes.openMatter' : 'SessionImportSettings.open')}
                </button>}
              </div>
            })}
          </div>}
          <NodeRunQueue nodeId={node.id} />
          <NodeLeases nodes={nodes} nodeId={node.id} />
        </div>
      )}
    </section>
  )
}

function NodeDetail({ node, nodes, project, edit, erase, busy }: {
  node: Node; nodes: Node[]; project: boolean; edit: () => void; erase: () => void; busy: boolean
}) {
  const { space } = useActiveSpace()
  const federation = useFederationSupported()
  const projectAvailable = useSessionImportSupported()
  const modelProviders = useModelProvidersSupported()
  const local = node.id === 'local'
  const core = federation && node.transport.kind === 'core'
  const direct = local || (core && node.status === 'online')
  const canChat = direct && (local || node.supportsAgentHost)
  const { inspection, refresh } = useNodeInspection(local || core ? node.id : undefined, true)
  const [opening, setOpening] = useState(false)
  const [showRuntime, setShowRuntime] = useState(false)
  const runtimeExpanded = !project || showRuntime
  const transport = node.transport
  const workPath = transport.kind === 'ssh' ? transport.defaultCwd
    : transport.kind === 'core' ? node.sharedMountRoot ?? transport.sshTarget?.remoteHome
      : node.sharedMountRoot ?? (local ? space.projectPaths[0] : undefined)
  const paths = local ? space.projectPaths : node.sharedMountRoot ? [node.sharedMountRoot] : []
  const installed = detectedAgents(inspection?.core?.environment ?? null)
  const open = async () => {
    setOpening(true)
    try { await openTerminalTab(node.id, local ? workPath : node.sharedMountRoot ?? undefined) } finally { setOpening(false) }
  }
  return (
    <div className="node-detail" data-testid="node-detail">
      <header className="node-detail-header node-surface">
        <div className="node-detail-name">
          <div><h1>{node.label}</h1><span className="node-badge">{core ? t('Nodes.coreTransport') + ' · ' : ''}{nodeKind(node)}</span></div>
          <p className="node-description">{nodeTransportText(node)}{workPath && ' · ' + workPath}</p>
        </div>
        {(direct || core) && <div className="node-detail-launch">
          <button type="button" className="button" data-testid="node-open-terminal" disabled={!direct || opening}
            onClick={() => void open()}>{t('Nodes.openTerminal')}</button>
          <button type="button" className="button primary" data-testid="node-new-conversation" disabled={!canChat}
            onClick={() => openConversationDraft(paths, null, node.id)}>{t('Nodes.openSession')}</button>
        </div>}
      </header>
      <section className="node-runtime node-surface">
        <header>
          <h2>{t('Nodes.runtimeChecks')}</h2>
          {!runtimeExpanded && <p className="node-runtime-status">
            <NodeDot node={node} />{t(`Matter.node${node.status}`)}
            {inspection?.core && <> · {t(inspection.core.pty ? 'Nodes.runtimeReady' : 'Nodes.runtimeUnavailable', { runtime: 'PTY' })}</>}
          </p>}
          <div className="node-runtime-controls">
            {runtimeExpanded && <>
              <NodeCardActions node={node} onProbe={refresh} />
              <button type="button" className="button ghost" data-testid="node-edit" disabled={busy} onClick={edit}>{t('WorkflowSettings.edit')}</button>
              {!local && <button type="button" className="button ghost" data-testid="node-delete" disabled={busy} onClick={erase}>{t('ConfirmDialog.delete')}</button>}
            </>}
            {project && <button type="button" className="link-button" aria-expanded={showRuntime}
              onClick={() => setShowRuntime(value => !value)}>{t(showRuntime ? 'Nodes.hideRuntime' : 'Nodes.showRuntime')}</button>}
          </div>
        </header>
        {runtimeExpanded && <NodeChecks node={node} inspection={inspection} />}
      </section>
      {runtimeExpanded && (local || core) && modelProviders && <section className="node-route-settings node-surface" aria-label={t('Nodes.manageRoutes')}>
        {direct ? <ModelProviderSettings nodeId={local ? undefined : node.id} nodeView onChange={refresh}
          onStart={canChat ? provider => {
            const agent = provider.agents.find(agent => installed.includes(agent))
            openConversationDraft(paths, null, node.id, agent ?? provider.agents[0], provider.id)
          } : undefined} /> : <><h2>{t('Nodes.manageRoutes')}</h2><p className="muted">{t('Nodes.offlineHistory')}</p></>}
      </section>}
      <NodeSessions node={node} nodes={nodes} project={project} projectAvailable={projectAvailable && (local || core)} />
    </div>
  )
}

export function NodesHubView() {
  const { space } = useActiveSpace()
  const nodes = spaceNodes(useCore(s => s.nodes), space.id)
  const selectedNodeId = useCore(s => s.selectedNodeId)
  const project = useCore(s => s.projectSessionNodeId !== null)
  const occupancy = useCore(s => s.nodeOccupancy)
  const selected = nodes.find(node => node.id === selectedNodeId) ?? nodes.find(node => node.id === space.defaultNodeId) ?? nodes[0]
  const select = (id: string) => project ? showProjectSessions(id) : showNodeDetails(id)
  return (
    <section className="nodes-hub" data-testid="nodes-hub" aria-label={t('Shell.nodes')}>
      <NodeCatalog nodes={nodes} onNodeCreated={id => { if (activeSpaceSnapshot().space.id === space.id) select(id) }}
        renderCatalog={({ add, edit, erase, busy, editor, closeEditor }) => (
        <div className="node-master-detail">
          <section className="node-directory node-surface" aria-label={t('Nodes.directory')} data-testid="node-list">
            <h2>{t('Nodes.directory')}</h2>
            <div className="node-directory-list" role="group" aria-label={t('Nodes.target')}>
              {nodes.map(node => {
                const held = occupancy[node.id] ?? 0
                return (
                  <button key={node.id} type="button" className="settings-row node-directory-row" data-node-id={node.id} data-testid="node-select"
                    aria-pressed={selected?.id === node.id} onClick={() => select(node.id)}>
                    <span className="node-directory-label"><NodeDot node={node} held={held > 0} /><strong>{node.label}</strong><span className="node-badge">{nodeKind(node)}</span></span>
                    <span className="node-description">{nodeTransportText(node)}</span>
                    <small>{t(`Matter.node${node.status}`)} · {nodeCapacity(node, held)}{held > 0 && ' · ' + t('Nodes.inUse')}</small>
                    {space.defaultNodeId === node.id && <span className="node-badge node-default">{t('Nodes.currentDefault')}</span>}
                  </button>
                )
              })}
            </div>
            {selected && <select className="input node-mobile-select" data-testid="node-mobile-select" value={selected.id} aria-label={t('Nodes.target')}
              onChange={event => select(event.target.value)}>
              {nodes.map(node => <option key={node.id} value={node.id}>{node.label}</option>)}
            </select>}
            <button type="button" className="button node-add" data-testid="node-new" disabled={busy} onClick={add}><PlusIcon />{t('Nodes.connectNode')}</button>
          </section>
          {selected && <NodeDetail key={selected.id} node={selected} nodes={nodes} project={project} edit={() => edit(selected)} erase={() => erase(selected)} busy={busy} />}
          {editor && <SpaceFormDialog title={t('Nodes.nodeConfiguration')} close={closeEditor}>{editor}</SpaceFormDialog>}
        </div>
      )} />
    </section>
  )
}
