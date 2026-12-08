#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)
const emit = (value) => console.log(JSON.stringify(value))
const value = (flag) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined
const id = '20261207-221055-2c14bb'

if (args[0] === '--version') console.log('freehand 0.1.3')
else if (args[0] === 'status') {
  console.log('Not signed in with ChatGPT (`freehand login`).\nAPI key OPENAI_API_KEY: saved\nProvider of new sessions: openai-responses')
} else if (args[0] === 'models') console.log('fixture-model  (Fixture model)\nother/model')
else {
  const text = readFileSync(0, 'utf8')
  if (JSON.stringify(args.slice(0, 3)) !== JSON.stringify(['-p', '-', '--json'])) process.exit(2)
  if (text === 'missing result') {
    console.error('fixture exited before returning a result')
    process.exit(2)
  }
  const resume = value('--resume')
  const session = resume || id
  const state = join(process.env.FREEHAND_HOME || join(homedir(), '.freehand'), 'sessions', session, '.state')
  const meta = join(state, 'meta.json')
  const previous = resume ? JSON.parse(readFileSync(meta, 'utf8')).model_calls : 0
  emit({ type: 'session', schema: 1, id: session, resumed: Boolean(resume), version: '0.1.3' })
  const calls = previous + 1
  const usage = { model_calls: calls, input_tokens: calls * 100, cached_tokens: 0, cache_write_tokens: 0, output_tokens: calls * 10, cost_usd: calls * 0.0001 }
  mkdirSync(state, { recursive: true })
  writeFileSync(meta, JSON.stringify(usage))
  if (text === 'wait for cancel') {
    process.on('SIGTERM', () => {})
    emit({ type: 'text', delta: 'waiting for cancel' })
    setInterval(() => {}, 200)
  } else {
    emit({ type: 'model_call', turn: calls })
    emit({ type: 'tool_start', name: 'bash', args: { command: 'printf fixture' } })
    emit({ type: 'tool_end', name: 'bash', result: 'fixture\n[exit 0, 0.0s]' })
    emit({ type: 'text', delta: resume ? 'Resumed Freehand: ' : 'Freehand: ', extra: { upstream: true } })
    emit({ type: 'fixture_future_event', authorization: 'Bearer fixture-wire-log-secret' })
    emit({ type: 'text', delta: text })
    emit({ type: 'fixture_argv', args, text, cwd: process.cwd() })
    emit({ type: 'result', status: resume ? 'replied' : 'done', session, model: value('--model') ?? 'fixture-model', usage })
    console.log('not JSON: ignored')
  }
}
