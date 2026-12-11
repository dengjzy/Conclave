import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as runtimePath from '../../runtime-path'
import {
  antigravityCatalogLaunch,
  antigravityCliAuthStateFile,
  antigravityCliTokenFile,
  antigravityHomeSignedIn,
  antigravityInstallation,
  antigravitySignedIn,
  decodeGoKeyringSecret,
  detectAntigravity,
  extractOAuthClientsFromBinary,
  isSystemDefaultGeminiHome,
  readAntigravityKeyringToken,
  requireAntigravity
} from './antigravity-runtime'

const roots: string[] = []
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))) })
async function home() {
  const root = await mkdtemp(path.join(tmpdir(), 'conclave-antigravity-'))
  roots.push(root)
  return root
}

async function writeFakeAgy(dir: string, versionOutput: string, helpOutput: string, acpHelp = ''): Promise<string> {
  if (process.platform === 'win32') {
    const file = path.join(dir, 'agy.cmd')
    const versionCmd = versionOutput ? `echo ${versionOutput}` : 'rem'
    const helpCmd = helpOutput ? `echo ${helpOutput}` : 'rem'
    const acpHelpCmd = acpHelp ? `echo ${acpHelp}` : 'rem'
    await writeFile(file, `@echo off\r\nif "%~1"=="--version" (${versionCmd})\r\nif "%~1"=="--help" (${helpCmd})\r\nif "%~1"=="acp" (\r\necho probe>>"%~dp0acp-probes"\r\n${acpHelpCmd}\r\n)\r\n`)
    return file
  }
  const file = path.join(dir, 'agy')
  await writeFile(
    file,
    `#!/bin/sh\nif [ "$1" = "--help" ]; then\n  printf '%b' "${helpOutput}"\nelif [ "$1" = "--version" ]; then\n  printf '%b' "${versionOutput}"\nelif [ "$1 $2" = "acp --help" ]; then\n  echo probe >> "${dir}/acp-probes"\n  printf '%b' "${acpHelp}"\nfi\n`
  )
  await chmod(file, 0o755)
  return file
}

describe('Antigravity runtime', () => {
  it('extracts OAuth clients from adjacent Go constants and tries all standard-length secrets first', () => {
    const ids = ['1234567890', '23456789012', '345678901234567'].map((project) =>
      `${project}-${'a'.repeat(32)}.apps.googleusercontent.com`)
    const standard = ['aB-_', '0deF', '7ghI'].map((chunk) => `GOCSPX-${chunk.repeat(7)}`)
    const raw = [
      `prefix${ids.join('next')}${ids[0]}suffix`,
      `d${standard[0]}http:t${standard[1]}false v${standard[2]}anotherGoConstant`
    ].join(' ')

    const pairs = extractOAuthClientsFromBinary(raw)
    expect(pairs.slice(0, ids.length * standard.length).every(({ clientSecret }) => clientSecret.length === 35)).toBe(true)
    expect([...new Set(pairs.map(({ clientId }) => clientId))]).toEqual(ids)
    for (const id of ids) {
      expect(pairs.filter(({ clientId }) => clientId === id).map(({ clientSecret }) => clientSecret))
        .toEqual([...standard, `${standard[0]}http`, `${standard[1]}false`])
    }
  })

  it('preserves distinct nonstandard secrets in delimited fixtures and rejects overlong project numbers', () => {
    const project = '123456789012345'
    const id = `${project}-${'b'.repeat(20)}.apps.googleusercontent.com`
    const short = `GOCSPX-${'a'.repeat(20)}`
    const standard = `GOCSPX-${'z'.repeat(28)}`
    const long = `${standard}${'b'.repeat(12)}`
    const raw = `"${id}" ${short} "${long}" "${standard}" ${short}`
    expect(extractOAuthClientsFromBinary(raw)).toEqual([standard, short, long].map((clientSecret) => ({
      clientId: id, clientSecret
    })))
    expect(extractOAuthClientsFromBinary(`9${id} ${standard}`)).toEqual([])
  })

  it('offers the official agy CLI installer on macOS, Linux, and Windows', () => {
    expect(antigravityInstallation('darwin')).toEqual({
      agent: 'antigravity',
      shell: 'bash',
      command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash'
    })
    expect(antigravityInstallation('linux')).toEqual({
      agent: 'antigravity',
      shell: 'bash',
      command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash'
    })
    expect(antigravityInstallation('win32')).toEqual({
      agent: 'antigravity',
      shell: 'powershell',
      command: 'irm https://antigravity.google/cli/install.ps1 | iex'
    })
    expect(antigravityInstallation('freebsd')).toBeNull()
  })

  it('reports missing when agy is absent or does not advertise the acp subcommand', async () => {
    const root = await home()
    const host = { platform: process.platform, arch: process.arch, home: root, pathEnv: root }
    expect(await detectAntigravity('', process.platform, host)).toEqual({ status: 'missing', version: null, path: null, signedIn: null })
    await expect(requireAntigravity(host)).rejects.toThrow(/未安装/)

    await writeFakeAgy(root, '', '')
    expect(await detectAntigravity(root, process.platform, host)).toEqual({ status: 'missing', version: null, path: null, signedIn: null })
    await expect(requireAntigravity(host)).rejects.toThrow(/未安装/)
  })

  it('flags agy versions older than 1.5.0 as incompatible', async () => {
    const root = await home()
    const cli = await writeFakeAgy(root, 'agy version 1.4.1', '')
    const host = { platform: process.platform, arch: process.arch, home: root, pathEnv: root }
    expect(await detectAntigravity(root, process.platform, host)).toEqual({
      status: 'unknown',
      version: '1.4.1',
      path: cli,
      signedIn: null,
      problem: 'incompatible-version'
    })
    await expect(requireAntigravity(host)).rejects.toMatchObject({ reason: 'antigravity-incompatible' })
  })

  it('detects and requires agy CLI (>= 1.5.0) supporting acp', async () => {
    const root = await home()
    const cli = await writeFakeAgy(
      root,
      'agy version 1.5.6\\n',
      process.platform === 'win32' ? '  acp         Run the Agent Client Protocol server' : 'Available Commands:\\n  acp         Run the Agent Client Protocol server\\n  update      Update agy\\n'
    )
    const host = { platform: process.platform, arch: process.arch, home: root, pathEnv: root }
    expect(await detectAntigravity(root, process.platform, host)).toMatchObject({ status: 'ok', version: '1.5.6', path: cli })
    expect(await requireAntigravity(host)).toBe(cli)
  })

  it('reads sign-in state from antigravity-cli token and default auth-state files', async () => {
    const gemini = await home()
    const file = antigravityCliTokenFile(gemini)
    expect(await antigravitySignedIn(file)).toBe(false)
    expect(await antigravityHomeSignedIn(gemini)).toBe(false)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, '{}')
    expect(await antigravitySignedIn(file)).toBe(true)
    expect(await antigravityHomeSignedIn(gemini)).toBe(true)

    const authState = antigravityCliAuthStateFile(path.join(gemini, 'other'))
    expect(await antigravityHomeSignedIn(path.dirname(path.dirname(authState)))).toBe(false)
  })

  it.each([false, true])('shares the ACP flag probe across concurrent launches and detection (flag supported=%s)', async (supported) => {
    const root = await home()
    const file = await writeFakeAgy(root, supported ? 'agy 1.5.6' : 'agy 1.5.0', '  acp   Start ACP', supported ? '  --include-default-customizations  Include defaults' : '  --stdio')
    const host = { platform: process.platform, arch: process.arch, home: root, pathEnv: root }
    const [catalog, detection, required] = await Promise.all([antigravityCatalogLaunch(host), detectAntigravity(root, host.platform, host), requireAntigravity(host)])
    expect(catalog).toEqual({ command: file, args: supported ? ['--include-default-customizations=false'] : [] })
    expect(detection.path).toBe(file)
    expect(required).toBe(file)
    expect(await antigravityCatalogLaunch(host)).toEqual(catalog)
    expect((await readFile(path.join(root, 'acp-probes'), 'utf8')).trim().split(/\r?\n/)).toEqual(['probe'])
  })

  it('uses the environment detector PATH for launches and honors an explicitly isolated host', async () => {
    const root = await home()
    const file = await writeFakeAgy(root, 'agy 1.5.0', '  acp   Start ACP')
    const augmented = vi.spyOn(runtimePath, 'resolveAugmentedRuntimePath').mockResolvedValue({ [runtimePath.pathEnvKey(process.env)]: root })
    await expect(requireAntigravity({ platform: process.platform, arch: process.arch, home: root })).rejects.toMatchObject({ reason: 'antigravity-missing' })
    expect(augmented).not.toHaveBeenCalled()
    expect(await requireAntigravity()).toBe(file)
    expect(augmented).toHaveBeenCalledOnce()
  })

  it('decodes go-keyring secrets and reads default-home credentials on macOS and Linux keyrings', async () => {
    const payload = '{"token":{"refresh_token":"rt"}}'
    expect(decodeGoKeyringSecret(`  ${payload}\n`)).toBe(payload)
    expect(decodeGoKeyringSecret(`go-keyring-base64:${Buffer.from(payload, 'utf8').toString('base64')}`)).toBe(payload)

    const darwinCalls: { file: string; args: readonly string[] }[] = []
    expect(await readAntigravityKeyringToken('darwin', async (file, args) => {
      darwinCalls.push({ file, args })
      return `go-keyring-base64:${Buffer.from(payload, 'utf8').toString('base64')}`
    })).toBe(payload)
    expect(darwinCalls).toEqual([{ file: 'security', args: ['find-generic-password', '-s', 'gemini', '-a', 'antigravity', '-w'] }])

    const linuxCalls: { file: string; args: readonly string[] }[] = []
    expect(await readAntigravityKeyringToken('linux', async (file, args) => {
      linuxCalls.push({ file, args })
      return payload
    })).toBe(payload)
    expect(linuxCalls).toEqual([{ file: 'secret-tool', args: ['lookup', 'service', 'gemini', 'username', 'antigravity'] }])

    expect(await readAntigravityKeyringToken('win32', async () => payload)).toBeNull()
    expect(await readAntigravityKeyringToken('linux', async () => { throw new Error('missing') })).toBeNull()

    expect(isSystemDefaultGeminiHome(undefined, {}, '/home/alice')).toBe(true)
    expect(isSystemDefaultGeminiHome('/home/alice/.gemini', {}, '/home/alice')).toBe(true)
    expect(isSystemDefaultGeminiHome('/tmp/isolated-account', {}, '/home/alice')).toBe(false)
    expect(isSystemDefaultGeminiHome(undefined, { GEMINI_HOME: '/tmp/test-gemini' }, '/home/alice')).toBe(false)
  })
})
