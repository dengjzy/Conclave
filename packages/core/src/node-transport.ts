import { spawn } from 'node:child_process'
import { type Node } from '@conclave/protocol'
import { planLaunch } from '@conclave/protocol/node'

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
  credential?: (key: string) => string | undefined
): Record<string, string> {
  const key = node.transport.kind === 'http' ? node.transport.credentialKey : undefined
  const token = key && credential?.(key)
  if (key && !token) throw new Error('node-credential-unavailable')
  return {
    ...(token ? { Authorization: 'Bearer ' + token } : {})
  }
}
