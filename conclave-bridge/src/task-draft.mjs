import { setTimeout as delay } from 'node:timers/promises'
import { HttpError, isObject } from './http.mjs'
import { workspaceDirectory } from './paths.mjs'

export function parseTaskDraft(text) {
  const source = text
    ?.trim()
    .replace(/^\x60\x60\x60(?:json)?\s*/i, '')
    .replace(/\s*\x60\x60\x60$/, '')
  let draft
  try {
    draft = JSON.parse(source)
  } catch {}
  if (
    !isObject(draft) ||
    typeof draft.title !== 'string' ||
    !draft.title.trim() ||
    draft.title.length > 500 ||
    typeof draft.description !== 'string'
  ) {
    throw new HttpError(422, 'Agent 返回的任务格式无效，可切回手动编辑')
  }
  return { title: draft.title.trim(), description: draft.description }
}

export async function createWithAgent({ input, board, core, store, workspaceRoots }) {
  if (
    !isObject(input) ||
    typeof input.prompt !== 'string' ||
    !input.prompt.trim() ||
    input.prompt.length > 16000
  ) {
    throw new HttpError(400, '请提供任务要求（最多 16000 字符）')
  }
  const dir = workspaceDirectory(input.projectDir, workspaceRoots)
  const { conversation } = await core.request('lines.create', {
    dir,
    nodeId: input.nodeId,
    agent: input.agent,
    model: input.model,
    autoStart: true,
    permissionMode: 'plan',
    peerCliEnabled: false,
    title: '起草任务',
    prompt:
      'Draft a task card from the following request. Return only JSON with title and description strings in the same language. Do not make changes.\n\n' +
      input.prompt,
  })
  const id = conversation.id
  try {
    const deadline = Date.now() + 60000
    do {
      const { items } = await core.request('conversations.watchChat', { id })
      const turn = items.findLast((i) => i.kind === 'turn')
      if (turn?.state === 'failed' || turn?.state === 'interrupted')
        throw new HttpError(502, turn.error || '起草任务失败')
      const reply = items.findLast((i) => i.kind === 'assistant' && !i.streaming)
      if (turn?.state === 'completed' && reply) {
        const draft = parseTaskDraft(reply.text)
        const { nodeId, agent, model, effort, permissionMode, priority, branch, useWorktree, projectId } =
          input
        const task = await board.createTask({
          ...draft,
          nodeId,
          agent,
          model,
          effort,
          permissionMode,
          priority,
          branch,
          useWorktree,
          projectId,
          projectDir: dir,
        })
        store.createRun({
          taskId: task.id,
          lineId: id,
          role: 'draft',
          nodeId,
          agent: conversation.agent,
          model,
          workspacePath: dir,
        })
        store.addInbox({
          key: 'draft:' + id,
          kind: 'task_created',
          taskId: task.id,
          title: task.title,
          payload: { lineId: id },
        })
        await core.refresh(id)
        return { task }
      }
      await delay(250)
    } while (Date.now() < deadline)
    throw new HttpError(504, '起草任务超时，可切回手动编辑')
  } finally {
    await core.request('conversations.unwatchChat', { id }).catch(() => {})
  }
}
