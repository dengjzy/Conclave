import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

export const DAEMON_PROTOCOL_VERSION = 3

// sun_path is 104 bytes on macOS and 108 on Linux; leave headroom.
const MAX_SOCKET_PATH_BYTES = 100

// A versioned name lets an old daemon keep serving its PTYs through an upgrade.
export function daemonSocketPath(home) {
  const name = `daemon-v${DAEMON_PROTOCOL_VERSION}`
  const suffix = createHash('sha256').update(home).digest('hex').slice(0, 12)
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\conclave-${name}-${suffix}`
  }
  const inHome = path.join(home, `${name}.sock`)
  return Buffer.byteLength(inHome) <= MAX_SOCKET_PATH_BYTES
    ? inHome
    : path.join(os.tmpdir(), `conclave-${name}-${suffix}.sock`)
}
