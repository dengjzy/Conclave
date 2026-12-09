import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AUTOSTART_MARKER,
  AutostartConflict,
  autostartId,
  autostartPlan,
  autostartStatus,
  detectSystemd,
  disableAutostart,
  enableAutostart,
  type AutostartOptions,
  type AutostartPlan,
  type CommandResult
} from './node-autostart'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function sandbox(): Promise<{ root: string; home: string; conclaveHome: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'conclave-autostart-'))
  roots.push(root)
  const home = path.join(root, 'home')
  const conclaveHome = path.join(root, 'data')
  await mkdir(home, { recursive: true })
  await mkdir(conclaveHome, { recursive: true })
  return { root, home, conclaveHome }
}

function planOptions(platform: NodeJS.Platform, extra: Partial<AutostartOptions> = {}): AutostartOptions {
  return {
    platform,
    home: '/home/alice',
    conclaveHome: '/home/alice/.conclave',
    env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
    execPath: '/usr/local/bin/node',
    cliPath: '/opt/conclave/bin/conclave.mjs',
    ...extra
  }
}

function fileOptions(platform: NodeJS.Platform, home: string, conclaveHome: string, extra: Partial<AutostartOptions> = {}): AutostartOptions {
  return planOptions(platform, {
    home,
    conclaveHome,
    configHome: path.join(home, '.config'),
    env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
    ...extra
  })
}

function targetOf(plan: AutostartPlan): string {
  if (!plan.path) throw new Error('the plan has no target path')
  return plan.path
}

function recordingRun(results: CommandResult[] = []): { calls: string[][]; run: AutostartOptions['run'] } {
  const calls: string[][] = []
  let index = 0
  return {
    calls,
    run: async (argv) => {
      calls.push([...argv])
      const result = results[index] ?? { code: 0 }
      index += 1
      return result
    }
  }
}

type RegistryState = { calls: string[][]; run: AutostartOptions['run']; value(): string | undefined }
function inMemoryRegistry(): RegistryState {
  const calls: string[][] = []
  let stored: string | undefined
  return {
    calls,
    value: () => stored,
    run: async (argv) => {
      calls.push([...argv])
      if (argv[0] !== 'reg') return { code: 1, missing: true, stderr: 'unexpected command' }
      if (argv[1] === 'query') return stored === undefined ? { code: 1, stderr: 'not found' } : { code: 0, stdout: stored }
      if (argv[1] === 'add') {
        const at = argv.indexOf('/d')
        stored = at >= 0 ? argv[at + 1] : ''
        return { code: 0 }
      }
      if (argv[1] === 'delete') {
        stored = undefined
        return { code: 0 }
      }
      return { code: 1, stderr: 'unexpected reg action' }
    }
  }
}

describe('generated autostart entries', () => {
  it('writes a managed LaunchAgent with the runtime PATH and the data directory', () => {
    const plan = autostartPlan(planOptions('darwin'))
    const content = plan.content ?? ''
    expect(plan.kind).toBe('launchd')
    expect(plan.label.startsWith('com.conclave.node.')).toBe(true)
    expect(targetOf(plan)).toBe(path.join('/home/alice', 'Library', 'LaunchAgents', `${plan.label}.plist`))
    expect(content).toContain(AUTOSTART_MARKER)
    expect(content).toContain('<string>/opt/conclave/bin/conclave.mjs</string>')
    expect(content).toContain('<string>/usr/local/bin/node</string>')
    expect(content).toContain('<key>CONCLAVE_HOME</key>')
    expect(content).toContain('/home/alice/.conclave')
    expect(content).toContain('<key>PATH</key>')
    expect(content).toContain('/usr/local/bin')
  })

  it('writes a managed systemd user unit without --now', () => {
    const plan = autostartPlan(planOptions('linux', { systemd: true }))
    const content = plan.content ?? ''
    expect(plan.kind).toBe('systemd')
    expect(targetOf(plan)).toBe(path.join('/home/alice', '.config', 'systemd', 'user', `conclave-node-${plan.id}.service`))
    expect(content).toContain(AUTOSTART_MARKER)
    expect(content).toContain('Environment="CONCLAVE_HOME=/home/alice/.conclave"')
    expect(content).toContain('Environment="PATH=')
    expect(content).toContain('ExecStart="/usr/local/bin/node" "/opt/conclave/bin/conclave.mjs" "start"')
    expect(content).toContain('WantedBy=default.target')
  })

  it('falls back to an XDG desktop entry when systemd is unavailable', () => {
    const plan = autostartPlan(planOptions('linux', { systemd: false }))
    const content = plan.content ?? ''
    expect(plan.kind).toBe('xdg')
    expect(targetOf(plan)).toBe(path.join('/home/alice', '.config', 'autostart', `conclave-node-${plan.id}.desktop`))
    expect(content).toContain(AUTOSTART_MARKER)
    expect(content).toContain('X-GNOME-Autostart-enabled=true')
    expect(content).toContain('Exec=')
    expect(plan.note).toContain('systemd')
  })

  it('writes a registry value name and env file on Windows', () => {
    const plan = autostartPlan(planOptions('win32', {
      home: 'C:\\Users\\alice',
      conclaveHome: 'C:\\Users\\alice\\AppData\\Local\\Conclave',
      env: { Path: 'C:\\Windows;C:\\Tools' }
    }))
    expect(plan.kind).toBe('registry')
    expect(plan.valueName).toMatch(/^ConclaveNode[0-9a-f]{8}$/)
    expect(plan.path).toContain('\\Run\\ConclaveNode')
    expect(plan.command.slice(1, 3)).toEqual([expect.stringMatching(/^--env-file=/), '/opt/conclave/bin/conclave.mjs'])
    const envFile = plan.envFile
    expect(envFile?.path.endsWith('autostart.env')).toBe(true)
    expect(envFile?.content).toContain(AUTOSTART_MARKER)
    expect(envFile?.content).toContain('CONCLAVE_HOME=C:\\Users\\alice\\AppData\\Local\\Conclave')
    expect(envFile?.content).toContain('C:\\Windows;C:\\Tools')
    expect(envFile?.content).toContain('CONCLAVE_AUTOSTART_PATH=C:\\Windows;C:\\Tools')
  })

  it('reports an unsupported platform without touching the filesystem', async () => {
    const status = await autostartStatus(planOptions('aix'))
    expect(status.enabled).toBe(false)
    expect(status.kind).toBe('unsupported')
    expect(status.note).toContain('aix')
  })

  it('uses a different label and unit name per CONCLAVE_HOME', () => {
    const first = autostartPlan(planOptions('linux', { systemd: true, conclaveHome: '/data/one' }))
    const second = autostartPlan(planOptions('linux', { systemd: true, conclaveHome: '/data/two' }))
    const repeat = autostartPlan(planOptions('linux', { systemd: true, conclaveHome: '/data/one' }))
    expect(first.label).not.toBe(second.label)
    expect(targetOf(first)).not.toBe(targetOf(second))
    expect(first.label).toBe(repeat.label)
    expect(autostartId('/data/one')).toBe(first.id)
  })
})

describe('ownership and lifecycle', () => {
  it('reports no entry before the first enable', async () => {
    const { home, conclaveHome } = await sandbox()
    const status = await autostartStatus(fileOptions('darwin', home, conclaveHome))
    expect(status.enabled).toBe(false)
    expect(status.managed).toBe(false)
    expect(status.kind).toBe('launchd')
    expect(status.path).toBeTruthy()
    expect(status.command?.[1]).toBe('/opt/conclave/bin/conclave.mjs')
  })

  it('never overwrites or deletes a file it did not write', async () => {
    const { home, conclaveHome } = await sandbox()
    const options = fileOptions('darwin', home, conclaveHome)
    const target = targetOf(autostartPlan(options))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, 'hand-written by the user\n')
    await expect(enableAutostart(options)).rejects.toThrow(AutostartConflict)
    await expect(disableAutostart(options)).rejects.toThrow(target)
    expect(await readFile(target, 'utf8')).toBe('hand-written by the user\n')
    const status = await autostartStatus(options)
    expect(status.enabled).toBe(false)
    expect(status.managed).toBe(false)
    expect(status.note).toContain(target)
  })

  it('is idempotent and only rewrites its own managed entry', async () => {
    const { home, conclaveHome } = await sandbox()
    const options = fileOptions('linux', home, conclaveHome, { systemd: true, run: async () => ({ code: 0 }) })
    const target = targetOf(autostartPlan(options))
    const first = await enableAutostart(options)
    expect(first.enabled).toBe(true)
    const content = await readFile(target, 'utf8')
    const second = await enableAutostart(options)
    expect(second.enabled).toBe(true)
    expect(await readFile(target, 'utf8')).toBe(content)
    expect(existsSync(target)).toBe(true)
  })

  it('does not write anything on a dry run', async () => {
    const { home, conclaveHome } = await sandbox()
    const options = fileOptions('darwin', home, conclaveHome)
    const target = targetOf(autostartPlan(options))
    const result = await enableAutostart(options, { dryRun: true })
    expect(result.content).toContain(AUTOSTART_MARKER)
    expect(result.enabled).toBe(false)
    expect(existsSync(target)).toBe(false)
  })

  it('disables without signalling a running service', async () => {
    const { home, conclaveHome } = await sandbox()
    const recorded = recordingRun()
    const options = fileOptions('linux', home, conclaveHome, { systemd: true, run: recorded.run })
    const target = targetOf(autostartPlan(options))
    await enableAutostart(options)
    recorded.calls.length = 0
    const status = await disableAutostart(options)
    expect(status.enabled).toBe(false)
    expect(existsSync(target)).toBe(false)
    const invoked = recorded.calls.map((argv) => argv.join(' '))
    expect(invoked).toEqual(expect.arrayContaining([expect.stringContaining('systemctl --user disable')]))
    expect(invoked.some((line) => /--now|\bkill\b|\bstop\b|\bbootout\b|\bterminate\b/.test(line))).toBe(false)
  })

  it('removes only the plist on macOS and never calls launchctl bootout', async () => {
    const { home, conclaveHome } = await sandbox()
    const recorded = recordingRun()
    const options = fileOptions('darwin', home, conclaveHome, { run: recorded.run })
    const target = targetOf(autostartPlan(options))
    await enableAutostart(options)
    expect(existsSync(target)).toBe(true)
    recorded.calls.length = 0
    const status = await disableAutostart(options)
    expect(status.enabled).toBe(false)
    expect(existsSync(target)).toBe(false)
    expect(recorded.calls).toEqual([])
    expect(status.note).toContain('keeps running')
  })

  it('registers and removes a Windows Run value plus its managed env file', async () => {
    const { home, conclaveHome } = await sandbox()
    const registry = inMemoryRegistry()
    const options = planOptions('win32', {
      home,
      conclaveHome,
      env: { Path: '/usr/local/bin:/usr/bin' },
      run: registry.run
    })
    const plan = autostartPlan(options)
    const envFile = plan.envFile
    if (!envFile) throw new Error('expected an env file')
    const enabled = await enableAutostart(options)
    expect(enabled.enabled).toBe(true)
    expect(enabled.managed).toBe(true)
    expect(registry.value()).toContain('/opt/conclave/bin/conclave.mjs')
    expect(await readFile(envFile.path, 'utf8')).toContain(AUTOSTART_MARKER)
    const disabled = await disableAutostart(options)
    expect(disabled.enabled).toBe(false)
    expect(registry.value()).toBeUndefined()
    expect(existsSync(envFile.path)).toBe(false)
  })

  it('refuses an env file written by hand on Windows', async () => {
    const { home, conclaveHome } = await sandbox()
    const registry = inMemoryRegistry()
    const options = planOptions('win32', { home, conclaveHome, env: { Path: '/usr/bin' }, run: registry.run })
    const plan = autostartPlan(options)
    const envFile = plan.envFile
    if (!envFile) throw new Error('expected an env file')
    await mkdir(path.dirname(envFile.path), { recursive: true })
    await writeFile(envFile.path, 'CONCLAVE_HOME=/somewhere/else\n')
    await expect(enableAutostart(options)).rejects.toThrow(AutostartConflict)
    expect(await readFile(envFile.path, 'utf8')).toBe('CONCLAVE_HOME=/somewhere/else\n')
  })

  it('detects systemd only when the user manager answers', async () => {
    expect(await detectSystemd(async () => ({ code: 0 }))).toBe(true)
    expect(await detectSystemd(async () => ({ code: 1 }))).toBe(false)
    expect(await detectSystemd(async () => ({ code: 1, missing: true }))).toBe(false)
  })
})

describe('CLI in a temporary HOME', () => {
  function runCli(env: NodeJS.ProcessEnv, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      execFile(
        process.execPath,
        ['--import', 'tsx', path.join(ROOT, 'bin', 'conclave.mjs'), 'node', 'autostart', ...args],
        { cwd: ROOT, env, timeout: 60_000 },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1
          resolve({ code, stdout, stderr })
        }
      )
    })
  }

  it('runs enable, status and disable end to end with an isolated HOME', async () => {
    if (process.platform !== 'darwin' && process.platform !== 'linux') return
    const { root, home, conclaveHome } = await sandbox()
    const fakeBin = path.join(root, 'fake-bin')
    await mkdir(fakeBin)
    const fake = path.join(fakeBin, process.platform === 'darwin' ? 'launchctl' : 'systemctl')
    await writeFile(fake, '#!/bin/sh\nexit 0\n')
    await chmod(fake, 0o755)
    const env = {
      ...process.env,
      HOME: home,
      CONCLAVE_HOME: conclaveHome,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}`
    }

    const initial = await runCli(env, ['status', '--json'])
    expect(initial.code).toBe(0)
    const before = JSON.parse(initial.stdout)
    expect(before).toMatchObject({ enabled: false, managed: false })
    expect(before.kind).toBe(process.platform === 'darwin' ? 'launchd' : 'systemd')
    const target = before.path
    expect(typeof target).toBe('string')
    expect(existsSync(target)).toBe(false)

    const first = await runCli(env, ['enable', '--json'])
    expect(first.code).toBe(0)
    expect(JSON.parse(first.stdout)).toMatchObject({ enabled: true, managed: true })
    expect(existsSync(target)).toBe(true)
    const content = await readFile(target, 'utf8')
    expect(content).toContain(AUTOSTART_MARKER)
    expect(content).toContain(conclaveHome)

    const repeat = await runCli(env, ['enable', '--json'])
    expect(repeat.code).toBe(0)
    expect(JSON.parse(repeat.stdout).enabled).toBe(true)
    expect(await readFile(target, 'utf8')).toBe(content)

    const disabled = await runCli(env, ['disable', '--json'])
    expect(disabled.code).toBe(0)
    expect(JSON.parse(disabled.stdout).enabled).toBe(false)
    expect(existsSync(target)).toBe(false)

    await writeFile(target, 'hand-written\n')
    const refused = await runCli(env, ['enable'])
    expect(refused.code).not.toBe(0)
    expect(refused.stderr).toContain(target)
    const refusedDisable = await runCli(env, ['disable'])
    expect(refusedDisable.code).not.toBe(0)
    expect(refusedDisable.stderr).toContain(target)
    const status = await runCli(env, ['status', '--json'])
    expect(status.code).toBe(0)
    expect(JSON.parse(status.stdout)).toMatchObject({ enabled: false, managed: false })
    expect(await readFile(target, 'utf8')).toBe('hand-written\n')
  })

  it('prints a dry run without creating the entry', async () => {
    if (process.platform !== 'darwin' && process.platform !== 'linux') return
    const { root, home, conclaveHome } = await sandbox()
    const fakeBin = path.join(root, 'fake-bin')
    await mkdir(fakeBin)
    const fake = path.join(fakeBin, process.platform === 'darwin' ? 'launchctl' : 'systemctl')
    await writeFile(fake, '#!/bin/sh\nexit 0\n')
    await chmod(fake, 0o755)
    const env = {
      ...process.env,
      HOME: home,
      CONCLAVE_HOME: conclaveHome,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}`
    }
    const dry = await runCli(env, ['enable', '--dry-run'])
    expect(dry.code).toBe(0)
    expect(dry.stdout).toContain(AUTOSTART_MARKER)
    expect(dry.stdout).toContain('enabled: no')
    const status = await runCli(env, ['status', '--json'])
    expect(JSON.parse(status.stdout).enabled).toBe(false)
  })
})
