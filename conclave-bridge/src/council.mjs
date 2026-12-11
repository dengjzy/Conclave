import { HttpError, isObject } from './http.mjs'

export function councilConfig(input) {
  if (
    !isObject(input) ||
    !['debate', 'relay'].includes(input.mode) ||
    !Array.isArray(input.members) ||
    !input.members.length ||
    input.members.length > 16
  ) {
    throw new HttpError(400, 'Council requires a mode and 1–16 members')
  }
  const rounds = input.mode === 'relay' ? 1 : (input.rounds ?? 1)
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 3)
    throw new HttpError(400, 'Debates require 1–3 rounds')
  const members = input.members.map((entry) => {
    if (!isObject(entry)) throw new HttpError(400, 'Invalid Council member')
    const member = {}
    for (const key of ['agent', 'nodeId', 'model']) {
      const value = entry[key] ?? (key === 'nodeId' ? 'local' : undefined)
      if (key === 'model' && value == null) continue
      if (typeof value !== 'string' || !value.trim() || value.length > 200)
        throw new HttpError(400, `Invalid Council member ${key}`)
      member[key] = value.trim()
    }
    return member
  })
  return { mode: input.mode, rounds, members }
}

export function readCheckpoint(task) {
  return JSON.parse(task.checkpoint_json || '{"completed":[],"attempt":0,"pending":null}')
}

export async function advanceCouncil(task, { store, core, board, brief, references = [] }) {
  const config = councilConfig(JSON.parse(task.council_config_json))
  const checkpoint = readCheckpoint(task)
  if (checkpoint.finished) return false
  const save = (fields = {}) =>
    store.updateDagTask(task.id, { checkpoint_json: JSON.stringify(checkpoint), ...fields })
  const speakers = config.members.length

  if (checkpoint.pending) {
    const run = store.getRun(checkpoint.pending)
    if (run?.status === 'failed') throw new Error(run.error || 'Council member failed')
    if (run?.status !== 'completed') return false
    const messages = await core.request('conversations.messages', { id: run.line_id })
    const reply = messages.filter((message) => message.role === 'assistant' && message.complete).at(-1)
    if (!reply) throw new Error('Completed Council member has no recorded reply')
    const agreed = config.mode === 'debate' && reply.text.includes('[CONSENSUS]')
    checkpoint.completed.push({
      lineId: run.line_id,
      runId: run.id,
      member: run.agent,
      text: reply.text.slice(-8_000),
    })
    checkpoint.pending = null
    checkpoint.attempt = 0
    checkpoint.finished = agreed || checkpoint.completed.length >= config.rounds * speakers
    if (checkpoint.finished) {
      store.dagTransaction(() => {
        save({ status: 'in_review', summary_path: run.summary_path, line_id: run.line_id })
        store.addInbox({
          key: `council:${task.id}:${task.generation}:complete`,
          kind: 'in_review',
          taskId: task.id,
          runId: run.id,
          title: task.title,
          payload: { consensus: agreed, members: checkpoint.completed.length },
        })
      })
      return true
    }
    save()
  }

  const turn = checkpoint.completed.length
  const member = config.members[turn % speakers]
  const previous = checkpoint.completed
    .map((item, i) => `${i + 1}. ${item.member}\n${item.text}`)
    .join('\n\n')
  const directions =
    config.mode === 'debate'
      ? 'Examine earlier arguments. Mark a reached agreement with [CONSENSUS].'
      : 'Continue from the previous member’s work and hand your result to the next member.'
  const prompt = [
    brief,
    `Council ${config.mode}, round ${Math.floor(turn / speakers) + 1}, speaker ${(turn % speakers) + 1}/${speakers}.`,
    directions,
    previous.slice(-64_000),
  ]
    .filter(Boolean)
    .join('\n\n')
  const { run } = await board.createLine(task, {
    role: 'council',
    options: { ...member, useWorktree: true },
    prompt,
    upstreamReferences: member.nodeId === 'local' ? references : [],
    externalId: `bridge:council:${task.id}:${task.generation}:${turn}:${checkpoint.attempt}`,
  })
  checkpoint.pending = run.id
  save({ status: 'in_progress', error: null })
  return true
}
