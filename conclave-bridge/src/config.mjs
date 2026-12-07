import { isAbsolute } from 'node:path'
import { DEFAULT_CONCLAVE_URL } from './entry.mjs'
import { httpUrl, isObject } from './http.mjs'

const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/

function bearer(value, variable, label) {
  if (variable !== undefined) {
    if (value !== undefined || typeof variable !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable)) {
      throw new Error(`Set either a token or a valid tokenEnv for ${label}`)
    }
    value = process.env[variable]
    if (!value) throw new Error(`Missing environment variable ${variable} for ${label}`)
  }
  if (value !== undefined && (typeof value !== 'string' || !/^[\x21-\x7e]+$/.test(value))) {
    throw new Error(`Invalid bearer token for ${label}`)
  }
  return value
}

function directory(path, label) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) {
    throw new Error(`${label} must be an absolute path`)
  }
  return path
}

export function prepareConfig(config) {
  if (!isObject(config)) throw new Error('Bridge config must be an object')
  const token = bearer(config.token, config.tokenEnv, 'Bridge') ?? bearer(process.env.CONCLAVE_BRIDGE_TOKEN, undefined, 'Bridge')
  const conclaveToken = bearer(config.conclaveToken, config.conclaveTokenEnv, 'Conclave') ??
    bearer(process.env.CONCLAVE_TOKEN, undefined, 'Conclave')
  const conclaveUrl = httpUrl(config.conclaveUrl ?? process.env.CONCLAVE_URL ?? DEFAULT_CONCLAVE_URL, 'conclaveUrl').href
  const connectors = new Map()
  const sources = config.connectors ?? {}
  if (!isObject(sources)) throw new Error('connectors must be an object')
  for (const [source, connector] of Object.entries(sources)) {
    if (!namePattern.test(source) || !isObject(connector)) throw new Error(`Invalid intake connector: ${source}`)
    const kind = connector.kind ?? (source === 'github' ? 'github' : 'webhook')
    if (!['github', 'webhook'].includes(kind)) throw new Error(`Invalid intake kind for ${source}`)
    const { autoStart = false, nodeId = 'local', agent } = connector
    if (typeof autoStart !== 'boolean') throw new Error(`autoStart must be a boolean for ${source}`)
    for (const [field, value] of Object.entries({ nodeId, agent })) {
      if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 200 ||
          value.includes('\0') || !value.isWellFormed())) throw new Error(`Invalid ${field} for ${source}`)
    }
    connectors.set(source, {
      kind,
      token: bearer(connector.token, connector.tokenEnv, source) ?? token,
      routing: { source, dir: directory(connector.dir, `${source}.dir`), nodeId, agent, autoStart },
    })
  }
  const roots = config.workspaceRoots ?? []
  if (!Array.isArray(roots)) throw new Error('workspaceRoots must be an array')
  const workspaceRoots = roots.map((root) => directory(root, 'Workspace root'))
  const targets = config.exitTargets ?? []
  if (!Array.isArray(targets)) throw new Error('exitTargets must be an array')
  const ids = new Set()
  const exitTargets = targets.map((target) => {
    if (!isObject(target) || typeof target.id !== 'string' || !namePattern.test(target.id) || ids.has(target.id)) {
      throw new Error('Exit targets need unique IDs made of letters, numbers, dots, underscores or dashes')
    }
    const { id, kind } = target
    ids.add(id)
    if (kind === 'webhook') {
      return { id, kind, url: httpUrl(target.url, `${id}.url`).href, token: bearer(target.token, target.tokenEnv, id) }
    }
    if (kind === 'command') {
      const argv = target.argv ?? target.command
      if (!Array.isArray(argv) || !argv[0] || argv.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) {
        throw new Error(`${id}.argv must be a non-empty array of command arguments`)
      }
      return { id, kind, argv: [...argv] }
    }
    if (kind === 'archive') {
      if (workspaceRoots.length === 0) throw new Error(`${id} requires at least one allowed workspace root`)
      return { id, kind, root: directory(target.root, `${id}.root`) }
    }
    throw new Error(`Invalid exit kind for ${id}`)
  })
  return { token, conclaveToken, conclaveUrl, connectors, exitTargets, workspaceRoots }
}
