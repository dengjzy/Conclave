import type { ReactNode } from 'react'
import type { Node } from '@conclave/protocol'
import { openConversationDraft, selectMatter, setFileQuickOpen, setSection, showNodeDetails, useActiveSpace, useCore } from '../core-store'
import { getLocale, t, type MessageKey } from '../i18n'
import { agentLabel } from '../labels'
import { inferredStageSemantic, matterStages, normalizeMatterStage, pendingGate, runStatusText, visibleMatters } from '../matter-board'
import { usePreferences } from '../preferences'
import { openWorkspaceConversation, useWorkspaceActivity } from '../workspace-read'
import { selectSavedWorkbenchView, useSavedWorkbenchViews } from '../saved-workbench-state'
import { savedViewName } from '../workbench-view-text'
import { RunGateAction } from './RunGateAction'
import './workspace-overview.css'

const previewLength = 5

function SummaryLink({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return <button type="button" className="link-button workspace-summary-link" onClick={onClick}>
    {children}<span aria-hidden="true"> →</span>
  </button>
}

function SummarySection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section className="workspace-summary">
    <header className="workspace-summary-heading"><h2>{title}</h2>{action}</header>
    <div className="workspace-summary-body">{children}</div>
  </section>
}

function SummaryRow({ title, detail, actions, review }: {
  title: string; detail?: ReactNode; actions: ReactNode; review?: boolean
}) {
  return <div className="workspace-summary-row" data-review={review || undefined}>
    <div className="workspace-row-content"><strong>{title}</strong>{detail && <span>{detail}</span>}</div>
    <div className="workspace-row-actions">{actions}</div>
  </div>
}

const statusLabels = {
  online: 'Matter.nodeonline', offline: 'Matter.nodeoffline',
  degraded: 'Matter.nodedegraded', unknown: 'Matter.nodeunknown'
} satisfies Record<Node['status'], MessageKey>

function OverviewMetric({ id, label, value, link }: {
  id: 'attention' | 'running' | 'outputs' | 'nodes'; label: string; value?: number | string | null; link: () => void
}) {
  return <button type="button" className="workspace-metric" data-testid={`overview-metric-${id}`} data-kind={id} onClick={link}>
    <span>{label}</span><strong><i aria-hidden="true" />{value ?? '—'}</strong>
  </button>
}

type Props = { onOpenTerminal: (nodeId: string, cwd?: string) => void; onResumeTerminal: (id: string) => void }

export function OverviewView({ onOpenTerminal, onResumeTerminal }: Props) {
  const spaceId = usePreferences(s => s.activeSpaceId)
  const { space } = useActiveSpace()
  const matters = useCore(s => s.matters)
  const runs = useCore(s => s.runs)
  const nodes = useCore(s => s.nodes)
  const rpc = useCore(s => s.rpc)
  const { value: activity, unavailable } = useWorkspaceActivity(spaceId)
  const { views, ready: viewsReady, available: viewsAvailable, error: viewsError } = useSavedWorkbenchViews(spaceId)
  const stages = matterStages(space, matters)
  const currentMatters = visibleMatters(matters, spaceId).filter(matter => {
    const stage = stages.find(stage => stage.key === normalizeMatterStage(space, matter.stage))
    return (stage?.semantic ?? inferredStageSemantic(stage?.key ?? matter.stage)) !== 'done'
  }).sort((a, b) => b.updatedAt - a.updatedAt)
  const attention = runs.filter(run => run.spaceId === spaceId && ['queued', 'waiting_node', 'waiting_human', 'waiting_verification'].includes(run.status))
  const online = activity?.nodes.map(machine => machine.node) ?? nodes
  const machines = (activity?.nodes ?? nodes.map(node => ({ node, agents: [] }))).filter(({ node }) =>
    node.id === 'local' || (node.transport.kind === 'core' && node.hasCredential))
  const nodeName = (nodeId = 'local') => nodeId === 'local' ? t('Overview.local') : online.find(node => node.id === nodeId)?.label ?? nodeId
  const toNodes = () => setSection('nodes')
  const toMatters = () => setSection('matters')
  const toDelivery = () => setSection('delivery')
  const focusAttention = () => document.getElementById('overview-attention')?.focus()
  const focusRunning = () => document.getElementById('overview-running')?.focus()
  const unavailableText = unavailable ? t('WorkspaceRead.upgrade') : activity === null ? t('WorkspaceRead.unavailable') : t('WorkspaceRead.loading')
  const emptyViews = rpc && !viewsAvailable ? 'WorkspaceRead.upgrade' : viewsReady ? 'Overview.noViews' : 'WorkspaceRead.loading'

  return <div className="workspace-summary-scroll" data-testid="overview">
    <div className="workspace-summary-page">
      <header className="workspace-summary-title">
        <h1>{t('Overview.title')}</h1>
        <button type="button" className="button" onClick={() => setFileQuickOpen(true, true)}>+ {t('Overview.capture')}</button>
      </header>
      <div className="workspace-metrics">
        <OverviewMetric id="attention" label={t('Overview.attention')} value={attention.length} link={focusAttention} />
        <OverviewMetric id="running" label={t('Overview.running')} value={activity?.runningCount} link={focusRunning} />
        <OverviewMetric id="outputs" label={t('Overview.outputs')} value={activity?.pendingOutputs} link={toDelivery} />
        <OverviewMetric id="nodes" label={t('Overview.health')} value={online.length ? `${online.filter(node => node.status === 'online').length}/${online.length}` : undefined} link={toNodes} />
      </div>
      <div className="workspace-overview-grid">
        <div className="workspace-overview-column">
          <div id="overview-attention" tabIndex={-1}>
            <SummarySection title={t('Overview.attentionHeading')} action={<SummaryLink onClick={toNodes}>{t('Nodes.queue')}</SummaryLink>}>
              {attention.length ? attention.slice(0, previewLength).map(run => {
                const matter = matters.find(row => row.id === run.matterId)
                const gate = pendingGate(run)
                return <SummaryRow key={run.id} title={matter?.title ?? run.workflowSnapshot.name} detail={runStatusText(run.status)} review={Boolean(gate)}
                  actions={<>{gate && <RunGateAction run={run} />}{matter &&
                    <button type="button" className="button" onClick={() => selectMatter(matter.id)}>{t('Overview.openMatter')}</button>}</>} />
              }) : <p className="workspace-summary-empty">{t('Overview.noAttention')}</p>}
            </SummarySection>
          </div>
          <SummarySection title={t('Overview.inbox')} action={<SummaryLink onClick={toMatters}>{t('Overview.openInbox')}</SummaryLink>}>
            {currentMatters.length ? currentMatters.slice(0, previewLength).map(matter => {
              const stage = stages.find(stage => stage.key === normalizeMatterStage(space, matter.stage))?.title ?? matter.stage
              const date = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium' }).format(matter.updatedAt)
              return <SummaryRow key={matter.id} title={matter.title} detail={[matter.externalRef?.externalKey, stage, date].filter(Boolean).join(' · ')}
                actions={<button type="button" className="button" onClick={() => selectMatter(matter.id)}>{t('Overview.openMatter')}</button>} />
            }) : <p className="workspace-summary-empty">{t('Overview.noMatters')}</p>}
          </SummarySection>
        </div>
        <div className="workspace-overview-column">
          <SummarySection title={t('Overview.machines')} action={<SummaryLink onClick={toNodes}>{t('Overview.manageNodes')}</SummaryLink>}>
            {machines.length ? machines.map(({ node, agents }) => <SummaryRow key={node.id} title={nodeName(node.id)}
              detail={<><i className="workspace-node-dot" data-status={node.status} aria-hidden="true" />
                {[t(statusLabels[node.status]), ...agents.map(agentLabel)].join(' · ')}</>}
              actions={<>
                <button type="button" className="button" data-testid={`overview-session-${node.id}`}
                  disabled={node.status !== 'online' || !node.supportsAgentHost}
                  onClick={() => openConversationDraft(node.id === 'local' ? undefined : node.sharedMountRoot ? [node.sharedMountRoot] : [], null, node.id)}>{t('Overview.openSession')}</button>
                <button type="button" className="button" data-testid={`overview-terminal-${node.id}`}
                  disabled={node.status !== 'online'} onClick={() => onOpenTerminal(node.id, node.sharedMountRoot ?? (node.id === 'local' ? space.projectPaths[0] : undefined))}>{t('Overview.openTerminal')}</button>
              </>} />) : <p className="workspace-summary-empty">{unavailableText}</p>}
          </SummarySection>
          <div id="overview-running" tabIndex={-1}>
            <SummarySection title={t('Overview.runningHeading')} action={<SummaryLink onClick={toNodes}>{t('Overview.manageNodes')}</SummaryLink>}>
              {activity?.conversations.slice(0, previewLength).map(chat => <SummaryRow key={chat.id} title={chat.title || agentLabel(chat.agent)}
                detail={`${agentLabel(chat.agent)} · ${nodeName(chat.nodeId)}`}
                actions={<button type="button" className="button" data-testid={`overview-resume-${chat.id}`}
                  onClick={() => chat.matterId ? selectMatter(chat.matterId) : chat.workflowManaged
                    ? showNodeDetails(chat.nodeId ?? 'local') : void openWorkspaceConversation(chat.id, spaceId)}>{t('Matter.resume')}</button>} />)}
              {activity?.terminals.slice(0, previewLength).map(shell => <SummaryRow key={shell.id} title={`${t('Overview.terminal')} · ${shell.title}`}
                detail={`${nodeName(shell.nodeId)} · ${shell.cwd}`}
                actions={<button type="button" className="button" data-testid={`overview-resume-${shell.id}`} onClick={() => onResumeTerminal(shell.id)}>{t('Matter.resume')}</button>} />)}
              {activity ? activity.conversations.length + activity.terminals.length === 0 && <p className="workspace-summary-empty">{t('Overview.noRunningHere')}</p>
                : <p className="workspace-summary-empty">{unavailableText}</p>}
            </SummarySection>
          </div>
          <SummarySection title={t('Overview.views')} action={<SummaryLink onClick={toMatters}>{t('Overview.openInbox')}</SummaryLink>}>
            <div className="workspace-summary-views" data-testid="overview-saved-views">
              {views.map(view => <button type="button" key={view.id} className="button" data-testid={`overview-view-${view.id}`} onClick={() => {
                selectSavedWorkbenchView(spaceId, view.id)
                toMatters()
              }}>{savedViewName(view)} <span className="muted">{view.count}</span></button>)}
              {views.length === 0 && <p>{viewsError || t(emptyViews)}</p>}
            </div>
          </SummarySection>
        </div>
      </div>
    </div>
  </div>
}
