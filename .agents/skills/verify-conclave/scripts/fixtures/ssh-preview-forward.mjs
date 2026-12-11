import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { unusedLoopbackUrl, until } from './federation-sandbox.mjs'

const exec = promisify(execFile)

// An external SSH forward, the same loopback listener the tunnel supervisor adopts.
export async function withPreviewForward(peer, run) {
  const keys = await mkdtemp(path.join(tmpdir(), 'conclave-preview-ssh-'))
  const children = []
  let stderr = ''
  const start = (cmd, args) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-2000) })
    const done = new Promise(resolve => {
      child.once('error', error => { stderr += error.message; resolve() })
      child.once('close', resolve)
    })
    children.push({ child, done })
  }
  try {
    const sshPort = new URL(await unusedLoopbackUrl()).port
    const url = await unusedLoopbackUrl()
    const { port } = new URL(url)
    const host = path.join(keys, 'host')
    const client = path.join(keys, 'client')
    for (const key of [host, client]) await exec('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key])
    const known = path.join(keys, 'known_hosts')
    await writeFile(known, `[127.0.0.1]:${sshPort} ${await readFile(host + '.pub', 'utf8')}`)
    start('/usr/sbin/sshd', ['-D', '-e', '-f', '/dev/null', '-h', host, '-p', sshPort,
      '-o', 'ListenAddress=127.0.0.1', '-o', `PidFile=${keys}/pid`, '-o', `AuthorizedKeysFile=${client}.pub`,
      '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no', '-o', 'StrictModes=no',
      '-o', 'MaxSessions=0', '-o', 'AllowTcpForwarding=local', '-o', `PermitOpen=127.0.0.1:${peer.port}`])
    start('ssh', ['-F', '/dev/null', '-N', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectionAttempts=5',
      '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${known}`,
      '-o', 'ExitOnForwardFailure=yes', '-i', client, '-p', sshPort, '-L', `127.0.0.1:${port}:127.0.0.1:${peer.port}`,
      '--', userInfo().username + '@127.0.0.1'])
    await until(async () => {
      assert.equal((await fetch(url + '/health', { headers: { Authorization: 'Bearer ' + peer.token }, signal: AbortSignal.timeout(2000) })).status, 200)
      return true
    }, 'SSH forward to secondary', 10_000).catch(error => { throw new Error(stderr, { cause: error }) })
    return await run({ kind: 'core', url, sshTarget: { host: '127.0.0.1', port: Number(sshPort), remotePort: peer.port, manageTunnel: true } })
  } finally {
    for (const { child, done } of children.reverse()) {
      child.kill()
      await done
    }
    await rm(keys, { recursive: true, force: true })
  }
}
