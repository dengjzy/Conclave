#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { devNull, homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { AGENT_KINDS, agentVersionDrift, isAgentKind, parseVersionTuple, PROTOCOL_VERSION, sanitizeWireLogText } from '../packages/protocol/src/index.ts'
import { daemonSocketPath } from '../packages/protocol/src/node/daemon-endpoint.mjs'
import { adapterOf } from '../packages/core/src/agents/index.ts'
import { inspectDriverFrames } from '../packages/core/src/wire-drift.ts'
import { daemonLaunch } from './daemon-launch.mjs'
import { requestDaemon } from './daemon-rpc.mjs'
import { connectLocalCore, readLocalCore } from './local-core-rpc.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const matrixFile = path.join(root, 'docs/agent-compat-matrix.json')
const baselineFile = path.join(root, 'packages/protocol/src/agent-compat.ts')
const prompt = 'Reply with ONLY OK'
const startupMs = 25_000
const catalogMs = 15_000
const turnMs = 45_000

function errorText(error) {
  return sanitizeWireLogText(error instanceof Error ? error.message : String(error), homedir())
}

async function detect(agent, matrix) {
  const { protocolFamily, verifiedVersion, minVersion } = matrix.agents[agent]
  const baseline = { protocolFamily, verifiedVersion, ...(minVersion ? { minVersion } : {}) }
  let result
  try {
    result = await adapterOf(agent).detect(process.env.PATH ?? '', process.platform)
  } catch (error) {
    return { agent, ...agentVersionDrift(agent, null, baseline), status: 'unknown', installedVersion: null, signedIn: null, error: errorText(error) }
  }
  const drift = agentVersionDrift(agent, result.version, baseline)
  return {
    agent, ...drift, status: result.status === 'missing' ? 'missing' : drift.state,
    installedVersion: result.version, signedIn: result.signedIn
  }
}

function printCheck(rows, json) {
  if (json) console.log(JSON.stringify(rows, null, 2))
  else console.log([
    'AGENT\tPROTOCOL\tVERIFIED\tINSTALLED\tSIGNED_IN\tSTATUS',
    ...rows.map(row => [row.agent, row.protocolFamily, row.verifiedVersion, row.installedVersion ?? '—', row.signedIn === null ? '—' : row.signedIn ? 'yes' : 'no', row.status].join('\t'))
  ].join('\n'))
}

async function updateMatrix(agent, matrixText, matrix) {
  const { installedVersion } = await detect(agent, matrix)
  if (!installedVersion || !parseVersionTuple(installedVersion)) throw new Error(`No comparable installed version for ${agent}`)
  const baseline = await readFile(baselineFile, 'utf8')
  const entry = new RegExp(`^(  ${agent}: \\{ protocolFamily: '[^']+', verifiedVersion: )'[^']+'`, 'gm')
  const docEntry = new RegExp(`("${agent}"\\s*:\\s*\\{[^}]*?"verifiedVersion"\\s*:\\s*)"[^"]+"`, 'g')
  if ([...baseline.matchAll(entry)].length !== 1 || [...matrixText.matchAll(docEntry)].length !== 1) throw new Error(`Could not locate the baseline entry for ${agent}`)
  const updated = baseline.replace(entry, (_match, prefix) => `${prefix}'${installedVersion}'`)
  const updatedMatrix = matrixText.replace(docEntry, (_match, prefix) => `${prefix}${JSON.stringify(installedVersion)}`)
  if (updatedMatrix !== matrixText) await writeFile(matrixFile, updatedMatrix)
  try {
    if (updated !== baseline) await writeFile(baselineFile, updated)
  } catch (error) {
    if (updatedMatrix !== matrixText) await writeFile(matrixFile, matrixText)
    throw error
  }
  console.log(`Updated ${agent} to ${installedVersion} in the matrix and protocol baseline`)
}

function startProcess(command, args, env) {
  const proc = spawn(command, args, { cwd: root, env, stdio: 'ignore', windowsHide: true })
  const child = { proc, error: null, closed: new Promise(resolve => proc.once('close', resolve)) }
  proc.once('error', error => { child.error = error })
  return child
}

async function stopProcess({ proc, closed }) {
  proc.kill('SIGTERM')
  const kill = setTimeout(() => proc.kill('SIGKILL'), 3000)
  try { await closed } finally { clearTimeout(kill) }
}

async function until(probe, label, timeout, signal, child) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    if (child?.error) throw child.error
    if (child && (child.proc.exitCode !== null || child.proc.signalCode !== null)) throw new Error(`${label} exited before becoming ready`)
    const value = await probe()
    if (value) return value
    await delay(150, undefined, { signal })
  }
  throw new Error(`${label} timed out after ${timeout / 1000}s`)
}

async function initRepo(cwd, env) {
  await mkdir(cwd, { recursive: true })
  const git = (...args) => {
    const run = spawnSync('git', ['-c', 'init.templateDir=', '-c', `core.hooksPath=${devNull}`, '-c', 'commit.gpgSign=false', ...args], { cwd, env, encoding: 'utf8', timeout: 5000, windowsHide: true })
    if (run.error) throw run.error
    if (run.status !== 0) throw new Error(run.stderr.trim() || 'Could not initialize the probe repository')
  }
  git('init', '--quiet')
  git('-c', 'user.name=Conclave', '-c', 'user.email=conclave@example.invalid', 'commit', '--quiet', '--allow-empty', '-m', 'Initialize compatibility probe')
}

async function wireEntries(client, id) {
  const last = await client.request('debug.wire', { id })
  const pages = [last.entries]
  let before = last.before
  while (before !== null && last.stageId) {
    const page = await client.request('debug.wire', { id, stageId: last.stageId, before })
    pages.push(page.entries)
    before = page.before
  }
  return pages.reverse().flat()
}

async function probeAgent(client, row, scratch, out, env, signal) {
  const cwd = path.join(scratch, row.agent)
  const probe = { ...row, catalogCount: null, turn: 'failed', probeErrors: [] }
  try {
    const catalog = await client.request('conversations.chatCatalog', { agent: row.agent }, catalogMs)
    probe.catalogCount = catalog?.models.length ?? null
    if (!catalog) probe.probeErrors.push('The CLI did not return a model catalog')
  } catch (error) {
    probe.probeErrors.push(errorText(error))
  }
  let id
  let entries = []
  try {
    signal.throwIfAborted()
    await initRepo(cwd, env)
    const conversation = await client.request('conversations.create', { agent: row.agent, projectPaths: [cwd], allowBypass: false, deferStart: true, peerCliEnabled: false })
    id = conversation.id
    await client.request('conversations.submit', { id, ref: randomUUID(), text: prompt })
    const turn = await until(async () => {
      const [{ items }, current] = await Promise.all([client.request('conversations.watchChat', { id }), client.request('conversations.get', { id })])
      if (current.initialMessage?.phase === 'failed') throw new Error(current.initialMessage.error ?? 'The prompt could not be sent')
      if (items.some(item => item.kind === 'approval' && item.resolution === null)) throw new Error('The probe requested approval')
      return items.findLast(item => item.kind === 'turn' && ['completed', 'failed', 'interrupted'].includes(item.state))
    }, 'single-turn probe', turnMs, signal)
    probe.turn = turn.state
    if (turn.state !== 'completed') probe.probeErrors.push(errorText(turn.error ?? `The turn ${turn.state}`))
  } catch (error) {
    probe.probeErrors.push(errorText(error))
  } finally {
    if (id) {
      await client.request('conversations.stop', { id }).catch(() => {})
      try { entries = await wireEntries(client, id) } catch (error) { probe.probeErrors.push(errorText(error)) }
    }
  }
  const wire = inspectDriverFrames(row.agent, entries, cwd)
  const version = row.installedVersion?.replace(/[^\w.+-]/g, '_') ?? 'unknown'
  const fixture = `fixtures/${row.agent}-${version}.jsonl`
  const lines = entries.map(({ pos, ...entry }) => JSON.stringify({ ...entry, text: sanitizeWireLogText(entry.text, homedir()) }))
  await writeFile(path.join(out, fixture), lines.length ? `${lines.join('\n')}\n` : '', { mode: 0o600 })
  return { ...probe, ...wire, fixture }
}

function markdown(report) {
  const cell = value => String(value ?? '—').replace(/[|\r\n]/g, ' ')
  return [
    '# Agent compatibility and drift', '',
    '| Agent | Verified | Installed | Status | Catalog models | Turn | Unknown frames | Driver errors |',
    '| --- | --- | --- | --- | ---: | --- | ---: | ---: |',
    ...report.agents.map(row => `| ${[row.agent, row.verifiedVersion, row.installedVersion, row.status, row.catalogCount, row.turn ?? row.skipReason, row.unknownFrames?.length, row.errors?.length].map(cell).join(' | ')} |`),
    ...report.agents.flatMap(row => {
      const notes = [row.error, ...(row.probeErrors ?? []), ...(row.errors ?? []), ...(row.unknownFrames ?? []).map(frame => `Frame ${frame.index + 1}: ${frame.summary}`)].filter(Boolean)
      return notes.length ? ['', `## ${row.agent}`, '', ...notes.map(note => `- ${cell(note)}`)] : []
    }),
    ...(report.error ? ['', cell(report.error)] : []), ''
  ].join('\n')
}

async function live(rows, out, explicitAgent) {
  await mkdir(path.join(out, 'fixtures'), { recursive: true, mode: 0o700 })
  const report = { schemaVersion: 1, agents: [] }
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'conclave-agent-compat-')))
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')))
  const env = { ...inherited, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, CONCLAVE_HOME: path.join(scratch, 'core'), CONCLAVE_HOST: '127.0.0.1', CONCLAVE_PORT: '0' }
  const shouldProbe = row => row.status !== 'missing' && !row.error && (row.signedIn === true || (explicitAgent && row.signedIn === null))
  const children = []
  const interrupt = new AbortController()
  const stop = () => interrupt.abort()
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  let client
  try {
    if (rows.some(shouldProbe)) {
      const launch = daemonLaunch(root, env)
      const daemon = startProcess(launch.command, launch.args, env)
      children.unshift(daemon)
      const info = await until(() => requestDaemon(daemonSocketPath(env.CONCLAVE_HOME), 'info').catch(() => null), 'daemon startup', startupMs, interrupt.signal, daemon)
      if (info.pid !== daemon.proc.pid) throw new Error('Unexpected daemon at the isolated socket')
      const core = startProcess(process.execPath, ['--import', 'tsx', 'packages/core/src/main.ts'], env)
      children.unshift(core)
      const endpoint = await until(() => readLocalCore(env.CONCLAVE_HOME).catch(() => null), 'Core startup', startupMs, interrupt.signal, core)
      client = await connectLocalCore(endpoint)
      await client.request('system.hello', { protocolVersion: PROTOCOL_VERSION })
      await client.request('system.setChatSettings', { wireLog: true, promptSuggestions: false, titleNaming: 'off', resetAnnouncements: false })
    }
    for (const row of rows) {
      interrupt.signal.throwIfAborted()
      if (!shouldProbe(row)) {
        const skipReason = row.status === 'missing' ? 'CLI missing' : row.signedIn === false ? 'signed out' : 'sign-in unconfirmed'
        report.agents.push({ ...row, skipReason })
      } else {
        report.agents.push(await probeAgent(client, row, scratch, out, env, interrupt.signal))
      }
    }
  } catch (error) {
    report.error = errorText(error)
  } finally {
    client?.close()
    for (const child of children) await stopProcess(child)
    await rm(scratch, { recursive: true, force: true })
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
  await writeFile(path.join(out, 'drift-report.json'), `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  await writeFile(path.join(out, 'drift-report.md'), markdown(report), { mode: 0o600 })
  console.log(`Wrote compatibility reports to ${out}`)
  return report.error ? 1 : 0
}

async function main() {
  const { values } = parseArgs({ options: {
    check: { type: 'boolean' }, json: { type: 'boolean' }, strict: { type: 'boolean' }, live: { type: 'boolean' },
    agent: { type: 'string' }, out: { type: 'string' }, 'update-matrix': { type: 'string' }, help: { type: 'boolean' }
  } })
  if (values.help) {
    console.log(`Usage: pnpm agent:compat [--check] [--json] [--strict]\n       pnpm agent:compat --live [--agent <id>] [--out <dir>]\n       pnpm agent:compat --update-matrix <id>\n\nAgents: ${AGENT_KINDS.join(', ')}`)
    return 0
  }
  const update = values['update-matrix']
  if ([values.check, values.live, update !== undefined].filter(Boolean).length > 1) throw new Error('Choose one of --check, --live, or --update-matrix')
  for (const agent of [values.agent, update]) {
    if (agent !== undefined && !isAgentKind(agent)) throw new Error(`Unknown agent: ${agent}`)
  }
  if (!values.live && (values.agent !== undefined || values.out !== undefined)) throw new Error('--agent and --out require --live')
  if ((values.live || update !== undefined) && (values.json || values.strict)) throw new Error('--json and --strict are check options')
  const matrixText = await readFile(matrixFile, 'utf8')
  const matrix = JSON.parse(matrixText)
  if (update !== undefined) {
    await updateMatrix(update, matrixText, matrix)
    return 0
  }
  const rows = await Promise.all((values.agent ? [values.agent] : AGENT_KINDS).map(agent => detect(agent, matrix)))
  if (values.live) return live(rows, path.resolve(values.out ?? 'out/agent-compat'), Boolean(values.agent))
  printCheck(rows, values.json)
  return values.strict && rows.some(row => row.status === 'older' || row.status === 'newer-unverified') ? 1 : 0
}

try {
  process.exitCode = await main()
} catch (error) {
  console.error(errorText(error))
  process.exitCode = 1
}
