import { setTimeout as delay } from 'node:timers/promises'
import { DAEMON_PROTOCOL_VERSION } from '@conclave/protocol/node'
import { buildInfo } from './build-info'
import type { SessionHost } from './daemon-client'
import { isPendingRestart } from './self-reload'

export async function checkNodeHealth(sessions: SessionHost) {
  const build = buildInfo()
  const identity = {
    ...(build.commit ? { commit: build.commit } : {}),
    ...(build.builtAt ? { builtAt: build.builtAt } : {}),
    daemonSha256: build.daemonSha256,
    pendingRestart: isPendingRestart()
  }
  const daemon = await sessions.request('info', {}).catch(() => null)
  if (!daemon) return { daemon: false, pty: false, ...identity }
  const runtime = {
    daemon: true, daemonVersion: daemon.version, daemonProtocolVersion: DAEMON_PROTOCOL_VERSION,
    rustDaemon: daemon.features?.includes('rust-daemon') ?? false, ...identity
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
