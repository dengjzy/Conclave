import { HttpError } from './http.mjs'

export function startExternalSync({ store, board, core, onChange = () => {}, onError = () => {}, intervalMs = 30000 }) {
  const pending = new Map()
  let closed = false
  async function scan(project) {
    const { sessions } = await core.request('sessionImports.list', { nodeId: project.node_id })
    let imported = 0
    for (const session of sessions) {
      const current = store.getProject(project.id)
      if (closed || current?.external_sync_since !== project.external_sync_since) break
      if (session.problem || session.cwd !== project.project_dir || session.startedAt < project.external_sync_since)
        continue
      const key = `external:${project.node_id}:${session.agent}:${session.sessionId}`
      const previous = store.getTaskByExternalId(key)
      if (previous?.line_id) {
        if (!store.getInboxByKey(key))
          store.addInbox({
            key,
            kind: 'external_imported',
            taskId: previous.id,
            title: previous.title,
            payload: { lineId: previous.line_id },
          })
        continue
      }
      const ref = { agent: session.agent, sessionId: session.sessionId }
      const lineId =
        session.conversationId ??
        (await core.request('sessionImports.import', { nodeId: project.node_id, sessions: [ref] })).conversations[0]?.id
      if (!lineId) throw new Error('Core did not return the imported Line')
      if (store.getRunByLineId(lineId)) continue
      const card =
        previous ??
        (await board.createTask({
          projectId: project.id,
          agent: session.agent,
          title: (session.title || session.firstPrompt || session.sessionId).slice(0, 500),
          description: session.firstPrompt,
          externalId: key,
          source: 'external',
          status: 'todo',
        }))
      store.createRun({ taskId: card.id, lineId, role: 'implement', workspacePath: project.project_dir })
      store.addInbox({ key, kind: 'external_imported', taskId: card.id, title: card.title, payload: { lineId } })
      await core.refresh(lineId).catch(() => {})
      imported++
      onChange()
    }
    return imported
  }
  function poll(id) {
    const project = store.getProject(id)
    if (!project) throw new HttpError(404, 'Project not found')
    if (closed || project.external_sync_since == null) return Promise.resolve(0)
    if (pending.has(id)) return pending.get(id)
    const job = scan(project).finally(() => pending.delete(id))
    pending.set(id, job)
    return job
  }
  function tick() {
    for (const project of store.listProjects()) {
      if (project.external_sync_since != null)
        poll(project.id).catch((error) => {
          if (error.code !== 'CORE_OFFLINE') onError(error)
        })
    }
  }
  const timer = setInterval(tick, intervalMs).unref()
  tick()
  return {
    poll,
    async close() {
      closed = true
      clearInterval(timer)
      await Promise.allSettled(pending.values())
    },
  }
}
