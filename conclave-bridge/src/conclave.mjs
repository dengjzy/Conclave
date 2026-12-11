import { readFile } from 'node:fs/promises'
import { absoluteDirectory, localArtifact } from './paths.mjs'
import { httpUrl } from './http.mjs'

async function readHomeJson(home, name) {
  const root = await absoluteDirectory(home, 'Conclave home')
  return JSON.parse(await readFile(await localArtifact(root, name), 'utf8'))
}

export async function readConclaveUiUrl({ conclaveHome, conclaveUrl }) {
  const home = await readHomeJson(conclaveHome, 'conclave.json').catch(() => null)
  for (const address of [home?.uiUrl, home?.webUrl, home?.url, conclaveUrl]) {
    try {
      const url = httpUrl(address, 'Conclave UI address')
      url.search = url.hash = ''
      if (url.pathname === '/') url.pathname = '/conclave'
      return url.href
    } catch {}
  }
  return null
}

export async function resolveCoreConnection({ conclaveHome, conclaveUrl, conclaveToken, explicitConclaveUrl }) {
  const url = httpUrl(conclaveUrl, 'conclaveUrl')
  if (conclaveToken) return { url, token: conclaveToken }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (!local) return { url, token: undefined }
  const descriptor = await readHomeJson(conclaveHome, 'core.json').catch(() => null)
  const port = descriptor?.port
  if (Number.isInteger(port) && port > 0 && port <= 65535 && typeof descriptor.token === 'string') {
    if (!explicitConclaveUrl) return { url: new URL(`http://127.0.0.1:${port}`), token: descriptor.token }
    if (url.protocol === 'http:' && Number(url.port || 80) === port) return { url, token: descriptor.token }
  }
  return { url, token: undefined }
}

async function discoveryEndpoint(config) {
  const { url, token } = await resolveCoreConnection(config)
  if (!token) throw new Error('Local Conclave endpoint is unavailable')
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.search = url.hash = ''
  url.searchParams.set('token', token)
  return url
}

function readCatalog(endpoint, discover) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint)
    const pending = new Map()
    let nextId = 0
    let finished = false
    const timer = setTimeout(() => finish(new Error('Local Conclave discovery timed out')), 8000)
    timer.unref()

    function finish(error, catalog) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(catalog)
      for (const request of pending.values()) request.reject(error)
      pending.clear()
      socket.close()
    }

    function request(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++nextId
        pending.set(id, { resolve, reject })
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      })
    }

    socket.addEventListener('message', ({ data }) => {
      try {
        const frame = JSON.parse(data)
        const request = pending.get(frame?.id)
        if (!request) return
        pending.delete(frame.id)
        if (frame.error) request.reject(new Error('Conclave discovery request failed'))
        else request.resolve(frame.result)
      } catch {}
    })
    socket.addEventListener('open', () => {
      discover(request).then((result) => finish(null, result), (error) => finish(error))
    }, { once: true })
    socket.addEventListener('error', () => finish(new Error('Unable to connect to local Conclave')), { once: true })
    socket.addEventListener('close', () => finish(new Error('Local Conclave disconnected')), { once: true })
  })
}

function availableAgents(environment, nodeId) {
  if (!Array.isArray(environment?.checks)) throw new Error('Conclave did not return an agent environment')
  return environment.checks.filter((check) => typeof check?.tool === 'string' && check.tool !== 'git' &&
    (check.status === 'ok' || check.status === 'unknown' && check.path)).map((check) => {
    const detected = Array.isArray(environment.detectedAgents) &&
      environment.detectedAgents.find((agent) => agent?.id === check.tool)
    return {
      id: check.tool,
      label: typeof detected?.name === 'string' ? detected.name : check.tool,
      nodeId,
      status: check.status,
      signedIn: typeof check.signedIn === 'boolean' ? check.signedIn : null,
    }
  })
}

export async function discoverConclaveAgents(config) {
  try {
    const endpoint = await discoveryEndpoint(config)
    return await readCatalog(endpoint, async (request) => {
      const localEnvironment = request('system.environment').then((environment) => availableAgents(environment, 'local'))
      const nodeList = request('nodes.list').catch(() => [])
      const [rawNodes, localAgents] = await Promise.all([nodeList, localEnvironment])
      const nodes = [{ id: 'local', label: 'Local' }]
      if (Array.isArray(rawNodes)) {
        for (const node of rawNodes) {
          if (node?.id === 'local' && typeof node.label === 'string') nodes[0].label = node.label
          if (typeof node?.id === 'string' && node.status === 'online' && node.transport?.kind === 'core') {
            nodes.push({ id: node.id, label: typeof node.label === 'string' ? node.label : node.id })
          }
        }
      }
      const remoteAgents = await Promise.all(nodes.slice(1).map(({ id }) => request('system.environment', { nodeId: id })
        .then((environment) => availableAgents(environment, id)).catch(() => [])))
      return { agents: localAgents.concat(...remoteAgents), nodes }
    })
  } catch (error) {
    return { agents: [], nodes: [], reason: error.message === 'Local Conclave endpoint is unavailable'
      ? error.message : 'Local Conclave agent discovery is unavailable' }
  }
}
