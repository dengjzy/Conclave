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
