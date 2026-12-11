import { resolveCoreConnection } from './conclave.mjs'

function rpcError(code, message) {
  return Object.assign(new Error(message), { code })
}

export async function latestChatItem(request, id, predicate, observe) {
  try {
    let page = await request('conversations.watchChat', { id })
    while (page) {
      observe?.(page.items)
      const found = page.items.findLast(predicate)
      if (found || !page.before) return found
      page = await request('conversations.chatItems', { id, before: page.before })
    }
  } finally {
    await request('conversations.unwatchChat', { id }).catch(() => {})
  }
}

export async function syncConversation(conversation, store, request) {
  if (!conversation?.id || conversation.nodeOffline) return false
  const id = conversation.id
  const run = store.getRunByLineId(id)
  if (!run) return false
  if (conversation.providerSessionId) store.setSession?.(run.id, conversation.providerSessionId)
  const { chat, initialMessage, lastExit } = conversation
  const phase = initialMessage?.phase
  const exitFailure = !conversation.sessionId && lastExit?.code != null && lastExit.code !== 0
  if (phase === 'failed' || phase === 'uncertain' || exitFailure) {
    return store.settleRun(run.id, {
      turnKey: exitFailure ? `exit:${lastExit.at}` : `initial:${initialMessage.ref}`,
      error: exitFailure ? `Agent exited with code ${lastExit.code}` : initialMessage.error || `Initial message ${phase}`,
    })
  }
  if (chat?.turn === 'running' || chat?.turn === 'awaiting') {
    const changed = store.setRunActivity(run.id, chat.turn, chat.doing, conversation.workspacePath, conversation.chatOptions?.model)
    if (chat.turn === 'awaiting' && chat.request?.requestId) {
      const pending = chat.request
      const key = `${run.id}:request:${pending.requestId}`
      if (store.getInboxByKey(key)) return changed
      const item = await latestChatItem(request, id, (i) => i.kind === pending.kind && i.requestId === pending.requestId)
      store.addInbox({
        key, kind: pending.kind === 'approval' ? 'needs_approval' : 'needs_question',
        taskId: run.task_id, runId: run.id, title: pending.title,
        payload: { lineId: id, request: { ...pending, ...item } },
      })
      return true
    }
    return changed
  }
  // An imported CLI conversation has transcript turns but no live chat or process exit.
  const historical = !chat && !conversation.sessionId && (lastExit || conversation.providerSessionId)
  if ((chat?.turn !== 'idle' && !historical) ||
      conversation.starting || (phase && phase !== 'sent') || ['completed', 'failed'].includes(run.status)) return false

  // Opening a stage reports idle before its first message. Only terminal chat items prove a turn finished.
  let latestState
  const turn = await latestChatItem(request, id, (item) => item.kind === 'turn', items => {
    latestState ??= items.findLast(item => item.kind === 'state')
  })
  if (!turn || !['completed', 'failed', 'interrupted'].includes(turn.state)) return false
  const turnKey = `${turn.stageId}:${turn.id}`
  if (run.turn_key === turnKey) return false
  store.reportUsage?.(run.id, turn.usage != null)
  if (turn.state !== 'completed') return store.settleRun(run.id, { turnKey, error: turn.error || `Turn ${turn.state}` })

  const [index, branches] = await Promise.all([
    request('lines.index', { id }), request('conversations.branches', { id, includeRepository: true }),
  ])
  const head = branches.find((branch) => branch.path === conversation.workspacePath) ?? branches[0]
  return store.settleRun(run.id, {
    turnKey, workspacePath: conversation.workspacePath, model: conversation.chatOptions?.model ?? latestState?.billingModel ?? latestState?.model,
    summaryPath: `.conclave/lines/${index.slug}.md`, outputsDir: index.outputsDir, usage: index.usage,
    commitFrom: head?.startCommit, commitTo: head?.resolvedCommit ?? head?.headCommit,
  })
}

export function createCoreSync({ store, onChange = () => {}, connect = (url) => new WebSocket(url),
  resolveConnection = resolveCoreConnection, retryMs = 250, ...settings }) {
  let socket, reconnect, handshake, stopped = true, nextId = 0, backoff = retryMs
  const pending = new Map()
  const active = new Map()
  const retries = new Map()

  function request(method, params = {}) {
    if (!socket || socket.readyState !== 1) return Promise.reject(rpcError('CORE_OFFLINE', 'Core is offline'))
    const id = ++nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(rpcError('CORE_TIMEOUT', `Core request timed out: ${method}`))
      }, 15000).unref()
      pending.set(id, { resolve, reject, timer })
      try {
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      } catch {
        clearTimeout(timer)
        pending.delete(id)
        reject(rpcError('CORE_DISCONNECTED', 'Core disconnected during request'))
      }
    })
  }

  function enqueue(conversation) {
    const id = conversation?.id
    if (!id || stopped || !store.getRunByLineId(id)) return Promise.resolve()
    const previous = active.get(id) ?? Promise.resolve()
    const work = previous.catch(() => {}).then(async () => {
      if (stopped) return
      if (await syncConversation(conversation, store, request) && !stopped) onChange()
    })
    active.set(id, work)
    const release = () => { if (active.get(id) === work) active.delete(id) }
    work.then(release, release)
    return work
  }

  async function refresh(lineId) {
    const conversation = await request('conversations.get', { id: lineId })
    await enqueue(conversation)
  }

  function retry(lineId, delay = retryMs) {
    if (stopped || !socket || retries.has(lineId)) return
    retries.set(lineId, setTimeout(() => {
      retries.delete(lineId)
      refresh(lineId).catch(() => retry(lineId, Math.min(30000, delay * 2)))
    }, delay).unref())
  }

  async function reconcile() {
    const list = await request('conversations.list')
    if (stopped) return
    for (const row of list) enqueue(row).catch(() => retry(row.id))
  }

  function schedule() {
    if (stopped || reconnect) return
    reconnect = setTimeout(() => { reconnect = null; void open() }, backoff).unref()
    backoff = Math.min(30000, backoff * 2)
  }

  function disconnected() {
    clearTimeout(handshake)
    socket = undefined
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(rpcError('CORE_DISCONNECTED', 'Core disconnected during request'))
    }
    pending.clear()
    for (const timer of retries.values()) clearTimeout(timer)
    retries.clear()
    schedule()
  }

  async function open() {
    try {
      const connection = await resolveConnection(settings)
      if (stopped) return
      if (!connection.token) throw new Error('Core token unavailable')
      const endpoint = new URL(connection.url)
      endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
      endpoint.hash = endpoint.search = ''
      endpoint.searchParams.set('token', connection.token)
      const ws = connect(endpoint)
      socket = ws
      handshake = setTimeout(() => ws.close(), 8000).unref()
      ws.addEventListener('open', () => {
        if (socket !== ws || stopped) return
        clearTimeout(handshake)
        reconcile().then(() => { backoff = retryMs }, () => ws.close())
      })
      ws.addEventListener('message', ({ data }) => {
        if (socket !== ws || stopped) return
        let frame
        try { frame = JSON.parse(data) } catch { return }
        if (frame?.method === 'conversations.changed') {
          const conversation = frame.params?.conversation
          enqueue(conversation).catch(() => retry(conversation.id))
          return
        }
        const call = pending.get(frame?.id)
        if (!call) return
        pending.delete(frame.id)
        clearTimeout(call.timer)
        if (frame.error) call.reject(rpcError(frame.error.code, frame.error.message || 'Core rejected the request'))
        else call.resolve(frame.result)
      })
      const reset = () => { if (ws === socket) disconnected() }
      ws.addEventListener('error', reset, { once: true })
      ws.addEventListener('close', reset)
    } catch { schedule() }
  }

  return {
    request, refresh,
    start() { if (stopped) { stopped = false; void open() } },
    async close() {
      stopped = true
      clearTimeout(reconnect)
      reconnect = null
      const ws = socket
      disconnected()
      ws?.close()
      await Promise.allSettled(active.values())
    },
  }
}
