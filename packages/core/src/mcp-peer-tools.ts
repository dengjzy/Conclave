import { z } from 'zod'
import { PeerDone, PeerSend, type PeerBinding, type RpcConnection } from '@conclave/protocol'

const empty = z.object({}).strict()

export function peerToolsOverCore(
  withCore: <T>(work: (rpc: RpcConnection) => Promise<T>) => Promise<T>,
  binding: PeerBinding
) {
  return [
    {
      name: 'conclave_peer_list',
      description: 'List collaborators in this run.',
      input: empty,
      call: () => withCore((rpc) => rpc.call('peer.list', binding))
    },
    {
      name: 'conclave_peer_send',
      description: 'Send a message and optionally publish named output files.',
      input: PeerSend,
      call: (raw: Record<string, unknown>) =>
        withCore((rpc) => rpc.call('peer.send', { ...PeerSend.parse(raw), ...binding }))
    },
    {
      name: 'conclave_peer_done',
      description: 'Finish your part of this collaboration.',
      input: PeerDone,
      call: (raw: Record<string, unknown>) =>
        withCore((rpc) => rpc.call('peer.done', { ...PeerDone.parse(raw), ...binding }))
    }
  ]
}
