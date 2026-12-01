import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { Node } from '@conclave/protocol'
import { MeshWorker, createMeshWorkerServer } from './mesh-worker'
import { openSharedDatabase } from './sqlite-transaction'

const { values } = parseArgs({
  options: {
    node: { type: 'string' },
    directory: { type: 'string' },
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '4780' }
  }
})
if (!values.node || !values.directory)
  throw new Error('Pass --node <node.json> and --directory <worker state directory>')
const node = Node.parse(JSON.parse(await readFile(values.node, 'utf8')))
if (node.transport.kind !== 'local') throw new Error('The worker configuration must name local capabilities')
const directory = path.resolve(values.directory)
await mkdir(directory, { recursive: true, mode: 0o700 })
const db = openSharedDatabase(path.join(directory, 'worker.sqlite'))
const server = createMeshWorkerServer(new MeshWorker(db, directory, node), process.env.CONCLAVE_NODE_TOKEN ?? '')
server.listen(Number(values.port), values.host)
const stop = () => server.close()
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
