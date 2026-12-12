import type { AgentKind } from './agent'

export type AgentProtocolFamily = 'acp' | 'app-server' | 'stream-json' | 'rpc' | 'stdio-json'
export type AgentCompatEntry = { protocolFamily: AgentProtocolFamily; verifiedVersion: string; minVersion?: string }

export const AGENT_COMPAT_BASELINE: Record<AgentKind, AgentCompatEntry> = {
  claude: { protocolFamily: 'stream-json', verifiedVersion: '2.1.288' },
  codex: { protocolFamily: 'app-server', verifiedVersion: '0.177.3' },
  cursor: { protocolFamily: 'acp', verifiedVersion: '2026.10.01', minVersion: '2026.10.01' },
  opencode: { protocolFamily: 'acp', verifiedVersion: '2.0.29', minVersion: '2.0.0' },
  pi: { protocolFamily: 'rpc', verifiedVersion: '1.8.0', minVersion: '0.99.0' },
  dsh: { protocolFamily: 'acp', verifiedVersion: '0.2.1-rc.2', minVersion: '0.2.1-rc.2' },
  antigravity: { protocolFamily: 'acp', verifiedVersion: '1.5.25', minVersion: '1.5.0' },
  zcode: { protocolFamily: 'app-server', verifiedVersion: '3.16.2-38' },
  kimi: { protocolFamily: 'acp', verifiedVersion: '2.3.2', minVersion: '2.3.2' },
  gemini: { protocolFamily: 'acp', verifiedVersion: '0.66.0', minVersion: '0.66.0' },
  grok: { protocolFamily: 'acp', verifiedVersion: '1.0.70', minVersion: '1.0.70' },
  omp: { protocolFamily: 'acp', verifiedVersion: '18.18.8', minVersion: '18.18.8' },
  freehand: { protocolFamily: 'stdio-json', verifiedVersion: '0.1.3', minVersion: '0.1.3' }
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i
const DATE_VERSION = /^v?(\d{4}\.(?:0[1-9]|1[0-2])\.(?:0[1-9]|[12]\d|3[01]))(?=$|[-+])/i
const PADDED_NUMBER = /^0\d+$/
const NUMBER = /^\d+$/

export function parseVersionTuple(value: string | null | undefined): [number, number, number, string] | null {
  const text = value?.trim()
  if (!text) return null
  const match = VERSION.exec(text)
  if (!match) return null
  const [, major, minor, patch, prerelease = ''] = match
  if (!major || !minor || !patch) return null
  const components = [major, minor, patch]
  // Cursor releases use zero-padded dates for their version numbers.
  if (!DATE_VERSION.test(text) && components.some((component) => PADDED_NUMBER.test(component))) return null
  if (prerelease.split('.').some((identifier) => PADDED_NUMBER.test(identifier))) return null
  const numbers: [number, number, number] = [Number(major), Number(minor), Number(patch)]
  return numbers.every(Number.isSafeInteger) ? [...numbers, prerelease] : null
}

function compare<T extends number | string>(a: T, b: T): -1 | 0 | 1 {
  return a === b ? 0 : a < b ? -1 : 1
}

function comparePrerelease(a: string, b: string): -1 | 0 | 1 {
  if (a === b) return 0
  if (!a || !b) return a ? -1 : 1
  const left = a.split('.')
  const right = b.split('.')
  for (const [index, leftId] of left.entries()) {
    const rightId = right[index]
    if (rightId === undefined) return 1
    if (leftId === rightId) continue
    const leftNumeric = NUMBER.test(leftId)
    const rightNumeric = NUMBER.test(rightId)
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    return (leftNumeric ? compare(leftId.length, rightId.length) : 0) || compare(leftId, rightId)
  }
  return compare(left.length, right.length)
}

export function compareAgentVersion(a: string, b: string): -1 | 0 | 1 | null {
  const left = parseVersionTuple(a)
  const right = parseVersionTuple(b)
  if (!left || !right) return null
  return compare(left[0], right[0]) || compare(left[1], right[1]) || compare(left[2], right[2]) || comparePrerelease(left[3], right[3])
}

export type AgentVersionDrift = 'verified' | 'newer-unverified' | 'older' | 'unknown'

// Calendar-versioned baselines compare release dates independent of their build suffix.
function compareDriftVersion(installed: string, baseline: string): -1 | 0 | 1 | null {
  const date = DATE_VERSION.exec(baseline)?.[1]
  const installedDate = date ? DATE_VERSION.exec(installed.trim())?.[1] : undefined
  return compareAgentVersion(installedDate ?? installed, date ?? baseline)
}

export function agentVersionDrift(agent: AgentKind, installedVersion: string | null | undefined, baseline = AGENT_COMPAT_BASELINE[agent]): AgentCompatEntry & { state: AgentVersionDrift } {
  if (!installedVersion || !parseVersionTuple(installedVersion)) return { ...baseline, state: 'unknown' }
  const minimum = baseline.minVersion ? compareDriftVersion(installedVersion, baseline.minVersion) : null
  if (minimum === -1) return { ...baseline, state: 'older' }
  const verified = compareDriftVersion(installedVersion, baseline.verifiedVersion)
  return { ...baseline, state: verified === 1 ? 'newer-unverified' : 'verified' }
}

const BEARER = /\b(Bearer(?:\s|\\[trn]|\\u00(?:09|0a|0d|20))+)[A-Za-z0-9._~+/-]+=*/gi
const API_KEY = /\b(?:sk-[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|AIza[A-Za-z0-9_-]+|xox[baprs]-[A-Za-z0-9-]+)/g
const QUERY_TOKEN = /((?:[?&]|\\u00(?:26|3f))token=)[^\s&#"'<>\\]+/gi

export function sanitizeWireLogText(text: string, homeDir?: string): string {
  if (homeDir) {
    const jsonHome = JSON.stringify(homeDir).slice(1, -1)
    text = text.replaceAll(jsonHome, '~').replaceAll(homeDir, '~')
  }
  return text.replace(BEARER, '$1[REDACTED]').replace(API_KEY, '[REDACTED]').replace(QUERY_TOKEN, '$1[REDACTED]')
}
