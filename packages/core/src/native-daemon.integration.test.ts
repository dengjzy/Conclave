import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { AGENT_KINDS } from '@conclave/protocol'
import { conclavePaths, type DaemonEvent } from '@conclave/protocol/node'
import { pathEnvKey } from './runtime-path'
import { NativeSessionRunner } from './native-session-runner'
import { connectDaemon, daemonBackends, launchDaemon, startDaemon } from './daemon-integration-host'

const launch = (cwd: string, source: string) => ({ command: process.execPath, args: ['-e', source], cwd, env: {} })
const dims = { cols: 80, rows: 24 }
const upgradeId = '00000000-0000-4000-8000-000000000001'
const unix = process.platform !== 'win32'
const poll = { timeout: 8000, interval: 25 }

function sessionEvents(events: DaemonEvent[], sessionId: string) {
  return events.filter(event => event.sessionId === sessionId)
}

describe.each(daemonBackends())('%s daemon v3 wire', backend => {
  it('starts a bare native-session command found only in a discovered user bin', async () => {
    const key = pathEnvKey(process.env)
    const initial = path.dirname(process.execPath)
    const daemon = await startDaemon(backend, { env: { [key]: initial } })
    try {
      const bin = path.join(daemon.home, 'package-bin')
      const command = 'conclave-runtime-probe'
      await mkdir(bin)
      if (unix) await symlink(process.execPath, path.join(bin, command))
      else await copyFile(process.execPath, path.join(bin, `${command}.exe`))
      vi.stubEnv(key, initial)
      vi.stubEnv('PNPM_HOME', bin)
      const args = ['-e', "process.stdout.write('runtime path found')"]
      await expect(daemon.client.request('spawnPipe', { command, args, cwd: daemon.home, env: {} })).rejects.toThrow('command-not-found')
      await expect(new NativeSessionRunner(daemon.client).command({ command, args }, daemon.home)).resolves.toBe('runtime path found')
    } finally {
      vi.unstubAllEnvs()
      await daemon.close()
    }
  })

  it('reports its identity, rejects unsupported and invalid requests, and clears the Electron flag', async () => {
    const daemon = await startDaemon(backend, { env: { ELECTRON_RUN_AS_NODE: '1' } })
    try {
      const info = await daemon.client.request('info', {})
      expect(info).toMatchObject({ pid: daemon.child.pid, version: '0.2.0' })
      expect(info.features).toEqual(backend === 'rust' ? ['agent-cli-maintenance', 'rust-daemon'] : ['agent-cli-maintenance'])
      const socket = net.connect(daemon.socketPath)
      try {
        await once(socket, 'connect')
        socket.write('garbage\n{"id":1,"method":"missing","params":{}}\n')
        const [data] = await once(socket, 'data')
        expect(JSON.parse(String(data))).toEqual({ id: 1, error: 'unknown-method' })
      } finally { socket.destroy() }
      await expect(daemon.client.request('resize', { sessionId: 'missing', cols: 0, rows: 24 })).rejects.not.toThrow('session-not-found')
      const ref = await daemon.client.request('spawnPipe', launch(daemon.home, 'process.stdout.write(String(process.env.ELECTRON_RUN_AS_NODE))'))
      await expect.poll(() => daemon.client.request('attach', ref), poll).toMatchObject({ exited: true, exitCode: 0, buffer: 'undefined' })
      await expect(daemon.client.request('spawnPipe', { ...launch(daemon.home, ''), command: 'missing-conclave-binary', env: { PATH: daemon.home } })).rejects.toThrow('command-not-found')
      if (unix) {
        const nonExecutable = path.join(daemon.home, 'non-executable')
        await writeFile(nonExecutable, '#!/bin/sh\nexit 0\n', { mode: 0o600 })
        await expect(daemon.client.request('spawnPipe', { ...launch(daemon.home, ''), command: nonExecutable })).rejects.toThrow('command-not-found')
      }
    } finally { await daemon.close() }
  }, 20_000)

  it('omits selected inherited variables from a pipe without affecting other variables', async () => {
    const daemon = await startDaemon(backend, { env: { CONCLAVE_CONVERSATION_ID: 'inherited', CONCLAVE_TEST_SENTINEL: 'keep' } })
    try {
      const ref = await daemon.client.request('spawnPipe', {
        ...launch(daemon.home, `process.stdout.write(JSON.stringify([
          process.env.CONCLAVE_HOME ?? null,
          process.env.CONCLAVE_CONVERSATION_ID ?? null,
          process.env.CONCLAVE_TEST_SENTINEL
        ]))`),
        unsetEnv: ['CONCLAVE_HOME', 'CONCLAVE_CONVERSATION_ID']
      })
      await expect.poll(async () => (await daemon.client.request('attach', ref)).exited, poll).toBe(true)
      expect(await daemon.client.request('attach', ref)).toMatchObject({ exitCode: 0, buffer: '[null,null,"keep"]' })
    } finally { await daemon.close() }
  }, 20_000)

  it('accepts every protocol agent kind on spawnPipe', async () => {
    const daemon = await startDaemon(backend)
    try {
      const refs = await Promise.all(
        AGENT_KINDS.map((agent) => daemon.client.request('spawnPipe', { ...launch(daemon.home, ''), agent }))
      )
      await expect.poll(async () => {
        const { sessions } = await daemon.client.request('list', {})
        return refs.every((ref) => sessions.some((session) => session.sessionId === ref.sessionId && session.exited))
      }, poll).toBe(true)
      const { sessions } = await daemon.client.request('list', {})
      expect(sessions.map((session) => session.agent)).toEqual(expect.arrayContaining([...AGENT_KINDS]))
    } finally { await daemon.close() }
  }, 20_000)

  it('replays UTF-16 offsets and UTF-8 fragments through the pipe, stdout and stderr', async () => {
    const daemon = await startDaemon(backend)
    const events: DaemonEvent[] = []
    daemon.client.onEvent(event => events.push(event))
    try {
      const owner = 'conversation:11111111-1111-4111-8111-111111111111'
      const ref = await daemon.client.request('spawnPipe', {
        ...launch(daemon.home, `process.stdout.write(Buffer.from([0xe4,0xb8])); setTimeout(() => {
          process.stdout.write(Buffer.from([0xad,0xf0,0x9f])); setTimeout(() => {
            process.stdout.write(Buffer.from([0x99,0x82])); process.stdout.write('尾');
            process.stderr.write('错🙂'); process.exitCode = 7;
          }, 30);
        }, 30);`), env: { CONCLAVE_OWNER: owner }
      })
      await expect.poll(() => daemon.client.request('attach', ref), poll).toMatchObject({ io: 'pipe', owner, buffer: '中🙂尾', bufferStart: 0, endOffset: 4, stderr: '错🙂', exited: true, exitCode: 7 })
      const received = sessionEvents(events, ref.sessionId)
      let replay = ''
      for (const event of received) {
        if (event.event !== 'data') continue
        expect(event.offset).toBe(replay.length)
        replay += event.data
      }
      expect(replay).toBe('中🙂尾')
      expect(received.flatMap(event => event.event === 'stderr' ? [event.data] : []).join('')).toBe('错🙂')
      expect(received.at(-1)).toEqual({ event: 'exit', sessionId: ref.sessionId, exitCode: 7 })
      const resumed = await daemon.connect()
      expect((await resumed.request('list', {})).sessions).toContainEqual(expect.objectContaining({ ...ref, exited: true, owner }))
      await expect(resumed.request('write', { ...ref, data: 'late' })).rejects.toThrow('session-exited')
      expect(await resumed.request('release', ref)).toEqual({ ok: true })
      await expect(resumed.request('attach', ref)).rejects.toThrow('session-not-found')
    } finally { await daemon.close() }
  }, 20_000)

  it('bounds both pipe buffers and preserves absolute UTF-16 offsets across rolls', async () => {
    const daemon = await startDaemon(backend)
    try {
      const outMax = 8 * 1024 * 1024
      const errMax = 64 * 1024
      const ref = await daemon.client.request('spawnPipe', launch(daemon.home, `
        process.stdout.write('🙂' + '中'.repeat(${outMax - 1}));
        process.stderr.write('🙂' + '尾'.repeat(${errMax - 1}));`))
      await expect.poll(async () => (await daemon.client.request('list', {})).sessions.find(session => session.sessionId === ref.sessionId)?.exited, poll).toBe(true)
      const snapshot = await daemon.client.request('attach', ref)
      expect([snapshot.bufferStart, snapshot.endOffset, snapshot.buffer.length, snapshot.stderr?.length]).toEqual([2, outMax + 1, outMax - 1, errMax - 1])
      expect(snapshot.buffer).toBe('中'.repeat(outMax - 1))
      expect(snapshot.stderr).toBe('尾'.repeat(errMax - 1))
    } finally { await daemon.close() }
  }, 25_000)

  it('opens a real PTY, handles resize, writes instructions, and preserves a real exit code', async ({ onTestFinished }) => {
    const daemon = await startDaemon(backend)
    let running: { sessionId: string } | undefined
    // Teardown must not replace the failing PTY assertion if Windows still holds the cwd.
    onTestFinished(async () => {
      if (running) await daemon.client.request('kill', { ...running, force: true }, 1000).catch(() => {})
      await daemon.close()
    })
    const ref = await daemon.client.request('spawn', { ...launch(daemon.home, `
      console.log(JSON.stringify([Boolean(process.stdin.isTTY), process.stdout.columns, process.stdout.rows, process.env.TERM, '中🙂']));
      process.stdout.on('resize', () => console.log(JSON.stringify([process.stdout.columns, process.stdout.rows])));
      process.stdin.on('data', () => { process.exitCode = 12; process.stdin.pause(); });`), ...dims })
    running = ref
    await expect.poll(async () => (await daemon.client.request('attach', ref)).buffer, poll).toContain('[true,80,24,"xterm-256color","中🙂"]')
    await expect(daemon.client.request('release', ref)).rejects.toThrow('session-running')
    expect(await daemon.client.request('resize', { ...ref, rows: 31, cols: 108 })).toEqual({ ok: true })
    await expect.poll(async () => (await daemon.client.request('attach', ref)).buffer, poll).toContain('[108,31]')
    expect(await daemon.client.request('write', { ...ref, data: 'go\r' })).toEqual({ ok: true })
    await expect.poll(async () => {
      const { buffer, endOffset, exited, exitCode } = await daemon.client.request('attach', ref)
      return { resized: buffer.includes('[108,31]'), offset: endOffset === buffer.length, exited, exitCode }
    }, poll).toEqual({ resized: true, offset: true, exited: true, exitCode: 12 })
    running = undefined
  }, 20_000)

  it.runIf(unix)('retains a bounded UTF-16 PTY tail and the failure of an invalid launch cwd', async () => {
    const daemon = await startDaemon(backend)
    try {
      const maximum = 512 * 1024
      const ref = await daemon.client.request('spawn', {
        ...launch(daemon.home, `process.stdout.write('🙂' + '中'.repeat(${maximum - 1}));`), ...dims
      })
      await expect.poll(async () => (await daemon.client.request('list', {})).sessions.find(session => session.sessionId === ref.sessionId)?.exited, poll).toBe(true)
      expect(await daemon.client.request('attach', ref)).toMatchObject({ bufferStart: 2, endOffset: maximum + 1, buffer: '中'.repeat(maximum - 1), exitCode: 0 })
      const missing = path.join(daemon.home, 'gone')
      const pty = await daemon.client.request('spawn', { ...launch(missing, ''), ...dims })
      await expect.poll(() => daemon.client.request('attach', pty), poll).toMatchObject({ exited: true, exitCode: 1 })
      const pipe = await daemon.client.request('spawnPipe', launch(missing, ''))
      await expect.poll(() => daemon.client.request('attach', pipe), poll).toMatchObject({ exited: true, exitCode: -1 })
    } finally { await daemon.close() }
  }, 20_000)

  it.runIf(unix)('force-kills a PTY that ignores SIGHUP and a pipe with Unix signal exit codes', async () => {
    const daemon = await startDaemon(backend)
    try {
      const pty = await daemon.client.request('spawn', { ...launch(daemon.home, `process.on('SIGHUP', () => console.log('hup')); console.log('ready'); setInterval(() => {}, 1000)`), ...dims })
      await expect.poll(async () => (await daemon.client.request('attach', pty)).buffer, poll).toContain('ready')
      await daemon.client.request('kill', pty)
      await expect.poll(async () => (await daemon.client.request('attach', pty)).buffer, poll).toContain('hup')
      expect(await daemon.client.request('kill', { ...pty, force: true })).toEqual({ ok: true })
      await expect.poll(() => daemon.client.request('attach', pty), poll).toMatchObject({ exited: true, exitCode: 0 })
      const pipe = await daemon.client.request('spawnPipe', launch(daemon.home, `setInterval(() => {}, 1000)`))
      await daemon.client.request('kill', { ...pipe, force: true })
      await expect.poll(() => daemon.client.request('attach', pipe), poll).toMatchObject({ exited: true, exitCode: 137 })
    } finally { await daemon.close() }
  }, 20_000)

  it.runIf(unix)('reaps a background sleep when the PTY process group is killed', async () => {
    const daemon = await startDaemon(backend)
    try {
      for (const force of [false, true]) {
        const ref = await daemon.client.request('spawn', {
          ...launch(daemon.home, `
            const child = require('node:child_process').spawn('sleep', ['60'], {stdio: 'ignore'});
            child.once('spawn', () => console.log('sleep pid=' + child.pid));
            process.on('SIGHUP', () => {});`), ...dims
        })
        let pid: number | undefined
        try {
          await expect.poll(async () => {
            const match = /sleep pid=(\d+)/.exec((await daemon.client.request('attach', ref)).buffer)
            pid = match ? Number(match[1]) : undefined
            return pid
          }, poll).toBeGreaterThan(0)
          const alive = () => {
            // A zombie (before PID 1 reaps it) no longer holds files or sockets.
            try { return !/^Z/.test(execFileSync('ps', ['-o', 'state=', '-p', String(pid)], { encoding: 'utf8' }).trim()) }
            catch { return false }
          }
          expect(alive()).toBe(true)
          expect(await daemon.client.request('kill', { ...ref, force })).toEqual({ ok: true })
          await expect.poll(() => daemon.client.request('attach', ref), poll).toMatchObject({ exited: true, exitCode: 0 })
          await expect.poll(alive, poll).toBe(false)
          pid = undefined
        } finally {
          await daemon.client.request('kill', { ...ref, force: true }).catch(() => {})
          if (pid) { try { process.kill(pid, 'SIGKILL') } catch {} }
        }
      }
    } finally { await daemon.close() }
  }, 30_000)

  it.runIf(unix)('signals the pipe process group including an agent child', async () => {
    const daemon = await startDaemon(backend)
    try {
      const child = `process.on('SIGTERM', () => { console.error('grandchild terminated'); process.exit(0) }); console.log('group ready'); setInterval(() => {}, 1000)`
      const ref = await daemon.client.request('spawnPipe', launch(daemon.home, `
        process.on('SIGTERM', () => { process.exitCode = 143 });
        const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], {stdio:'inherit'});
        child.on('error', () => { process.exitCode = 1 });
      `))
      await expect.poll(async () => (await daemon.client.request('attach', ref)).buffer, poll).toContain('group ready')
      expect(await daemon.client.request('kill', ref)).toEqual({ ok: true })
      await expect.poll(() => daemon.client.request('attach', ref), poll).toMatchObject({ exited: true, exitCode: 143, stderr: expect.stringContaining('grandchild terminated') })
    } finally { await daemon.close() }
  }, 20_000)

  it.runIf(unix)('serializes CLI upgrade admission, records cancellation, and retires only when clear', async () => {
    const daemon = await startDaemon(backend)
    try {
      const command = { ...launch(daemon.home, `process.on('SIGHUP', () => {}); console.log('ready'); setInterval(() => {}, 1000)`), agent: 'codex' as const, ...dims }
      const live = await daemon.client.request('spawnPipe', { ...launch(daemon.home, `setInterval(() => {}, 1000)`), agent: command.agent })
      await expect(daemon.client.request('spawnCliUpgrade', { ...command, upgradeId })).rejects.toThrow('agent-cli-active')
      expect(await daemon.client.request('retire', {})).toEqual({ retired: false, live: 1, blockers: [{ ...live, agent: command.agent }] })
      await daemon.client.request('kill', { ...live, force: true })
      await expect.poll(() => daemon.client.request('attach', live), poll).toMatchObject({ exited: true })
      const upgrade = await daemon.client.request('spawnCliUpgrade', { ...command, upgradeId })
      await expect(daemon.client.request('spawnCliUpgrade', { ...command, agent: 'claude', upgradeId })).rejects.toThrow('agent-cli-maintenance-running')
      await expect(daemon.client.request('spawn', command)).rejects.toThrow('agent-cli-maintenance-running')
      await expect(daemon.client.request('spawnPipe', { ...launch(daemon.home, '') })).rejects.toThrow('agent-cli-maintenance-running')
      await expect.poll(async () => (await daemon.client.request('attach', upgrade)).buffer, poll).toContain('ready')
      await daemon.client.request('kill', upgrade)
      expect(await daemon.client.request('attach', upgrade)).toMatchObject({ stopReason: 'cancelled', exited: false, upgradeId })
      await expect.poll(() => daemon.client.request('attach', upgrade), poll).toMatchObject({ exited: true, stopReason: 'cancelled' })
      expect(await daemon.client.request('retire', {})).toEqual({ retired: true, live: 0, blockers: [] })
      await expect(daemon.ended).resolves.toBe(0)
    } finally { await daemon.close() }
  }, 25_000)

  it.runIf(unix)('safely reuses a live daemon and replaces only a refused stale socket', async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), 'conclave-daemon-endpoint-'))
    const home = path.join(parent, '长'.repeat(27), 'home')
    const socketPath = conclavePaths(home).daemonSocket
    const env = { TMPDIR: os.tmpdir() }
    // A listener exited without accepting a connection or unlinking the socket.
    execFileSync('python3', ['-c', 'import socket, sys; s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1]); s.listen()', socketPath])
    try {
      const daemon = await startDaemon(backend, { home, env })
      try {
        const fresh = await stat(socketPath)
        expect(path.dirname(socketPath)).toBe(os.tmpdir())
        expect(fresh.mode & 0o777).toBe(0o600)
        expect((await stat(home)).mode & 0o777).toBe(0o700)
        expect((await daemon.client.request('info', {})).pid).toBe(daemon.child.pid)
        const probe = async (args: string[]) => {
          const attempt = launchDaemon(backend, home, env, args)
          try {
            await expect.poll(() => attempt.child.exitCode, { timeout: 5000, interval: 25 })
              .not.toBeNull()
            return { code: await attempt.ended, output: attempt.output() }
          } finally {
            attempt.child.kill('SIGTERM')
            await attempt.ended
          }
        }
        expect(await probe(['--reuse-existing'])).toMatchObject({ code: 0, output: expect.stringContaining('reusing existing daemon') })
        const duplicate = await probe([])
        expect(duplicate.code).not.toBe(0)
        expect(duplicate.output).toContain('already serving')
        expect((await daemon.client.request('info', {})).pid).toBe(daemon.child.pid)
      } finally { await daemon.close() }
    } finally {
      await rm(socketPath, { force: true })
      await rm(parent, { recursive: true, force: true })
    }
  }, 20_000)

  it.runIf(unix)('never replaces a queued listener on an inconclusive or successful probe', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'conclave-daemon-blocked-'))
    const socketPath = conclavePaths(home).daemonSocket
    // Darwin reports ECONNREFUSED for a full queue. Leave room there to exercise reuse of a
    // live listener with pending connections; Linux exercises the ambiguous EAGAIN path.
    const saturated = process.platform === 'linux'
    const source = `import socket, sys
s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1]); s.listen(int(sys.argv[3]))
clients=[]
for _ in range(int(sys.argv[2])):
  c=socket.socket(socket.AF_UNIX); c.setblocking(False)
  try: c.connect(sys.argv[1]); clients.append(c)
  except BlockingIOError: break
clients[0].sendall(b'queued')
print('ready', flush=True)
sys.stdin.readline()
peer,_=s.accept()
print(peer.recv(6).decode(), flush=True)
`
    const stub = spawn('python3', ['-u', '-c', source, socketPath, saturated ? '256' : '1', saturated ? '1' : '16'], { stdio: ['pipe', 'pipe', 'inherit'] })
    const stopped = once(stub, 'close')
    try {
      const [ready] = await Promise.race([once(stub.stdout, 'data'), stopped])
      expect(String(ready)).toContain('ready')
      const original = (await stat(socketPath)).ino
      const daemon = launchDaemon(backend, home, undefined, ['--reuse-existing'])
      try {
        const exit = await Promise.race([daemon.ended, new Promise((_, reject) => setTimeout(() => reject(new Error('Daemon did not exit after probing the fixture')), 6000).unref())])
        if (saturated) expect(exit).not.toBe(0)
        else expect(exit).toBe(0)
        expect(daemon.output()).toContain(saturated ? 'refusing to replace' : 'reusing existing daemon')
        expect((await stat(socketPath)).ino).toBe(original)
        const reading = once(stub.stdout, 'data')
        stub.stdin.end('accept\n')
        const [queued] = await reading
        expect(String(queued)).toContain('queued')
      } finally { daemon.child.kill('SIGTERM'); await daemon.ended }
    } finally {
      stub.kill('SIGTERM')
      await stopped
      await rm(home, { recursive: true, force: true })
    }
  }, 15_000)

  it.runIf(unix)('reconnects Core DaemonClient to the same live daemon and reattaches the PTY', async () => {
    const daemon = await startDaemon(backend)
    const proxyPath = path.join(daemon.home, 'proxy.sock')
    const sockets = new Set<net.Socket>()
    const proxy = net.createServer(client => {
      const upstream = net.connect(daemon.socketPath)
      sockets.add(client).add(upstream)
      client.on('error', () => upstream.destroy())
      upstream.on('error', () => client.destroy())
      client.on('close', () => { sockets.delete(client); upstream.destroy() })
      upstream.on('close', () => { sockets.delete(upstream); client.destroy() })
      client.pipe(upstream).pipe(client)
    })
    proxy.listen(proxyPath)
    await once(proxy, 'listening')
    const client = await connectDaemon(proxyPath)
    try {
      const ref = await client.request('spawn', { ...launch(daemon.home, `console.log('before 中🙂'); process.stdin.on('data', () => process.stdout.write('after 🙂'));`), ...dims })
      await expect.poll(async () => (await client.request('attach', ref)).buffer, poll).toContain('before 中🙂')
      const reconnected = new Promise<void>(resolve => client.onConnect(resolve))
      sockets.forEach(socket => socket.destroy())
      await reconnected
      expect((await client.request('attach', ref)).buffer).toContain('before 中🙂')
      await client.request('write', { ...ref, data: 'go\r' })
      await expect.poll(async () => (await client.request('attach', ref)).buffer, poll).toContain('after 🙂')
      await client.request('kill', { ...ref, force: true })
    } finally {
      client.stop()
      sockets.forEach(socket => socket.destroy())
      proxy.close()
      if (existsSync(proxyPath)) await rm(proxyPath, { force: true })
      await daemon.close()
    }
  }, 20_000)
})

it.runIf(unix && process.env.CONCLAVE_VERIFY_UPGRADE_TIMEOUT === '1')('times out unattended CLI upgrades and expires unclaimed exits after five minutes', async () => {
  await Promise.all(daemonBackends().map(async backend => {
    const daemon = await startDaemon(backend)
    const begun = Date.now()
    try {
      const finished = await daemon.client.request('spawnPipe', launch(daemon.home, 'process.exit(0)'))
      await expect.poll(() => daemon.client.request('attach', finished), poll).toMatchObject({ exited: true })
      const ref = await daemon.client.request('spawnCliUpgrade', { ...launch(daemon.home, `process.on('SIGHUP', () => {}); console.log('ready'); setInterval(() => {}, 1000)`), ...dims, agent: 'codex', upgradeId })
      await expect.poll(async () => (await daemon.client.request('attach', ref)).buffer, poll).toContain('ready')
      daemon.client.stop()
      await new Promise(resolve => setTimeout(resolve, 299_000))
      const resumed = await daemon.connect()
      await expect.poll(() => resumed.request('attach', ref), { timeout: 12_000, interval: 150 }).toMatchObject({ exited: true, stopReason: 'timed-out', upgradeId })
      await expect(resumed.request('attach', finished)).rejects.toThrow('session-not-found')
      expect(Date.now() - begun).toBeGreaterThanOrEqual(300_000)
    } finally { await daemon.close() }
  }))
}, 330_000)
