import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { parseCron } from './autopilot.mjs'
import { DEFAULT_CONCLAVE_URL } from './entry.mjs'
import { httpUrl, isObject, MAX_JSON_BYTES } from './http.mjs'
import { workspaceDirectory } from './paths.mjs'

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

function configText(value, label, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit ||
      value.includes('\0') || !value.isWellFormed()) throw new Error(`Invalid ${label}`)
  return value
}

function prepareAutopilots(jobs, workspaceRoots) {
  if (!Array.isArray(jobs)) throw new Error('autopilots must be an array')
  const ids = new Set()
  return jobs.map((job) => {
    if (!isObject(job) || typeof job.id !== 'string' || !namePattern.test(job.id) || ids.has(job.id)) {
      throw new Error('Autopilots need unique IDs made of letters, numbers, dots, underscores or dashes')
    }
    const { id, cron, agent, permissionMode, enabled = true, nodeId = 'local' } = job
    ids.add(id)
    try {
      parseCron(cron)
    } catch (error) {
      throw new Error(`Autopilot ${id}: ${error.message}`, { cause: error })
    }
    if (typeof enabled !== 'boolean') throw new Error(`Invalid enabled for Autopilot ${id}`)
    const title = configText(job.title, `title for Autopilot ${id}`, 500)
    const prompt = configText(job.prompt, `prompt for Autopilot ${id}`, MAX_JSON_BYTES)
    for (const [field, value] of Object.entries({ nodeId, agent, permissionMode })) {
      if (value !== undefined) configText(value, `${field} for Autopilot ${id}`, 200)
    }
    const projectDir = directory(job.projectDir, `${id}.projectDir`)
    try {
      workspaceDirectory(projectDir, workspaceRoots)
    } catch (error) {
      throw new Error(`Autopilot ${id}: ${error.message}`, { cause: error })
    }
    return { id, cron, title, prompt, projectDir, nodeId, agent, permissionMode, enabled }
  })
}

export function prepareConfig(config) {
  if (!isObject(config)) throw new Error('Bridge config must be an object')
  const token = bearer(config.token, config.tokenEnv, 'Bridge') ?? bearer(process.env.CONCLAVE_BRIDGE_TOKEN, undefined, 'Bridge')
  const conclaveToken = bearer(config.conclaveToken, config.conclaveTokenEnv, 'Conclave') ??
    bearer(process.env.CONCLAVE_TOKEN, undefined, 'Conclave')
  const conclaveUrl = httpUrl(config.conclaveUrl ?? process.env.CONCLAVE_URL ?? DEFAULT_CONCLAVE_URL, 'conclaveUrl').href
  const { conclaveHome: configuredHome = process.env.CONCLAVE_HOME ?? join(homedir(), '.conclave'), autopilots: jobs = [] } = config
  const conclaveHome = directory(configuredHome, 'conclaveHome')
  const connectors = new Map()
  const sources = config.connectors ?? {}
  if (!isObject(sources)) throw new Error('connectors must be an object')
  for (const [source, connector] of Object.entries(sources)) {
    if (!namePattern.test(source) || !isObject(connector)) throw new Error(`Invalid intake connector: ${source}`)
    const kind = connector.kind ?? (source === 'github' ? 'github' : 'webhook')
    if (!['github', 'webhook', 'rss'].includes(kind)) throw new Error(`Invalid intake kind for ${source}`)
    const { autoStart = false, nodeId = 'local', agent, taskStatus = kind === 'rss' ? 'backlog' : undefined } = connector
    if (typeof autoStart !== 'boolean') throw new Error(`autoStart must be a boolean for ${source}`)
    if (taskStatus !== undefined && !['backlog', 'todo'].includes(taskStatus)) {
      throw new Error(`taskStatus must be backlog or todo for ${source}`)
    }
    for (const [field, value] of Object.entries({ nodeId, agent })) {
      if (value !== undefined) configText(value, `${field} for ${source}`, 200)
    }
    connectors.set(source, {
      kind,
      taskStatus,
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
  const vaultDir = directory(config.vaultDir ?? join(homedir(), '.conclave-bridge', 'vaults'), 'vaultDir')
  if (config.vaultRoots !== undefined && !Array.isArray(config.vaultRoots)) throw new Error('vaultRoots must be an array')
  const vaultRoots = (config.vaultRoots ?? []).map(dir => directory(dir, 'Vault root'))
  const memoryToken = bearer(config.vaultMemoryToken, config.vaultMemoryTokenEnv, 'Vault memory')
  const autopilots = prepareAutopilots(jobs, workspaceRoots)
  return { token, vaultDir, vaultRoots, memoryToken, conclaveToken, conclaveUrl, explicitConclaveUrl: Boolean(config.conclaveUrl ?? process.env.CONCLAVE_URL), conclaveHome, connectors, exitTargets, workspaceRoots, autopilots }
}
