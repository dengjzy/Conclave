import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { daemonBackends, startDaemon } from './daemon-integration-host'

const Listening = z.object({ role: z.string(), pid: z.number(), port: z.number() })
const Inhibitor = z.object({ pid: z.number(), argv: z.array(z.string()) })
const listener = `const server = require('node:net').createServer();
server.listen(0, '127.0.0.1', () => process.stdout.write('CONCLAVE_PORT ' + JSON.stringify({ role: process.argv[1], pid: process.pid, port: server.address().port }) + '\\n'));`

function announcements(buffer: string) {
  return [...buffer.matchAll(/CONCLAVE_PORT (\{[^}\r\n]+\})/g)].flatMap(([, raw]) => {
    try {
      const entry = Listening.safeParse(JSON.parse(raw ?? ''))
      return entry.success ? [entry.data] : []
    } catch {
      return []
    }
  })
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH') return false
    throw error
  }
}

describe.each(daemonBackends())('%s daemon services', (backend) => {
  it('rechecks a listener before stopping it, protects pipe roots, and can stop PTY roots', async () => {
    const daemon = await startDaemon(backend)
    const client = daemon.client
    try {
      const cwd = await realpath(daemon.home)
      const pipe = await client.request('spawnPipe', {
        command: process.execPath,
        args: ['-e', `${listener}\nconst child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(listener)}, 'child'], { stdio: ['ignore', 'pipe', 'inherit'] }); child.stdout.pipe(process.stdout);`, 'root'],
        cwd,
        env: {}
      })
      const pty = await client.request('spawn', { command: process.execPath, args: ['-e', listener, 'terminal'], cwd, env: {}, cols: 80, rows: 24 })
      const read = async () => {
        const pipeState = await client.request('attach', pipe)
        const terminalState = await client.request('attach', pty)
        return announcements(pipeState.buffer).concat(announcements(terminalState.buffer))
      }
      await expect.poll(async () => (await read()).map((entry) => entry.role).sort(), { timeout: 5000 }).toEqual(['child', 'root', 'terminal'])
      const rows = await read()
      const ports = await client.request('portsList', {})
      const match = (role: string) => {
        const row = rows.find((entry) => entry.role === role)
        const port = ports.find((entry) => entry.pid === row?.pid && entry.port === row.port)
        if (!port) throw new Error(`daemon did not report listening ${role}`)
        return port
      }
      const root = match('root')
      const child = match('child')
      const terminal = match('terminal')
      const expectedCwd = process.platform === 'win32' ? {} : { cwd }
      expect(root).toMatchObject({ ...pipe, ...expectedCwd, address: '127.0.0.1', canStop: false })
      expect(child).toMatchObject({ ...pipe, ...expectedCwd, canStop: true })
      expect(terminal).toMatchObject({ ...pty, ...expectedCwd, canStop: true })
      await expect(client.request('portsStop', root)).rejects.toThrow('port-process-protected')
      await expect(client.request('portsStop', { ...child, startedAt: `${child.startedAt}-changed` })).rejects.toThrow('port-process-changed')
      expect(processExists(child.pid)).toBe(true)
      expect(await client.request('portsStop', child)).toEqual({ ok: true })
      await expect.poll(() => processExists(child.pid), { timeout: 5000 }).toBe(false)
      await expect(client.request('portsStop', child)).rejects.toThrow('port-process-changed')
      expect((await client.request('attach', pipe)).exited).toBe(false)
      expect(await client.request('portsStop', terminal)).toEqual({ ok: true })
      await expect.poll(async () => (await client.request('attach', pty)).exited, { timeout: 5000 }).toBe(true)
      await client.request('kill', pipe)
    } finally {
      client.stop()
      await daemon.close()
    }
  }, 25_000)

  if (process.platform === 'linux' || process.platform === 'darwin') {
    it('finds an owner-tagged listener outside any live session', async () => {
      const daemon = await startDaemon(backend)
      const client = daemon.client
      const owner = 'terminal:00000000-0000-4000-8000-000000000001'
      const cwd = await realpath(daemon.home)
      const child = spawn(process.execPath, ['-e', listener, 'stray'], {
        cwd, env: { ...process.env, CONCLAVE_OWNER: owner }, stdio: ['ignore', 'pipe', 'inherit']
      })
      const done = once(child, 'exit')
      let stdout = ''
      child.stdout.setEncoding('utf8').on('data', (text: string) => { stdout += text })
      try {
        await expect.poll(() => announcements(stdout)[0]?.port, { timeout: 5000 }).toBeGreaterThan(0)
        const listening = announcements(stdout)[0]
        const ports = await client.request('portsList', {})
        const found = ports.find((port) => port.pid === child.pid && port.port === listening?.port)
        expect(found).toMatchObject({ owner, sessionId: '', cwd, canStop: true })
        if (!found) throw new Error('daemon did not report the owner-tagged listener')
        expect(await client.request('portsStop', found)).toEqual({ ok: true })
        await expect.poll(() => child.signalCode, { timeout: 5000 }).toBe('SIGTERM')
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        await done
        client.stop()
        await daemon.close()
      }
    }, 15_000)
  }

  if (process.platform === 'linux') {
    it('uses the inhibitor argv and releases it when a disconnected client stops renewing its lease', async () => {
      const fixture = await mkdtemp(join(tmpdir(), 'conclave-inhibitor-'))
      const marker = join(fixture, 'inhibitor.json')
      await writeFile(join(fixture, 'systemd-inhibit'), `#!${process.execPath}
require('node:fs').writeFileSync(process.env.CONCLAVE_TEST_INHIBITOR, JSON.stringify({ pid: process.pid, argv: process.argv.slice(2) }));
process.stdin.resume();
`, { mode: 0o700 })
      const daemon = await startDaemon(backend, {
        env: { PATH: [fixture, process.env.PATH].join(delimiter), CONCLAVE_TEST_INHIBITOR: marker }
      })
      const client = daemon.client
      const read = async () => Inhibitor.parse(JSON.parse(await readFile(marker, 'utf8')))
      try {
        expect(await client.request('awakeStatus', {})).toEqual({ active: false, supported: true, problem: null })
        expect(await client.request('awakeSet', { active: true, leaseMs: 10_000 })).toEqual({ active: true, supported: true, problem: null })
        client.stop()
        await expect.poll(async () => (await read().catch(() => null))?.pid, { timeout: 5000 }).toBeGreaterThan(0)
        const { pid, argv } = await read()
        expect(argv).toEqual(['--what=sleep:handle-lid-switch', '--why=Conclave agent is working', '--mode=block', 'cat'])
        expect(processExists(pid)).toBe(true)
        const observer = await daemon.connect()
        try {
          await expect.poll(async () => (await observer.request('awakeStatus', {})).active, { timeout: 12_000, interval: 100 }).toBe(false)
          await expect.poll(() => processExists(pid), { timeout: 2000 }).toBe(false)
          expect(await observer.request('awakeStatus', {})).toEqual({ active: false, supported: true, problem: null })
        } finally {
          observer.stop()
        }
      } finally {
        client.stop()
        await daemon.close()
        await rm(fixture, { recursive: true, force: true })
      }
    }, 20_000)
  }
})
