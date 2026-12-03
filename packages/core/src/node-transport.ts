import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { chmod, link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Sha256, WorkerReceipt, type Node, type WorkerOutput } from '@conclave/protocol'
import { planLaunch } from '@conclave/protocol/node'
import { hashNativeFile } from './native-io'

export function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export async function snapshot(directory: string, bytes: Buffer, digest: string): Promise<string> {
  const target = path.join(directory, Sha256.parse(digest))
  if (sha256(bytes) !== digest) throw new Error('artifact-digest-mismatch')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = path.join(directory, randomUUID())
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
    await chmod(temporary, 0o400)
    try {
      await link(temporary, target)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    }
    const actual = await hashNativeFile(target) ?? sha256(await readFile(target))
    if (actual !== digest) throw new Error('artifact-digest-mismatch')
    return target
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

type SshTransport = Extract<Node['transport'], { kind: 'ssh' }>

function sshWord(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

function sshLaunch(transport: SshTransport, remote: string) {
  const destination = transport.user ? `${transport.user}@${transport.host}` : transport.host
  return {
    command: 'ssh',
    args: [
      '-T',
      '-o',
      'BatchMode=yes',
      ...(transport.port ? ['-p', String(transport.port)] : []),
      ...(transport.identityFile ? ['-i', transport.identityFile] : []),
      '--',
      destination,
      remote
    ]
  }
}

// OpenSSH invokes the remote login shell. Keep the agent's argv and directory out of its program text.
const sshAgentLauncher = `
const { spawn } = require('node:child_process')
const { signals } = require('node:os').constants
const { argv, cwd } = JSON.parse(Buffer.from(process.argv[1], 'base64url').toString('utf8'))
const child = spawn(argv[0], argv.slice(1), { cwd, stdio: 'inherit' })
for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
child.once('error', error => { console.error(error.message); process.exitCode = 126 })
child.once('exit', (code, signal) => { process.exitCode = code ?? 128 + signals[signal] })
`.trim()

export function nodeAgentCommand(node: Node, argv: readonly string[], cwd?: string) {
  if (node.transport.kind !== 'ssh') return nodeCommand(node, argv, cwd)
  if (!argv[0]) throw new Error('empty-node-command')
  const payload = Buffer.from(JSON.stringify({ argv, cwd: cwd ?? node.transport.defaultCwd })).toString('base64url')
  return sshLaunch(node.transport, 'exec node -e ' + sshWord(sshAgentLauncher) + ' -- ' + payload)
}

export function nodeCommand(
  node: Node,
  argv: readonly string[],
  cwd?: string
): { command: string; args: string[]; cwd?: string } {
  const [command, ...args] = argv
  if (!command) throw new Error('empty-node-command')
  const transport = node.transport
  switch (transport.kind) {
    case 'local':
      return { command, args, cwd }
    case 'custom_command':
      return { command: transport.command, args: [...transport.args, command, ...args], cwd }
    case 'ssh': {
      const remoteCwd = cwd ?? transport.defaultCwd
      const remote = (remoteCwd ? 'cd ' + sshWord(remoteCwd) + ' && ' : '') + 'exec ' + argv.map(sshWord).join(' ')
      return sshLaunch(transport, remote)
    }
    case 'http':
    case 'core':
      throw new Error('node-command-requires-process-transport')
  }
}

export function commandBytes(
  node: Node,
  argv: readonly string[],
  stdin: Buffer | string,
  timeoutMs: number,
  cwd?: string
): Promise<Buffer> {
  const target = nodeCommand(node, argv, cwd)
  const launch = planLaunch(target.command, target.args, target.cwd ?? process.cwd(), process.env)
  return new Promise((resolve, reject) => {
    const group = process.platform !== 'win32'
    const child = spawn(launch.file, launch.args, {
      cwd: target.cwd,
      env: launch.env,
      stdio: 'pipe',
      windowsHide: true,
      detached: group
    })
    const out: Buffer[] = []
    let size = 0
    let errorOutput = ''
    let stopped: Error | undefined
    const stop = (reason: Error) => {
      if (stopped) return
      stopped = reason
      if (!child.pid) return
      if (group) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill('SIGKILL')
        }
      } else {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on(
          'error',
          () => child.kill()
        )
      }
    }
    const timer = setTimeout(() => stop(new Error('node-command-timeout')), timeoutMs)
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      errorOutput = (errorOutput + chunk).slice(-8192)
    })
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size <= 512 * 1024 * 1024) out.push(chunk)
      else stop(new Error('node-response-too-large'))
    })
    child.once('error', reject)
    child.once('close', (code) => {
      clearTimeout(timer)
      if (stopped) reject(stopped)
      else if (code === 0) resolve(Buffer.concat(out))
      else reject(new Error(`node-command-exit ${code}: ${errorOutput}`))
    })
    child.stdin.on('error', (error) => {
      if (!('code' in error) || error.code !== 'EPIPE') stop(error)
    })
    child.stdin.end(stdin)
  })
}

export async function executeCommand(
  node: Node,
  argv: readonly string[],
  params: Record<string, unknown>,
  timeoutMs: number,
  cwd?: string
): Promise<WorkerReceipt> {
  const bytes = await commandBytes(node, argv, JSON.stringify(params), timeoutMs, cwd)
  const raw = bytes.toString().trim()
  if (!raw.startsWith('{')) return { status: 'succeeded', outputs: [] }
  return WorkerReceipt.parse({ status: 'succeeded', ...JSON.parse(raw) })
}

export function nodeUrl(node: Node, endpoint: string): URL {
  const transport = node.transport
  if (transport.kind !== 'http') throw new Error('node-http-transport-required')
  const base = new URL(transport.url)
  const result = new URL(base.toString())
  result.pathname = base.pathname.replace(/\/$/, '') + '/' + endpoint.replace(/^\//, '')
  result.search = ''
  result.hash = ''
  return result
}

export function headers(
  node: Node,
  credential?: (key: string) => string | undefined,
  instance?: string
): Record<string, string> {
  const key = node.transport.kind === 'http' ? node.transport.credentialKey : undefined
  const token = key && credential?.(key)
  if (key && !token) throw new Error('node-credential-unavailable')
  return {
    ...(instance ? { 'X-Conclave-Worker-Instance': instance } : {}),
    ...(token ? { Authorization: 'Bearer ' + token } : {})
  }
}

export function stagePath(root: string, digest: string) {
  return path.join(root, 'staging', Sha256.parse(digest))
}

const sshSnapshot = `
const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto');
(async () => {
  const chunks = []; for await (const chunk of process.stdin) chunks.push(chunk);
  const bytes = Buffer.concat(chunks), digest = process.argv[1];
  const hash = b => crypto.createHash('sha256').update(b).digest('hex');
  if (hash(bytes) !== digest) throw Error('artifact-digest-mismatch');
  const dir = path.join(require('node:os').homedir(), '.conclave-node', 'staging');
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const target = path.join(dir,digest), tmp = path.join(dir,crypto.randomUUID());
  await fs.writeFile(tmp,bytes,{flag:'wx',mode:0o400});
  try { await fs.link(tmp,target); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  finally { await fs.unlink(tmp); }
  if (hash(await fs.readFile(target)) !== digest) throw Error('artifact-digest-mismatch');
  process.stdout.write(target);
})().catch(e => { console.error(e.message); process.exitCode = 1; });`

export async function fetchArtifact(
  node: Node,
  output: Pick<WorkerOutput, 'uriOrPath' | 'digest'>,
  credential?: (key: string) => string | undefined
) {
  if (node.transport.kind === 'local') return readFile(output.uriOrPath)
  if (node.transport.kind === 'http') {
    const response = await fetch(nodeUrl(node, 'blobs/' + Sha256.parse(output.digest)), {
      headers: headers(node, credential),
      signal: AbortSignal.timeout(60_000),
      redirect: 'error'
    })
    if (!response.ok) throw new Error('artifact-fetch-failed')
    return Buffer.from(await response.arrayBuffer())
  }
  return commandBytes(node, ['cat', '--', output.uriOrPath], '', 60_000)
}

export async function stageBytes(
  node: Node,
  home: string,
  bytes: Buffer,
  digest: string,
  credential?: (key: string) => string | undefined
): Promise<string> {
  if (sha256(bytes) !== Sha256.parse(digest)) throw new Error('artifact-digest-mismatch')
  if (node.transport.kind === 'local') return snapshot(path.join(home, 'staging'), bytes, digest)
  if (node.transport.kind === 'http') {
    const response = await fetch(nodeUrl(node, 'blobs/' + digest), {
      method: 'PUT',
      body: new Uint8Array(bytes),
      headers: headers(node, credential),
      signal: AbortSignal.timeout(60_000),
      redirect: 'error'
    })
    const result: unknown = await response.json()
    if (!response.ok || !result || typeof result !== 'object' || !('path' in result) || typeof result.path !== 'string')
      throw new Error('artifact-staging-failed')
    return result.path
  }
  return (await commandBytes(node, ['node', '-e', sshSnapshot, digest], bytes, 60_000)).toString()
}
