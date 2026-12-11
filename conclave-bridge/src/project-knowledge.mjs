import { HttpError, isObject } from './http.mjs'
import { createFreshResume } from './fresh-resume.mjs'
import { refreshedStats, runStats } from './ratings.mjs'
import { createVault, topicSlug } from './vault.mjs'

export function createProjectKnowledge({ store, core, board, settings, onError = console.error, onChange = () => {} }) {
  const vault = createVault(settings)
  const fresh = createFreshResume({ store, core, board, vault })
  const distilling = new Map()
  let reconcilePending = false, reconciliation
  let stopped = false

  function projectFor(task) { return task.project_id && store.vaultProject(task.project_id) }

  async function distill(task, input = {}, failed) {
    const project = projectFor(task)
    const retry = failed && store.distillForRun(failed.id)
    if (failed && !retry) throw new HttpError(409, 'This distillation has already been superseded')
    const source = retry ? store.getRun(retry.source_run) : task.line_id && store.getRunByLineId(task.line_id)
    if (!project || !source || !['done', 'archived'].includes(task.status)) throw new HttpError(409, 'Accept a project task before distilling it')
    const topic = topicSlug(input.topic ?? 'general')
    store.reserveDistill(source.id, topic)
    const record = store.getDistill(source.id)
    if (record.run_id && !retry) return { run: store.getRun(record.run_id), duplicate: true }
    if (distilling.has(source.id)) return distilling.get(source.id)
    const launch = async () => {
      const index = await core.request('lines.index', { id: source.line_id })
      const result = await board.createLine(task, {
        role: 'distill', externalId: 'bridge:distill:' + source.id + (failed ? ':retry:' + failed.id : ''),
        options: { useWorktree: true, nodeId: failed?.node_id, agent: failed?.agent, model: failed?.model },
        prompt: ['Summarize the accepted work for the project knowledge base in a few factual Markdown sentences. Return only the summary.',
          'Topic: ' + record.topic, 'Task: ' + task.title, index.content].join('\n\n'),
      })
      store.linkDistill(source.id, result.run.id)
      return result
    }
    const promise = launch().finally(() => distilling.delete(source.id))
    distilling.set(source.id, promise)
    return promise
  }

  async function applyDistill(record) {
    const source = store.getRun(record.source_run)
    const task = store.getTask(source.task_id)
    if (!record.run_id) { await distill(task, { topic: record.topic }); return }
    const run = store.getRun(record.run_id)
    if (run.status !== 'completed') return
    const messages = await core.request('conversations.messages', { id: run.line_id })
    const summary = messages.findLast(message => message.role === 'assistant' && message.complete && message.text?.trim())?.text
    if (!summary) throw new Error('Distillation produced no final answer')
    const project = projectFor(task)
    if (project) {
      const current = store.getTask(task.id)
      await vault.distill(project, current, run.id, record.topic, summary)
      if (store.getTask(task.id).status === 'archived') await vault.archive(project, task.id)
    }
    store.finishDistill(record.source_run)
    onChange()
  }

  async function eachRecord(records, apply) {
    for (const record of records) {
      if (stopped) return
      try { await apply(record) } catch (error) { onError(error) }
    }
  }

  async function reconcileOnce() {
    await eachRecord(store.pendingAcceptances(), async acceptance => {
      const run = store.getRun(acceptance.source_run)
      const task = store.getTask(run.task_id)
      const project = projectFor(task)
      if (project) {
        const index = await core.request('lines.index', { id: run.line_id })
        await vault.accept(project, store.getTask(task.id), run, index)
      }
      store.finishAcceptance(run.id)
    })
    await eachRecord(store.pendingDecisions(), async decision => {
      const task = store.getTask(decision.task_id)
      const project = projectFor(task)
      if (project) await vault.decision(project, task, decision.event_id, decision.content)
      store.finishDecision(decision.event_id)
    })
    await eachRecord(store.pendingFresh(), async transition => {
      const source = store.getRun(transition.from_run)
      if (!transition.to_run) {
        // A restart can fall between the durable Line creation and recording its link.
        const task = store.getTask(source.task_id)
        const result = await board.createLine(task, { role: 'implement', externalId: 'bridge:fresh:' + source.id,
          prompt: transition.prompt, upstreamReferences: JSON.parse(transition.upstream_json),
          resumeWorkspace: { lineId: source.line_id, path: source.workspace_path } })
        store.linkFresh(source.id, result.run.id)
      } else {
        const next = store.getRun(transition.to_run)
        if (next.status === 'completed') {
          store.measureFresh(transition, JSON.parse(next.usage_json ?? 'null')?.contextUsedTokens)
          onChange()
        }
      }
    })
    await eachRecord(store.pendingDistill(), applyDistill)
    await eachRecord(store.pendingArchives(), archived)
  }

  function reconcile() {
    if (stopped) return reconciliation
    reconcilePending = true
    reconciliation ??= (async () => {
      while (reconcilePending && !stopped) {
        reconcilePending = false
        await reconcileOnce()
      }
    })().catch(onError).finally(() => { reconciliation = undefined })
    return reconciliation
  }

  async function accepted(task) {
    if (!task.line_id) return
    const run = store.getRunByLineId(task.line_id)
    if (run) store.judgeRun(run.id, 'accepted')
    const project = projectFor(task)
    if (project && run) {
      store.reserveAcceptance(run.id)
      if (project.auto_distill) store.reserveDistill(run.id, 'general')
      void reconcile()
    }
  }

  async function archived(task) {
    const project = projectFor(task)
    if (project) {
      await vault.archive(project, task.id)
      store.finishArchive(task.id)
    }
  }

  function answered(event, input) {
    if (event.kind !== 'needs_question' || input.decision === 'deny' || !event.task_id) return
    const task = store.getTask(event.task_id)
    if (!projectFor(task)) return
    const questions = JSON.parse(event.payload_json).request?.questions ?? []
    const lines = Object.entries(input.answers ?? {}).map(([id, answers]) => {
      const question = questions.find(question => question.id === id)
      return '- ' + (question?.question ?? id) + ' — ' + answers.join(', ')
    })
    if (!lines.length && input.message) lines.push('- ' + input.message)
    if (lines.length) {
      store.recordDecision(event.id, task.id, lines.join('\n'))
      void reconcile()
    }
  }

  async function route({ path, method, body, query, memoryToken }) {
    if (path === '/api/fresh-resume/settings') {
      if (method === 'GET') return { settings: store.getFreshSettings() }
      if (method === 'PATCH') return { settings: store.saveFreshSettings(await body()) }
    }
    if (path === '/api/stats' && method === 'GET') {
      return query?.get('cached') === '1' ? { groups: runStats(store.statsRuns()) } : refreshedStats(store, core)
    }
    const rating = /^\/api\/runs\/([\w-]+)\/rating$/.exec(path)
    if (rating && method === 'PUT') {
      if (!store.getRun(rating[1])) throw new HttpError(404, 'Run not found')
      store.rateRun(rating[1], (await body())?.rating)
      return { run: store.getRun(rating[1]) }
    }
    const docs = /^\/api\/projects\/([\w-]+)\/vault(\/memory)?$/.exec(path)
    if (docs) {
      let project = store.vaultProject(docs[1])
      if (!project) throw new HttpError(404, 'Project not found')
      if (method === 'PUT' && docs[2]) {
        const input = await body()
        return { file: await vault.memory(project, input, memoryToken ?? input?.editToken) }
      }
      if (docs[2]) throw new HttpError(405, 'Unsupported Vault operation')
      if (method === 'PATCH') {
        const input = await body()
        if (!isObject(input) || Object.keys(input).some(key => !['vaultDir', 'autoDistill'].includes(key)) ||
            (input.autoDistill !== undefined && typeof input.autoDistill !== 'boolean')) throw new HttpError(400, 'Invalid Vault settings')
        const dir = Object.hasOwn(input, 'vaultDir') ? input.vaultDir : project.vault_dir
        const proposed = { ...project, vault_dir: dir }
        await vault.ready(proposed)
        store.setVaultProject(project.id, dir, input.autoDistill ?? project.auto_distill)
        project = store.getProject(project.id)
      }
      if (method === 'GET' || method === 'PATCH') return vault.snapshot(project)
    }
    const context = /^\/api\/tasks\/([\w-]+)\/context$/.exec(path)
    if (context && method === 'GET') {
      const task = store.getTask(context[1])
      if (!task) throw new HttpError(404, 'Task not found')
      if (!task.line_id) return { usage: null }
      const snapshot = await core.request('lines.index', { id: task.line_id })
      return { usage: snapshot.usage ?? null }
    }
    const taskRoute = /^\/api\/tasks\/([\w-]+)\/(fresh-resume|distill)$/.exec(path)
    if (taskRoute && method === 'POST') {
      const task = store.getTask(taskRoute[1])
      if (!task) throw new HttpError(404, 'Task not found')
      const input = await body()
      if (!isObject(input)) throw new HttpError(400, 'Expected an object')
      return taskRoute[2] === 'distill' ? distill(task, input) : fresh.open(task, 'manual', input.note)
    }
    throw new HttpError(404, 'Not found')
  }

  return { route, reconcile, accepted, archived, answered, fresh,
    retryDistill(task, failed) { return distill(task, {}, failed) },
    async close() { stopped = true; await Promise.allSettled([reconciliation, ...distilling.values()]) },
    reference: async task => { const project = projectFor(task); return project ? await vault.ready(project) : null },
    changes(task) { const run = task.line_id && store.getRunByLineId(task.line_id); if (run) store.judgeRun(run.id, 'changes') },
  }
}
