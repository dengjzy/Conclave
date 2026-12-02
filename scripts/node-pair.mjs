import { readFileSync } from 'node:fs'
import { connectLocalCore, readLocalCore } from './local-core-rpc.mjs'

function readSecret() {
  if (process.stdin.isTTY) throw new Error('Pipe the credential to stdin.')
  const secret = readFileSync(0, 'utf8').trim()
  if (!secret || secret.length > 4096) throw new Error('Invalid credential length.')
  return secret
}

export async function pairNode(home, args) {
  const [id, label, address] = args
  if (args.length !== 3 || !id || !label || !address) throw new Error('Usage: conclave node-pair ID LABEL URL < TOKEN_FILE')
  const url = new URL(address)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Use a Core HTTP(S) URL without credentials, a query or a fragment.')
  }

  const token = readSecret()
  const rpc = await connectLocalCore(await readLocalCore(home))
  try {
    const nodes = await rpc.request('nodes.list')
    const stored = nodes.find((node) => node.id === id)
    if (stored && stored.transport.kind !== 'core') throw new Error(`Node ${id} already uses a different transport.`)
    const node = await rpc.request('nodes.save', {
      ...stored, id, label, transport: { ...stored?.transport, kind: 'core', url: url.href }, token, supportsAgentHost: true
    })
    if (!node.hasCredential) throw new Error(`Node ${id} has no saved credential.`)
    const report = await rpc.request('nodes.inspect', { id }, 60_000)
    console.log(`[node-pair] ${node.id} ${report.status}, credential configured, Core ${report.core?.serverVersion ?? 'unavailable'}`)
    if (report.status !== 'online') throw new Error('Node saved. Check the SSH tunnel, the token and the remote Core version.')
  } finally {
    rpc.close()
  }
}

export async function pairPiProvider(home, args) {
  const [nodeId, name, chatUrl, model, option, spaceId] = args
  if (!(args.length === 4 || (args.length === 6 && option === '--space' && spaceId)) || !nodeId || !name || !chatUrl || !model) {
    throw new Error('Usage: conclave node-pi-provider NODE_ID NAME CHAT_BASE_URL MODEL [--space SPACE_ID] < API_KEY_FILE')
  }

  const apiKey = readSecret()
  const scope = { nodeId, spaceId }
  const rpc = await connectLocalCore(await readLocalCore(home))
  try {
    const providers = await rpc.request('modelProviders.list', scope)
    const matching = providers.filter((item) => item.name === name)
    if (matching.length > 1) throw new Error('Multiple providers use this name. Edit the intended provider in the node view.')
    const previous = matching[0]
    if (previous && (previous.preset !== 'custom' || previous.agents.length !== 1 || previous.agents[0] !== 'pi')) {
      throw new Error('This name is used by another provider. Choose a distinct name for the Pi route.')
    }
    const provider = await rpc.request('modelProviders.save', {
      ...scope, id: previous?.id ?? null, name, preset: 'custom', anthropic: null,
      openai: { chatUrl, responsesUrl: null },
      models: [{ id: model, label: null, contextWindow: null, maxOutput: null, efforts: [] }],
      defaultModel: model, smallModel: model, agents: ['pi'], apiKey
    })
    if (!provider.hasKey) throw new Error('The paired node did not save a provider key.')
    const probe = await rpc.request('modelProviders.probe', { ...scope, id: provider.id }, 60_000)
    console.log(`[node-pi-provider] ${name} on ${nodeId}, model ${model}, probe ${probe.ok ? 'passed' : 'failed'}`)
    if (!probe.ok) throw new Error('Provider saved. Open the node view for the probe result.')
  } finally {
    rpc.close()
  }
}
