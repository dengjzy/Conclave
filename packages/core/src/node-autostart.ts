import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAugmentedPath, pathEnvKey } from './runtime-path'

export const AUTOSTART_MARKER = 'com.conclave.node.managed'
const LABEL_PREFIX = 'com.conclave.node.'
const UNIT_PREFIX = 'conclave-node-'
const REGISTRY_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const REGISTRY_VALUE_PREFIX = 'ConclaveNode'
const WINDOWS_PATH_KEY = 'CONCLAVE_AUTOSTART_PATH'

export type AutostartKind = 'launchd' | 'systemd' | 'xdg' | 'registry' | 'unsupported'

export type AutostartStatus = {
  enabled: boolean
  kind: AutostartKind
  path?: string
  managed?: boolean
  command?: string[]
  note?: string
}

export type AutostartEnableResult = AutostartStatus & { content?: string }

export type CommandResult = {
  code: number
  stdout?: string
  stderr?: string
  // ENOENT is different from a command that ran and refused.
  missing?: boolean
}

export type AutostartRun = (argv: readonly string[]) => Promise<CommandResult>

export type AutostartFiles = {
  isDirectory(dir: string): boolean
  entries(dir: string): string[]
  read(file: string): string | undefined
}

export type AutostartOptions = {
  platform: NodeJS.Platform
  home: string
  conclaveHome: string
  env?: NodeJS.ProcessEnv
  execPath?: string
  cliPath?: string
  configHome?: string
  // The caller decides whether `systemctl --user` can answer.
  systemd?: boolean
  extraPathDirs?: readonly string[]
  loginShellPath?: readonly string[]
  files?: AutostartFiles
  run?: AutostartRun
  uid?: number
  user?: string
}

export type AutostartPlan = {
  kind: AutostartKind
  id: string
  label: string
  path: string | null
  valueName?: string
  command: string[]
  environment: Record<string, string>
  content: string | null
  envFile?: { path: string; content: string }
  note?: string
}

export class AutostartConflict extends Error {
  readonly target: string

  constructor(target: string) {
    super(`${target} exists and is not managed by Conclave autostart. Move it aside or remove it yourself; this command never overwrites a file it did not write.`)
    this.name = 'AutostartConflict'
    this.target = target
  }
}

export function isManagedAutostart(text: string): boolean {
  return text.includes(AUTOSTART_MARKER)
}

// A demo instance must not replace the default instance, so the name carries the home hash.
export function autostartId(conclaveHome: string, platform: NodeJS.Platform = process.platform): string {
  const paths = platform === 'win32' ? path.win32 : path.posix
  const normalized = paths.resolve(conclaveHome).replace(/[\\/]+$/, '')
  return createHash('sha256').update(platform === 'win32' ? normalized.toLowerCase() : normalized).digest('hex').slice(0, 8)
}

export function autostartConfigHome(options: AutostartOptions): string {
  if (options.configHome) return options.configHome
  const configured = options.env?.XDG_CONFIG_HOME
  return configured && path.isAbsolute(configured) ? configured : path.join(options.home, '.config')
}

function executable(options: AutostartOptions): string {
  return options.execPath ?? process.execPath
}

function cliEntry(options: AutostartOptions): string {
  return options.cliPath ?? fileURLToPath(new URL('../../../bin/conclave.mjs', import.meta.url))
}

export function autostartCommand(options: AutostartOptions): string[] {
  return [executable(options), cliEntry(options), 'start']
}

export function autostartEnvironment(options: AutostartOptions): Record<string, string> {
  const env = options.env ?? process.env
  const key = pathEnvKey(env, options.platform)
  const searchPath = buildAugmentedPath({
    platform: options.platform,
    home: options.home,
    env,
    basePath: env[key] ?? '',
    extraDirs: options.extraPathDirs ?? [],
    execPath: executable(options),
    loginShellPath: options.loginShellPath ?? [],
    files: options.files
  })
  return { CONCLAVE_HOME: options.conclaveHome, PATH: searchPath }
}

function xmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function launchAgentPlist(input: { label: string; command: readonly string[]; environment: Record<string, string> }): string {
  const args = input.command.map((arg) => `      <string>${xmlText(arg)}</string>`).join('\n')
  const environment = Object.entries(input.environment)
    .map(([key, value]) => `      <key>${xmlText(key)}</key>\n      <string>${xmlText(value)}</string>`)
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Managed by Conclave autostart (${AUTOSTART_MARKER}) -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlText(input.label)}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${environment}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
</dict>
</plist>
`
}

function systemdValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')
}

function systemdArgument(value: string): string {
  return `"${systemdValue(value)}"`
}

export function systemdUnit(input: { description: string; command: readonly string[]; environment: Record<string, string> }): string {
  const environment = Object.entries(input.environment)
    .map(([key, value]) => `Environment="${systemdValue(key)}=${systemdValue(value)}"`)
    .join('\n')
  return `# Managed by Conclave autostart (${AUTOSTART_MARKER})
[Unit]
Description=${input.description}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
${environment}
ExecStart=${input.command.map(systemdArgument).join(' ')}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`
}

function desktopArgument(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/`/g, '\\`').replace(/\$/g, '\\$')
  return `"${escaped}"`
}

export function xdgDesktopEntry(input: { name: string; comment: string; command: readonly string[] }): string {
  return `# Managed by Conclave autostart (${AUTOSTART_MARKER})
[Desktop Entry]
Type=Application
Name=${input.name}
Comment=${input.comment}
Exec=${input.command.map(desktopArgument).join(' ')}
Terminal=false
X-GNOME-Autostart-enabled=true
`
}

export function windowsEnvFile(environment: Record<string, string>): string {
  const lines = Object.entries(environment).map(([key, value]) => `${key === 'PATH' ? WINDOWS_PATH_KEY : key}=${value}`)
  return `# Managed by Conclave autostart (${AUTOSTART_MARKER})\n${lines.join('\n')}\n`
}

export function windowsCommandLine(argv: readonly string[]): string {
  return argv.map((arg) => `"${arg.replace(/"/g, '\\"')}"`).join(' ')
}

export function autostartPlan(options: AutostartOptions): AutostartPlan {
  const id = autostartId(options.conclaveHome, options.platform)
  const label = `${LABEL_PREFIX}${id}`
  const environment = autostartEnvironment(options)
  const command = autostartCommand(options)

  if (options.platform === 'darwin') {
    return {
      kind: 'launchd', id, label, command, environment,
      path: path.join(options.home, 'Library', 'LaunchAgents', `${label}.plist`),
      content: launchAgentPlist({ label, command, environment })
    }
  }

  if (options.platform === 'win32') {
    const valueName = `${REGISTRY_VALUE_PREFIX}${id}`
    const envFile = path.join(options.conclaveHome, 'autostart.env')
    return {
      kind: 'registry', id, label, valueName, environment,
      path: `${REGISTRY_KEY}\\${valueName}`,
      command: [executable(options), `--env-file=${envFile}`, cliEntry(options), 'start'],
      content: null,
      envFile: { path: envFile, content: windowsEnvFile(environment) }
    }
  }

  if (options.platform !== 'linux') {
    return {
      kind: 'unsupported', id, label, command, environment, path: null, content: null,
      note: `Autostart is not supported on ${options.platform}.`
    }
  }

  const configHome = autostartConfigHome(options)
  if (options.systemd) {
    return {
      kind: 'systemd', id, label, command, environment,
      path: path.join(configHome, 'systemd', 'user', `${UNIT_PREFIX}${id}.service`),
      content: systemdUnit({ description: `Conclave Node (${label})`, command, environment })
    }
  }

  return {
    kind: 'xdg', id, label, command, environment,
    path: path.join(configHome, 'autostart', `${UNIT_PREFIX}${id}.desktop`),
    content: xdgDesktopEntry({ name: 'Conclave Node', comment: `Start Conclave for ${options.conclaveHome}`, command }),
    note: 'systemd --user is unavailable; using XDG autostart.'
  }
}

function readIfExists(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

function assertNotConflicting(target: string): void {
  const text = readIfExists(target)
  if (text !== undefined && !isManagedAutostart(text)) throw new AutostartConflict(target)
}

function failureDetail(result: CommandResult): string {
  return (result.stderr ?? result.stdout ?? '').trim().split(/\r?\n/)[0] ?? ''
}

function actionFailure(action: string, result: CommandResult): string {
  const detail = failureDetail(result)
  return `${action} failed${detail ? `: ${detail}` : ''}.`
}

async function registryInstalled(options: AutostartOptions, plan: AutostartPlan): Promise<boolean> {
  if (!options.run || !plan.valueName) return false
  const result = await options.run(['reg', 'query', REGISTRY_KEY, '/v', plan.valueName])
  return result.code === 0 && result.missing !== true
}

export async function autostartStatus(options: AutostartOptions): Promise<AutostartStatus> {
  const plan = autostartPlan(options)
  if (plan.kind === 'unsupported' || plan.path === null) {
    return { enabled: false, kind: plan.kind, ...(plan.note ? { note: plan.note } : {}) }
  }
  const path_ = plan.path
  if (plan.kind === 'registry') {
    const installed = await registryInstalled(options, plan)
    return { enabled: installed, kind: plan.kind, path: path_, managed: installed, command: plan.command }
  }
  const text = readIfExists(path_)
  if (text === undefined) {
    return { enabled: false, kind: plan.kind, path: path_, managed: false, command: plan.command, ...(plan.note ? { note: plan.note } : {}) }
  }
  const managed = isManagedAutostart(text)
  if (!managed) {
    return { enabled: false, kind: plan.kind, path: path_, managed: false, command: plan.command, note: `${path_} exists and is not managed by Conclave.` }
  }
  return { enabled: true, kind: plan.kind, path: path_, managed: true, command: plan.command, ...(plan.note ? { note: plan.note } : {}) }
}

async function loadLaunchAgent(options: AutostartOptions, plan: AutostartPlan): Promise<AutostartEnableResult> {
  if (!options.run || plan.path === null) return await autostartStatus(options)
  const uid = options.uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined)
  if (uid === undefined) return await autostartStatus(options)
  const printed = await options.run(['launchctl', 'print', `gui/${uid}/${plan.label}`])
  if (printed.code === 0) return await autostartStatus(options)
  const loaded = await options.run(['launchctl', 'bootstrap', `gui/${uid}`, plan.path])
  if (loaded.code === 0) return await autostartStatus(options)
  return { ...(await autostartStatus(options)), note: `${actionFailure('launchctl bootstrap', loaded)} The entry starts at next login.` }
}

async function loadSystemdUnit(options: AutostartOptions, plan: AutostartPlan): Promise<AutostartEnableResult> {
  if (!options.run || plan.path === null) return await autostartStatus(options)
  const unit = path.basename(plan.path)
  const reload = await options.run(['systemctl', '--user', 'daemon-reload'])
  if (reload.code !== 0) throw new Error(`${actionFailure('systemctl --user daemon-reload', reload)} The unit is at ${plan.path}.`)
  const enabled = await options.run(['systemctl', '--user', 'enable', unit])
  if (enabled.code !== 0) throw new Error(`${actionFailure('systemctl --user enable', enabled)} The unit is at ${plan.path}.`)
  const status = await autostartStatus(options)
  return options.user
    ? { ...status, note: `Optional: run "loginctl enable-linger ${options.user}" to start the node before you log in.` }
    : status
}

async function enableRegistry(options: AutostartOptions, plan: AutostartPlan, dryRun: boolean): Promise<AutostartEnableResult> {
  if (!options.run || !plan.valueName || plan.path === null) throw new Error('Registry autostart needs a process runner.')
  if (plan.envFile) {
    const existing = readIfExists(plan.envFile.path)
    if (existing !== undefined && !isManagedAutostart(existing)) throw new AutostartConflict(plan.envFile.path)
    if (!dryRun) {
      mkdirSync(path.dirname(plan.envFile.path), { recursive: true })
      writeFileSync(plan.envFile.path, plan.envFile.content)
    }
  }
  if (!dryRun) {
    const added = await options.run(['reg', 'add', REGISTRY_KEY, '/v', plan.valueName, '/t', 'REG_SZ', '/d', windowsCommandLine(plan.command), '/f'])
    if (added.code !== 0) throw new Error(actionFailure('reg add', added))
  }
  const status = await autostartStatus(options)
  return dryRun && plan.envFile ? { ...status, content: plan.envFile.content } : status
}

export async function enableAutostart(options: AutostartOptions, behavior: { dryRun?: boolean } = {}): Promise<AutostartEnableResult> {
  const plan = autostartPlan(options)
  if (plan.kind === 'unsupported' || plan.path === null) throw new Error(plan.note ?? `Autostart is not supported on ${options.platform}.`)
  const target = plan.path
  if (plan.kind === 'registry') return enableRegistry(options, plan, behavior.dryRun === true)
  assertNotConflicting(target)
  if (behavior.dryRun === true) return { ...(await autostartStatus(options)), content: plan.content ?? '' }
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, plan.content ?? '')
  if (plan.kind === 'launchd') return loadLaunchAgent(options, plan)
  if (plan.kind === 'systemd') return loadSystemdUnit(options, plan)
  return await autostartStatus(options)
}

async function disableRegistry(options: AutostartOptions, plan: AutostartPlan): Promise<AutostartStatus> {
  if (!options.run || !plan.valueName) return await autostartStatus(options)
  if (!(await registryInstalled(options, plan))) return await autostartStatus(options)
  const removed = await options.run(['reg', 'delete', REGISTRY_KEY, '/v', plan.valueName, '/f'])
  if (removed.code !== 0) throw new Error(actionFailure('reg delete', removed))
  const envText = plan.envFile ? readIfExists(plan.envFile.path) : undefined
  if (plan.envFile && envText !== undefined && isManagedAutostart(envText)) rmSync(plan.envFile.path, { force: true })
  return await autostartStatus(options)
}

export async function disableAutostart(options: AutostartOptions): Promise<AutostartStatus> {
  const plan = autostartPlan(options)
  if (plan.kind === 'unsupported' || plan.path === null) {
    return { enabled: false, kind: plan.kind, ...(plan.note ? { note: plan.note } : {}) }
  }
  if (plan.kind === 'registry') return disableRegistry(options, plan)
  const target = plan.path
  const text = readIfExists(target)
  if (text === undefined) return await autostartStatus(options)
  if (!isManagedAutostart(text)) throw new AutostartConflict(target)
  // Only the next login is cancelled: no bootout, no `--now`, no signal to a running Core.
  if (plan.kind === 'systemd' && options.run) {
    await options.run(['systemctl', '--user', 'disable', path.basename(target)])
    await options.run(['systemctl', '--user', 'daemon-reload'])
  }
  rmSync(target, { force: true })
  const status = await autostartStatus(options)
  if (plan.kind === 'launchd') {
    return { ...status, note: 'The LaunchAgent file was removed. A loaded instance keeps running until you log out.' }
  }
  return status
}

export async function detectSystemd(run: AutostartRun): Promise<boolean> {
  const result = await run(['systemctl', '--user', 'show-environment'])
  return result.missing !== true && result.code === 0
}
