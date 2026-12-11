import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import semver from 'semver'
import type { AgentCliInstallation, ChatCatalog, ChatModel } from '@conclave/protocol'
import { runtimeProcessEnv } from '../../runtime-path'
import { Rejection } from '../../rejection'
import type { AgentDetection } from '../agent-adapter'

const execute = promisify(execFile)
const MIN_VERSION = '0.1.3'
export const FREEHAND_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const

async function freehandOnPath(pathEnv?: string, platform = process.platform): Promise<string | null> {
  const { findOnPath } = await import('../../environment-check')
  return findOnPath('freehand', pathEnv, platform)
}

async function freehandVersion(command: string): Promise<string | null> {
  const result = await execute(command, ['--version'], { env: await runtimeProcessEnv(), timeout: 5_000, windowsHide: true }).catch(() => null)
  const version = /^freehand\s+(\S+)/im.exec(result ? `${result.stdout}\n${result.stderr}` : '')?.[1]
  return version ? semver.valid(version) : null
}

async function signedIn(command: string): Promise<boolean> {
  const args = { env: await runtimeProcessEnv(), timeout: 5_000, windowsHide: true }
  const output = await execute(command, ['status'], args).then(({ stdout }) => stdout, () => '')
  return /^Signed in with ChatGPT as |^API key [\w.-]+: (?:saved|environment)\s*$|^GitHub Copilot: configured/m.test(output)
}

export async function freehandSignedIn(): Promise<boolean> {
  const command = await freehandOnPath()
  return command !== null && await signedIn(command)
}

export async function detectFreehand(pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection> {
  const path = await freehandOnPath(pathEnv, platform)
  if (!path) return { status: 'missing', version: null, path: null, signedIn: null }
  const version = await freehandVersion(path)
  if (!version || semver.lt(version, MIN_VERSION)) return { status: 'unknown', version, path, signedIn: null, problem: version ? 'incompatible-version' : 'probe-failed' }
  return { status: 'ok', version, path, signedIn: await signedIn(path) }
}

export async function requireFreehand(): Promise<string> {
  const command = await freehandOnPath()
  if (!command) throw new Rejection('freehand-cli-missing', '未找到 Freehand，请安装后重新检测')
  const version = await freehandVersion(command)
  if (!version || semver.lt(version, MIN_VERSION)) throw new Rejection('freehand-upgrade-required', `请检查 Freehand 安装，Conclave 需要 ${MIN_VERSION} 以上版本`)
  return command
}

export function freehandModel(id: string, label = id): ChatModel {
  return { id, label, description: null, efforts: [...FREEHAND_EFFORTS], isDefault: false }
}

export function parseFreehandModels(output: string): ChatModel[] {
  const models = new Map<string, ChatModel>()
  for (const line of output.split(/\r?\n/)) {
    const match = /^([\w][\w.:/@-]*)(?:\s+\((.+)\))?$/.exec(line.trim())
    const id = match?.[1]
    if (id && !models.has(id)) models.set(id, freehandModel(id, match[2]))
  }
  return [...models.values()]
}

export async function freehandCatalog(cwd: string): Promise<ChatCatalog | null> {
  const command = await requireFreehand()
  const result = await execute(command, ['models'], { cwd, env: await runtimeProcessEnv(), timeout: 15_000, maxBuffer: 512 * 1024, windowsHide: true }).catch(() => null)
  return { models: result ? parseFreehandModels(result.stdout) : [] }
}

export function freehandInstallation(platform: NodeJS.Platform): AgentCliInstallation {
  return { agent: 'freehand', shell: platform === 'win32' ? 'powershell' : 'bash', command: 'uv tool install freehand-ai' }
}
