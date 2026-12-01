import { connectRpc, coreUrl, type RpcConnection } from '@conclave/protocol'
import { readCoreEndpoint } from '@conclave/protocol/node'

export async function withMcpCore<T>(home: string | undefined, work: (rpc: RpcConnection) => Promise<T>): Promise<T> {
  const endpoint = await readCoreEndpoint(home)
  if (!endpoint) throw new Error('Conclave core 没有运行')
  const rpc = await connectRpc(coreUrl(endpoint))
  try {
    return await work(rpc)
  } finally {
    rpc.close()
  }
}
