import { setTimeout as delay } from 'node:timers/promises'
import { DAEMON_PROTOCOL_VERSION } from '@conclave/protocol/node'
import type { SessionHost } from './daemon-client'

export async function checkNodeHealth(sessions: SessionHost) {
  const daemon = await sessions.request('info', {}).catch(() => null)
  if (!daemon) return { daemon: false, pty: false }
  const runtime = {
    daemon: true, daemonVersion: daemon.version, daemonProtocolVersion: DAEMON_PROTOCOL_VERSION,
    rustDaemon: daemon.features?.includes('rust-daemon') ?? false
  }
  const probe = await sessions.request('spawn', {
    command: process.execPath,
    args: ['-e', 'process.exit(process.stdin.isTTY ? 0 : 1)'],
    cwd: process.cwd(),
    env: {},
    cols: 80,
    rows: 24
  }).catch(() => null)
  if (!probe) return { ...runtime, pty: false }
  const { sessionId } = probe
  try {
    const deadline = Date.now() + 2_000
    while (Date.now() < deadline) {
      const attached = await sessions.request('attach', { sessionId })
      if (attached.exited) return { ...runtime, pty: attached.exitCode === 0 }
      await delay(25)
    }
  } catch {
    return { ...runtime, pty: false }
  } finally {
    await sessions.request('kill', { sessionId }).catch(() => {})
    await sessions.request('release', { sessionId }).catch(() => {})
  }
  return { ...runtime, pty: false }
}
