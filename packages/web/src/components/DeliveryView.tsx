import type { Artifact } from '@conclave/protocol'
import { selectMatter, useCore } from '../core-store'
import { getLocale, t, type MessageKey } from '../i18n'
import { runStatusText } from '../matter-board'
import { usePreferences } from '../preferences'
import { openWorkspaceConversation, useWorkspaceDelivery } from '../workspace-read'
import { DeliveryCenter } from './DeliveryCenter'
import './workspace-overview.css'

const artifactKind = {
  file: 'Delivery.file', folder: 'Delivery.folder', media: 'Delivery.media', media_bundle: 'Delivery.mediaBundle',
  git_branch: 'Delivery.gitBranch', git_commit: 'Delivery.gitCommit', diff_summary: 'Delivery.diffSummary',
  log_bundle: 'Delivery.logBundle', transcript: 'Delivery.transcript', report: 'Delivery.report', json: 'Delivery.json'
} satisfies Record<Artifact['kind'], MessageKey>

export function DeliveryView() {
  const spaceId = usePreferences(s => s.activeSpaceId)
  const matters = useCore(s => s.matters)
  const runs = useCore(s => s.runs)
  const conversations = useCore(s => s.conversations)
  const { value, unavailable } = useWorkspaceDelivery(spaceId)
  const date = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' })
  const pending = unavailable ? t('WorkspaceRead.upgrade') : value === null ? t('WorkspaceRead.unavailable') : t('WorkspaceRead.loading')
  const source = (matterId: string | null, conversationId: string | null) => {
    const matter = matterId && matters.find(row => row.id === matterId)
    if (matter) return <button type="button" className="button" data-testid="delivery-source" onClick={() => selectMatter(matter.id)}>{t('Overview.openMatter')}</button>
    if (!conversationId || conversations[conversationId]?.workflowManaged) return null
    return <button type="button" className="button" data-testid="delivery-source"
      onClick={() => void openWorkspaceConversation(conversationId, spaceId, true)}>{t('Matter.openChat')}</button>
  }

  return <div className="workspace-summary-scroll" data-testid="delivery">
    <div className="workspace-summary-page workspace-delivery">
      <header className="workspace-summary-title"><h1>{t('Ledger.title')}</h1></header>
      <DeliveryCenter key={spaceId} spaceId={spaceId}/>
      {value ? <>
        <section className="workspace-summary">
          <header className="workspace-summary-heading"><h2>{t('Matter.artifacts')}</h2><span>{value.artifacts.length}</span></header>
          <div className="workspace-summary-body">
            {value.artifacts.length ? value.artifacts.map(artifact => {
              const run = runs.find(row => row.id === artifact.runId)
              const matterId = artifact.matterId ?? run?.matterId ?? null
              const matter = matters.find(row => row.id === matterId)
              return <article key={artifact.id} className="workspace-summary-row" data-testid={`delivery-artifact-${artifact.id}`}>
                <div className="workspace-row-content">
                  <strong>{artifact.title}</strong>
                  <span>{[t(artifactKind[artifact.kind]), matter?.title, date.format(artifact.createdAt)].filter(Boolean).join(' · ')}</span>
                  <code title={artifact.digest ?? artifact.uriOrPath}>{artifact.digest ?? artifact.uriOrPath}</code>
                </div>
                <div className="workspace-row-actions">
                  <span className="delivery-status">{run ? runStatusText(run.status) : t('Delivery.recorded')}</span>
                  {source(matterId, null)}
                </div>
              </article>
            }) : <p className="workspace-summary-empty">{t('Matter.noArtifacts')}</p>}
          </div>
        </section>
        <section className="workspace-summary">
          <header className="workspace-summary-heading"><h2>{t('Delivery.history')}</h2><span>{value.commits.length}</span></header>
          <div className="workspace-summary-body">
            {value.commits.length ? value.commits.map(commit => <article key={`${commit.project}/${commit.sha}`}
              className="workspace-summary-row" data-testid={`delivery-commit-${commit.sha}`}>
              <div className="workspace-row-content"><strong>{commit.subject}</strong><code>{commit.sha} · {commit.project}</code></div>
              <div className="workspace-row-actions"><span className="delivery-status">{t('Delivery.committed')}</span>{source(commit.matterId, commit.conversationId)}</div>
            </article>) : <p className="workspace-summary-empty">{t('Delivery.noCommits')}</p>}
          </div>
        </section>
      </> : <p className="workspace-summary-empty" role="status">{pending}</p>}
    </div>
  </div>
}
