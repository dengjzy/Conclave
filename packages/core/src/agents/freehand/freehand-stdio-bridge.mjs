import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`)
const arg = (value) => typeof value === 'string' && value.length > 0 && !value.startsWith('-') && !value.includes('\0')
const pipe = (stream) => createInterface({ input: stream, crlfDelay: Infinity })
const group = process.platform !== 'win32'
const ignore = () => {}
let config
let sessionId
let active
let probe
let closing = false

function signal(child, value) {
  if (!child?.pid) return
  try {
    if (group) process.kill(-child.pid, value)
    else child.kill(value)
  } catch { /* The process group may already be gone. */ }
}

function start(args, stdio = 'pipe') {
  return spawn(config.freehandPath, args, { cwd: config.cwd, stdio, detached: group, windowsHide: true })
}

function listModels() {
  let child
  try { child = start(['models'], ['ignore', 'pipe', 'ignore']) } catch { return }
  probe = child
  let output = ''
  let discarded = false
  child.on('error', ignore)
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    if (discarded) return
    output += chunk
    if (output.length > 512 * 1024) {
      discarded = true
      signal(child, 'SIGKILL')
    }
  })
  const timer = setTimeout(() => signal(child, 'SIGKILL'), 15_000)
  child.once('close', (code) => {
    clearTimeout(timer)
    probe = undefined
    if (!closing && code === 0 && !discarded) emit({ type: 'models', output })
  })
}

// The 0.1.3 result contains session totals, including turns from before the bridge started.
function usageBase(cwd, id) {
  if (!id || !/^[\w-]+$/.test(id)) return
  const home = process.env.FREEHAND_HOME || resolve(homedir(), '.freehand')
  try {
    const meta = JSON.parse(readFileSync(resolve(cwd, home, 'sessions', id, '.state', 'meta.json'), 'utf8'))
    const fields = ['model_calls', 'input_tokens', 'cached_tokens', 'cache_write_tokens', 'output_tokens', 'cost_usd']
    const usage = Object.fromEntries(fields.filter((key) => Number.isFinite(meta?.[key]) && meta[key] >= 0).map((key) => [key, meta[key]]))
    if (Object.keys(usage).length) emit({ type: 'usage_base', usage })
  } catch { /* Older or missing state is not a reason to refuse a turn. */ }
}

function prompt(frame) {
  if (active || !config) return
  if (typeof frame.text !== 'string' || !frame.text.trim()) {
    emit({ type: 'turn_end', status: 'error', error: 'Freehand needs a non-empty prompt' })
    return
  }
  const model = frame.model ?? config.model
  const effort = frame.effort ?? config.effort
  const args = ['-p', '-', '--json']
  if (sessionId) args.push('--resume', sessionId)
  if (sessionId && config.forkOnNext) args.push('--fork')
  for (const [flag, value] of [['--model', model], ['--effort', effort], ['--provider', config.provider], ['--api-base', config.apiBase], ['--api-key-env', config.apiKeyEnv]]) {
    if (value == null) continue
    if (!arg(value)) {
      emit({ type: 'turn_end', status: 'error', error: `Invalid Freehand ${flag} value` })
      return
    }
    args.push(flag, value)
  }
  usageBase(config.cwd, sessionId)
  let child
  try { child = start(args) } catch (error) {
    emit({ type: 'turn_end', status: 'error', error: error.message })
    return
  }
  const turn = { child, cancelled: false, result: null, stderr: '', error: null, timer: null }
  active = turn
  pipe(child.stdout).on('line', (line) => {
    let event
    try { event = JSON.parse(line) } catch { return }
    if (typeof event?.type !== 'string') return
    if (event.type === 'session' && arg(event.id)) {
      sessionId = event.id
      config.forkOnNext = false
    }
    // Wait for close before releasing a queued prompt: the CLI still owns its session files.
    if (event.type === 'result' && typeof event.status === 'string') turn.result = line
    else process.stdout.write(`${line}\n`)
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => { turn.stderr = (turn.stderr + chunk).slice(-4096) })
  child.stdin.on('error', (error) => { if (error.code !== 'EPIPE') turn.error = error.message })
  child.on('error', (error) => { turn.error = error.message })
  child.once('close', (code, exitSignal) => {
    clearTimeout(turn.timer)
    active = undefined
    if (closing) return
    if (turn.result) process.stdout.write(`${turn.result}\n`)
    else if (turn.cancelled) emit({ type: 'turn_end', status: 'cancelled' })
    else emit({ type: 'turn_end', status: 'error', error: turn.error ?? (turn.stderr.trim() || `Freehand exited without a result (${exitSignal ?? code})`) })
  })
  child.stdin.end(frame.text)
}

function cancel() {
  if (!active || active.cancelled) return
  const turn = active
  turn.cancelled = true
  signal(turn.child, 'SIGTERM')
  turn.timer = setTimeout(() => signal(turn.child, 'SIGKILL'), 750)
}

function setOptions(frame) {
  if (frame.model === null || arg(frame.model)) config.model = frame.model
  if (frame.effort === null || arg(frame.effort)) config.effort = frame.effort
}

const input = pipe(process.stdin)
input.on('line', (line) => {
  if (closing) return
  let frame
  try { frame = JSON.parse(line) } catch { return }
  if (frame?.type === 'init' && !config) {
    if (typeof frame.cwd !== 'string' || !frame.cwd || frame.cwd.includes('\0') || (frame.resumeId != null && !arg(frame.resumeId))) {
      emit({ type: 'error', message: 'Invalid Freehand working directory or session ID' })
      return
    }
    config = {
      cwd: frame.cwd, forkOnNext: frame.fork === true,
      provider: frame.provider, apiBase: frame.apiBase, apiKeyEnv: frame.apiKeyEnv,
      freehandPath: process.argv[2] || frame.freehandPath || 'freehand', model: null, effort: null
    }
    sessionId = frame.resumeId ?? undefined
    setOptions(frame)
    emit({ type: 'ready', sessionId })
    if (frame.listModels === true) listModels()
  } else if (frame?.type === 'prompt') prompt(frame)
  else if (frame?.type === 'cancel') cancel()
  else if (frame?.type === 'set_options' && config) {
    setOptions(frame)
    emit({ type: 'options', model: config.model, effort: config.effort })
  }
})

function shutdown() {
  if (closing) return
  closing = true
  signal(probe, 'SIGKILL')
  cancel()
  input.close()
  process.stdin.pause()
}

input.on('close', shutdown)
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
