import { HttpError, isObject } from '../http.mjs'
import { workspaceDirectory } from '../paths.mjs'
import { telegramChannel } from './telegram.mjs'
import { feishuChannel } from './feishu.mjs'

export function credential(config, field) {
  const name = config[`${field}Env`]
  if (name === undefined) {
    const direct = config[field]
    if (direct !== undefined && (typeof direct !== 'string' || !direct.length)) throw new Error(`Invalid ${field}`)
    return direct
  }
  if (config[field] || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !process.env[name])
    throw new Error(`Invalid ${field}Env`)
  return process.env[name]
}

export function channelRegistry(config = {}, workspaceRoots, transport) {
  if (!isObject(config)) throw new Error('channels must be an object')
  const routes = new Map()
  for (const [id, channel] of Object.entries(config)) {
    if (!/^[\w.-]{1,80}$/.test(id) || !isObject(channel)) throw new Error('Invalid channel')
    const adapters = { feishu: feishuChannel, telegram: telegramChannel }
    if (!Object.hasOwn(adapters, channel.kind)) throw new Error('Unknown channel kind')
    const options = { ...channel, chatId: channel.chatId == null ? '' : String(channel.chatId) }
    for (const field of ['secret', 'botToken', 'appSecret', 'encryptKey']) options[field] = credential(channel, field)
    const projectDir = workspaceDirectory(channel.projectDir, workspaceRoots)
    routes.set(id, {
      adapter: adapters[channel.kind](options, transport),
      projectDir,
      nodeId: channel.nodeId ?? 'local',
    })
  }

  function get(id) {
    const route = routes.get(id)
    if (!route) throw new HttpError(404, 'Channel not found')
    return route
  }
  return {
    async receive(id, headers, raw, board) {
      const { adapter, projectDir, nodeId } = get(id)
      const message = adapter.receive(headers, raw)
      if (Object.hasOwn(message, 'challenge')) return { challenge: message.challenge }
      if (!message.id) return { ok: true }
      const task = await board.createTask({
        title: message.text.slice(0, 500),
        description: message.text,
        projectDir,
        nodeId,
        source: `channel:${id}`,
        externalId: `channel:${id}:${message.id}`,
      })
      return { ok: true, taskId: task.id }
    },
    send(id, text) {
      if (typeof text !== 'string' || !text.trim() || text.length > 4096)
        throw new HttpError(400, 'Channel text must be 1–4096 characters')
      return get(id).adapter.send(text)
    },
  }
}
