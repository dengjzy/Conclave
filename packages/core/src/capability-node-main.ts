import { homedir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { CapabilityNode } from './capability-node'
import { createCapabilityNodeServer } from './capability-node-http'

const { values } = parseArgs({ options: {
  host: { type: 'string', default: '127.0.0.1' },
  port: { type: 'string', default: '4779' },
  directory: { type: 'string', default: path.join(homedir(), '.conclave-node') }
} })
const port = Number(values.port)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid node port')
const token = process.env.CONCLAVE_NODE_TOKEN
if (!token) throw new Error('Set CONCLAVE_NODE_TOKEN to a bearer secret')

const node = new CapabilityNode(values.directory)
const server = createCapabilityNodeServer(node, token)
server.listen(port, values.host, () => {
  const endpoint = server.address()
  if (endpoint && typeof endpoint !== 'string') console.log(`Capability node listening on ${endpoint.address}:${endpoint.port}`)
})
const stop = () => {
  node.close()
  server.close()
  server.closeAllConnections()
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
