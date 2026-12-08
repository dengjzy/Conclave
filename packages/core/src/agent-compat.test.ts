import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  AGENT_COMPAT_BASELINE, AGENT_KINDS, AgentKind, agentVersionDrift,
  compareAgentVersion, parseVersionTuple, sanitizeWireLogText, type AgentKind as Kind
} from '@conclave/protocol'
import { inspectDriverFrames } from './wire-drift'
import { adapterOf } from './agents'

const run = promisify(execFile)
const root = fileURLToPath(new URL('../../../', import.meta.url))
const version = z.string().refine(value => parseVersionTuple(value) !== null)
const family = z.enum(['acp', 'app-server', 'stream-json', 'rpc', 'stdio-json'])

describe('agent compatibility baseline', () => {
  it('matches the documented entry for every agent', () => {
    const entry = z.strictObject({ protocolFamily: family, verifiedVersion: version, minVersion: version.optional(), notes: z.string().min(1) })
    const matrix = z.strictObject({ schemaVersion: z.literal(1), agents: z.record(AgentKind, entry) })
      .parse(JSON.parse(readFileSync(new URL('../../../docs/agent-compat-matrix.json', import.meta.url), 'utf8')))
    expect(Object.keys(matrix.agents).sort()).toEqual([...AGENT_KINDS].sort())
    expect(Object.fromEntries(Object.entries(matrix.agents).map(([agent, { notes, ...baseline }]) => [agent, baseline])))
      .toEqual(AGENT_COMPAT_BASELINE)
  })

  it('compares versions, including prereleases and numeric identifiers', () => {
    expect(parseVersionTuple('v1.2.3')).toEqual([1, 2, 3, ''])
    expect(parseVersionTuple('0.2.2-rc.1')).toEqual([0, 2, 2, 'rc.1'])
    expect(parseVersionTuple('19.4.1')).toEqual([19, 4, 1, ''])
    expect(compareAgentVersion('0.2.2-rc.1', '0.2.2')).toBe(-1)
    expect(compareAgentVersion('0.2.2-rc.10', '0.2.2-rc.2')).toBe(1)
    expect(compareAgentVersion('1.0.0-1', '1.0.0-alpha')).toBe(-1)
    expect(compareAgentVersion('v19.4.1+local', '19.4.1')).toBe(0)
    expect(compareAgentVersion('2026.09.30', '2026.10.01')).toBe(-1)
    expect(compareAgentVersion('n/a', '1.0.0')).toBeNull()
  })

  it('reports drift relative to the minimum and verified versions', () => {
    expect(agentVersionDrift('freehand', '0.1.3')).toEqual({ state: 'verified', protocolFamily: 'stdio-json', verifiedVersion: '0.1.3', minVersion: '0.1.3' })
    expect(agentVersionDrift('freehand', '0.1.4-rc.1').state).toBe('newer-unverified')
    expect(agentVersionDrift('freehand', '0.1.3-rc.1').state).toBe('older')
    expect(agentVersionDrift('dsh', '0.2.1-rc.1').state).toBe('older')
    expect(agentVersionDrift('opencode', '2.0.1').state).toBe('verified')
    expect(agentVersionDrift('codex', null).state).toBe('unknown')
    expect(agentVersionDrift('codex', 'latest').state).toBe('unknown')
  })

  it('redacts credential formats and absolute home paths without breaking JSON', () => {
    const secrets = [
      'auth.alpha+1', 'standalone-token', 'sk-example', 'sk-ant-example', 'sk-proj-example',
      'ghp_example', 'gho_example', 'github_pat_example', 'AIzaExample', 'xoxb-example', 'query-secret', 'other-secret'
    ]
    const text = JSON.stringify({
      headers: 'Authorization: Bearer auth.alpha+1',
      message: 'Bearer standalone-token', keys: secrets.slice(2, -2).join(', '),
      urls: 'https://example.test/a?token=query-secret&a=1&token=other-secret#anchor',
      path: '/home/alex/repo'
    })
    const redacted = sanitizeWireLogText(text, '/home/alex')
    for (const secret of secrets) expect(redacted).not.toContain(secret)
    expect(JSON.parse(redacted)).toMatchObject({
      headers: 'Authorization: Bearer [REDACTED]', message: 'Bearer [REDACTED]',
      urls: 'https://example.test/a?token=[REDACTED]&a=1&token=[REDACTED]#anchor', path: '~/repo'
    })
    expect(JSON.parse(sanitizeWireLogText(JSON.stringify('C:\\Users\\alex\\repo'), 'C:\\Users\\alex'))).toBe('~\\repo')
  })
})

const replayCases: Array<{ agent: Kind; before: unknown; unknown: unknown; after: unknown; type: string }> = [
  {
    agent: 'antigravity',
    before: { method: 'session/update', params: { sessionId: 'test', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'O', extra: 1 } } } },
    unknown: { method: 'session/update', params: { sessionId: 'test', update: { sessionUpdate: 'future_update' } } },
    after: { method: 'session/update', params: { sessionId: 'test', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'K' } } } },
    type: 'future_update'
  },
  {
    agent: 'codex',
    before: { method: 'thread/started', params: { thread: { id: 'test', extra: 1 } } },
    unknown: { method: 'future/event' },
    after: { method: 'thread/started', params: { thread: { id: 'test' } } },
    type: 'future/event'
  },
  {
    agent: 'claude', before: { type: 'system', subtype: 'init', session_id: 'test', extra: 1 },
    unknown: { type: 'future_event' }, after: { type: 'system', subtype: 'init', session_id: 'test' }, type: 'future_event'
  },
  {
    agent: 'freehand', before: { type: 'options', model: 'future/model', effort: 'new-effort', extra: 1 },
    unknown: { type: 'future_event' }, after: { type: 'text', delta: 'OK' }, type: 'future_event'
  },
  {
    agent: 'pi', before: { type: 'thinking_level_changed', level: 'custom', extra: 1 },
    unknown: { type: 'future_event' }, after: { type: 'thinking_level_changed', level: 'high' }, type: 'future_event'
  },
  {
    agent: 'zcode', before: { method: 'startup/storageState', params: { phase: 'ready', extra: 1 } },
    unknown: { method: 'future/event' }, after: { method: 'startup/storageState', params: { phase: 'ready' } }, type: 'future/event'
  }
]

const activeTurns: Array<{ agent: Kind; prompt: unknown; finish: unknown }> = [
  { agent: 'antigravity', prompt: { id: 'probe', method: 'session/prompt', params: { sessionId: 'test', prompt: [{ type: 'text', text: 'OK' }] } }, finish: { id: 'probe', result: { stopReason: 'end_turn' } } },
  { agent: 'codex', prompt: { id: 'probe', method: 'turn/start', params: { input: [{ type: 'text', text: 'OK' }] } }, finish: { method: 'turn/completed', params: { turn: { id: 'test', status: 'completed' } } } },
  { agent: 'claude', prompt: { type: 'user', message: { content: 'OK' } }, finish: { type: 'result', subtype: 'success', is_error: false } },
  { agent: 'freehand', prompt: { type: 'prompt', text: 'OK' }, finish: { type: 'result', status: 'done', effort: 'custom' } },
  { agent: 'pi', prompt: { id: 'probe', type: 'prompt', message: 'OK' }, finish: { type: 'agent_settled' } }
]

describe('wire drift replay', () => {
  it.each(replayCases)('classifies $agent frames and keeps replaying after unknown data', ({ agent, before, unknown, after, type }) => {
    const report = inspectDriverFrames(agent, [before, unknown, {}, null, after])
    expect(report).toMatchObject({ agent, totalFrames: 5, recognizedFrames: 2, errors: [] })
    expect(report.unknownFrames.map(frame => frame.index)).toEqual([1, 2, 3])
    expect(report.unknownFrames[0]?.summary).toContain(type)
    expect(report.observedTypes).toContain(type)
  })

  it.each(activeTurns)('keeps an active $agent turn running through an unknown event', ({ agent, prompt, finish }) => {
    const sample = replayCases.find(entry => entry.agent === agent)
    if (!sample) throw new Error(`Missing replay case for ${agent}`)
    const driver = adapterOf(agent).createDriver('stage', { cwd: root, extraDirs: [], resume: null })
    driver.apply({ dir: 'out', at: 1, frame: prompt, ref: 'probe' })
    expect(driver.activity()).toBe('running')
    expect(driver.apply({ dir: 'in', at: 2, frame: sample.unknown })).toBe(false)
    expect(driver.activity()).toBe('running')
    driver.apply({ dir: 'in', at: 3, frame: finish })
    expect(driver.activity()).toBe('idle')
    expect(driver.items.list()).toContainEqual(expect.objectContaining({ kind: 'turn', state: 'completed' }))
  })

  it('reads Wire Log entries and reports malformed output at its original index', () => {
    const report = inspectDriverFrames('freehand', [
      { at: 1, dir: 'spawn', text: 'freehand -p - --json' },
      { at: 2, dir: 'stdout', text: '{"type":"text","delta":"OK","extra":true}' },
      { at: 3, dir: 'stdout', text: 'not JSON' },
      { at: 4, dir: 'stdout', text: '{"type":"future_event"}' }
    ])
    expect(report.recognizedFrames).toBe(2)
    expect(report.unknownFrames.map(frame => frame.index)).toEqual([2, 3])
    expect(report.observedTypes).toEqual(['text', 'future_event'])
    expect(report.errors).toEqual([])
  })
})

it('prints a structured compatibility inventory for every agent', async () => {
  const { stdout } = await run(process.execPath, ['--import', 'tsx', 'scripts/agent-compat.mjs', '--check', '--json'], { cwd: root, timeout: 20_000 })
  const rows = z.array(z.object({
    agent: AgentKind, protocolFamily: family, verifiedVersion: version,
    installedVersion: z.string().nullable(), signedIn: z.boolean().nullable(),
    status: z.enum(['verified', 'newer-unverified', 'older', 'unknown', 'missing'])
  })).parse(JSON.parse(stdout))
  expect(rows.map(row => row.agent)).toEqual(AGENT_KINDS)
  expect(rows.map(({ agent, protocolFamily, verifiedVersion }) => [agent, protocolFamily, verifiedVersion])).toEqual(
    AGENT_KINDS.map(agent => [agent, AGENT_COMPAT_BASELINE[agent].protocolFamily, AGENT_COMPAT_BASELINE[agent].verifiedVersion])
  )
}, 25_000)
