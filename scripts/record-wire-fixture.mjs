#!/usr/bin/env node
// Captures a synthetic interaction from an agent CLI; only validated output is written.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { inspectFixture, reportFixtureFindings } from './fixture-privacy.mjs'

class RecordingError extends Error {}

function options(args) {
  const out = { agent: 'pi', outFile: '', auth: '' }
  const names = new Map([['--agent', 'agent'], ['--out', 'outFile'], ['--fixture-auth', 'auth']])
  for (let i = 0; i < args.length; i += 2) {
    const name = names.get(args[i]), value = args[i + 1]
    if (!name || !value || value.startsWith('--')) throw new RecordingError('invalid recording arguments')
    out[name] = value
  }
  if (!['pi', 'antigravity'].includes(out.agent) || !out.outFile || !out.outFile.endsWith('.jsonl')) {
    throw new RecordingError('expected --agent pi|antigravity and --out <file.jsonl>')
  }
  if (out.auth && (out.agent !== 'pi' || out.auth !== 'openai')) {
    throw new RecordingError('only Pi supports the optional --fixture-auth openai mode')
  }
  return out
}

function prepareEnvironment(root, auth) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC'].includes(key.toUpperCase())) env[key] = value
  }
  const home = path.join(root, 'home'), scratch = path.join(root, 'tmp')
  const gemini = path.join(home, '.gemini')
  Object.assign(env, {
    HOME: home, USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'),
    XDG_CACHE_HOME: path.join(home, 'cache'), XDG_STATE_HOME: path.join(home, 'state'),
    APPDATA: path.join(home, 'appdata'), LOCALAPPDATA: path.join(home, 'localappdata'),
    TMPDIR: scratch, TMP: scratch, TEMP: scratch,
    PI_CODING_AGENT_DIR: path.join(home, '.pi', 'agent'), GEMINI_HOME: gemini
  })
  for (const dir of new Set(Object.values(env).filter(value => value.startsWith(root + path.sep)))) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  const cache = path.join(gemini, 'antigravity-cli', 'cache')
  mkdirSync(cache, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(cache, 'antigravity-keyring-unavailable'), '', { mode: 0o600 })
  if (auth) {
    const token = process.env.CONCLAVE_FIXTURE_OPENAI_API_KEY?.trim()
    if (!token || !/^sk-[A-Za-z0-9_-]{20,}$/.test(token)) throw new RecordingError('set CONCLAVE_FIXTURE_OPENAI_API_KEY to a dedicated test credential')
    env.OPENAI_API_KEY = token
  }
  return env
}

const sampleCommand = { name: 'fixture-review', description: 'Review a fixture diff.' }

function sanitizeFrame(frame, paths) {
  function visit(value) {
    if (typeof value === 'string') {
      for (const [from, to] of paths) value = value.replaceAll(from, to)
      return value
    }
    if (Array.isArray(value)) return value.map(visit)
    if (!value || typeof value !== 'object') return value
    if (value.role === 'system') {
      const system = { role: 'system' }
      if (Number.isFinite(value.timestamp)) system.timestamp = value.timestamp
      if ('content' in value) system.content = Array.isArray(value.content) ? [] : ''
      if ('sections' in value) system.sections = {}
      if ('toolsAdded' in value) system.toolsAdded = []
      return system
    }
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, visit(child)]))
  }
  const clean = visit(frame)
  if (clean.id === 'pi-models' && Array.isArray(clean.data?.models)) clean.data.models = clean.data.models.slice(0, 3)
  if (clean.id === 'pi-commands' && Array.isArray(clean.data?.commands)) clean.data.commands = [{ ...sampleCommand, source: 'skill' }]
  const update = clean.params?.update
  if (clean.method === 'session/update' && update?.sessionUpdate === 'available_commands_update' && Array.isArray(update.availableCommands)) {
    update.availableCommands = [sampleCommand]
  }
  return clean
}

async function runSession(command, args, cwd, env, paths, script) {
  const proc = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], shell: false })
  const entries = [], frames = []
  let next = 0, waiter, failure
  const record = (dir, frame) => {
    if (env.OPENAI_API_KEY && JSON.stringify(frame).includes(env.OPENAI_API_KEY)) {
      throw new RecordingError('agent emitted the fixture credential')
    }
    entries.push({ at: Date.now(), dir, text: JSON.stringify(sanitizeFrame(frame, paths)) })
  }
  const finish = (error, frame) => {
    if (!waiter) return
    const pending = waiter
    waiter = undefined
    clearTimeout(pending.timer)
    if (error) pending.reject(error)
    else pending.resolve(frame)
  }
  const abort = (reason) => {
    failure ??= new RecordingError(reason)
    finish(failure)
  }
  const advance = () => {
    if (!waiter) return
    while (next < frames.length) {
      const frame = frames[next++]
      if (waiter.pred(frame)) { finish(null, frame); break }
    }
  }
  let closed = false
  const closing = new Promise(resolve => proc.once('close', () => {
    closed = true
    finish(new RecordingError('agent exited before the requested response'))
    resolve()
  }))
  proc.on('error', () => abort('could not start agent CLI'))
  proc.stdin.on('error', () => abort('agent did not accept protocol input'))
  const reader = createInterface({ input: proc.stdout, crlfDelay: Infinity })
  reader.on('line', line => {
    if (!line.trim() || failure) return
    try {
      const frame = JSON.parse(line)
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw new Error()
      record('stdout', frame)
      frames.push(frame)
      advance()
    } catch (error) {
      abort(error instanceof RecordingError ? error.message : 'agent emitted a malformed protocol frame')
    }
  })
  const send = frame => {
    if (failure) throw failure
    if (closed) throw new RecordingError('agent exited before the requested response')
    record('stdin', frame)
    proc.stdin.write(JSON.stringify(frame) + '\n')
  }
  const waitFor = (pred, timeout = 30_000) => new Promise((resolve, reject) => {
    if (failure) return reject(failure)
    waiter = { pred, resolve, reject, timer: setTimeout(() => abort('timed out waiting for agent frame'), timeout) }
    advance()
    if (closed) finish(new RecordingError('agent exited before the requested response'))
  })
  const request = async frame => {
    send(frame)
    const response = await waitFor(candidate => candidate.id === frame.id)
    if (response.error || response.success === false || (frame.jsonrpc && !('result' in response))) {
      throw new RecordingError('agent rejected a recording request; check fixture authentication and CLI compatibility')
    }
    return response
  }
  try {
    await script({ request, waitFor, received: frames })
  } finally {
    if (!closed) {
      proc.kill('SIGTERM')
      const kill = setTimeout(() => proc.kill('SIGKILL'), 300)
      const drain = setTimeout(() => proc.stdout.destroy(), 1_000)
      try { await closing } finally { clearTimeout(kill); clearTimeout(drain) }
    }
    reader.close()
  }
  if (failure) throw failure
  return entries
}

async function main() {
  const opts = options(process.argv.slice(2))
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'conclave-wire-rec-')))
  const cwd = path.join(root, 'workspace')
  try {
    mkdirSync(cwd, { mode: 0o700 })
    writeFileSync(path.join(cwd, 'hello.txt'), 'hello from fixture\n')
    const env = prepareEnvironment(root, opts.auth)
    const paths = [[cwd, '/workspace/fixture'], [env.HOME, '/home/fixture'], [root, '/workspace/recording']]
    let entries
    if (opts.agent === 'pi') {
      entries = await runSession('pi', ['--mode', 'rpc', '--no-session'], cwd, env, paths, async ({ request, waitFor }) => {
        await request({ id: 'pi-state', type: 'get_state' })
        await request({ id: 'pi-models', type: 'get_available_models' })
        await request({ id: 'pi-commands', type: 'get_commands' })
        await request({ id: 'pi-turn-1', type: 'prompt', message: 'Read hello.txt and reply with its exact contents plus PI_WIRE_OK.' })
        const end = await waitFor(frame => frame.type === 'agent_end', 45_000)
        const final = end.messages?.findLast?.(message => message.role === 'assistant')
        if (!final?.content?.some?.(part => part.type === 'text' && part.text?.includes('PI_WIRE_OK')) || final.stopReason === 'error') {
          throw new RecordingError('Pi did not complete the fixture prompt')
        }
        const read = end.messages?.find?.(message => message.role === 'toolResult' && /^(read)$/i.test(message.toolName))
        if (!read?.content?.some?.(part => part.type === 'text' && part.text?.includes('hello from fixture')) || read.isError) {
          throw new RecordingError('Pi did not record a successful fixture read')
        }
        const settled = await waitFor(frame => frame.type === 'agent_settled')
        if (settled.aborted) throw new RecordingError('Pi fixture turn was aborted')
      })
    } else {
      entries = await runSession('agy', ['acp', '--stdio', '--gemini-dir', env.GEMINI_HOME], cwd, env, paths, async ({ request, received }) => {
        await request({
          jsonrpc: '2.0', id: 'antigravity-init', method: 'initialize',
          params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'conclave', version: '0.2.0' } }
        })
        const open = await request({ jsonrpc: '2.0', id: 'antigravity-new', method: 'session/new', params: { cwd, mcpServers: [] } })
        const sessionId = open.result?.sessionId
        if (typeof sessionId !== 'string' || !sessionId) throw new RecordingError('agent did not open a recording session')
        const completed = await request({
          jsonrpc: '2.0', id: 'antigravity-prompt-1', method: 'session/prompt',
          params: { sessionId, prompt: [{ type: 'text', text: 'Reply with exactly AGY_WIRE_OK and nothing else.' }] }
        })
        const reply = received.filter(frame => frame.method === 'session/update' && frame.params?.sessionId === sessionId
          && frame.params?.update?.sessionUpdate === 'agent_message_chunk' && frame.params.update.content?.type === 'text')
          .map(frame => frame.params.update.content.text).join('')
        if (completed.result?.stopReason !== 'end_turn' || !reply.includes('AGY_WIRE_OK')) {
          throw new RecordingError('Antigravity did not complete the fixture prompt')
        }
      })
    }
    const source = entries.map(entry => JSON.stringify(entry)).join('\n') + '\n'
    const findings = inspectFixture(source, { wire: true })
    if (findings.length) {
      reportFixtureFindings('<recording>', findings)
      throw new RecordingError('fixture rejected; no output written')
    }
    const destination = path.resolve(opts.outFile)
    mkdirSync(path.dirname(destination), { recursive: true })
    const staging = mkdtempSync(path.join(path.dirname(destination), '.fixture-'))
    try {
      const ready = path.join(staging, 'recording.jsonl')
      writeFileSync(ready, source, { mode: 0o600 })
      renameSync(ready, destination)
    } finally { rmSync(staging, { recursive: true, force: true }) }
    console.log('Recorded ' + entries.length + ' validated wire entries')
  } finally { rmSync(root, { recursive: true, force: true }) }
}

try { await main() } catch (error) {
  // OS and JSON exceptions may contain paths, child output or payload excerpts.
  console.error('record-wire-fixture: ' + (error instanceof RecordingError ? error.message : 'recording failed'))
  process.exitCode = 1
}
