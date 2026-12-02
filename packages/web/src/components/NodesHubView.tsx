import { selectMatter, showProjectSessions, useActiveSpace, useCore, useSessionImportSupported } from '../core-store'
import { t } from '../i18n'
import { finishedRun, runStatusText } from '../matter-board'
import { NodeSettings } from './WorkflowSettings'
import { RunGateAction } from './RunGateAction'
import { ProjectSessions } from './ProjectSessions'
import './nodes-hub.css'

export function NodesHubView() {
  const { space } = useActiveSpace()
  const runs = useCore(s => s.runs).filter(run => run.spaceId === space.id && !finishedRun(run.status))
  const matters = useCore(s => s.matters)
  const imports = useSessionImportSupported()
  const projectNodeId = useCore(s => s.projectSessionNodeId)
  return (
    <section className="nodes-hub" data-testid="nodes-hub" aria-label={t('Nodes.hub')}>
      <h1>{t('Nodes.hub')}</h1>
      <NodeSettings hub />
      {imports && <div className="node-hub-views" role="group" aria-label={t('Nodes.hub')}>
        <button type="button" className="button ghost" aria-pressed={projectNodeId === null} onClick={() => useCore.setState({ projectSessionNodeId: null })}>{t('Nodes.queue')} <small>{runs.length}</small></button>
        <button type="button" className="button ghost" aria-pressed={projectNodeId !== null} data-testid="project-sessions-tab" onClick={() => showProjectSessions(projectNodeId ?? 'local')}>{t('Nodes.projectSessions')}</button>
      </div>}
      {imports && projectNodeId !== null ? <ProjectSessions nodeId={projectNodeId} /> : <section className="node-run-queue" aria-label={t('Nodes.queue')} data-testid="node-run-queue">
        {!imports && <h2>{t('Nodes.queue')} <small>{runs.length}</small></h2>}
        {runs.length === 0 && <p className="muted">{t('Nodes.noRuns')}</p>}
        {runs.map(run => {
          const matter = matters.find(row => row.id === run.matterId && row.spaceId === space.id)
          return (
            <article key={run.id} data-run-id={run.id}>
              <header>
                <div>
                  {matter && <button className="link-button" onClick={() => selectMatter(matter.id)}>{matter.title}</button>}
                  <strong>{run.workflowSnapshot.name}</strong>
                </div>
                <span className="run-status" data-status={run.status}>{runStatusText(run.status)}</span>
              </header>
              <RunGateAction run={run} />
            </article>
          )
        })}
      </section>}
    </section>
  )
}
