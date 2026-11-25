#!/usr/bin/env node
// Records or sanitizes real agent stdio wire traffic into Conclave WireLog JSONL fixtures.
//
// Usage:
//   node scripts/record-wire-fixture.mjs --agent pi --out packages/core/src/fixtures/wire/pi-rpc-turn.jsonl
//   node scripts/record-wire-fixture.mjs --agent antigravity --out packages/core/src/fixtures/wire/antigravity-acp-turn.jsonl
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function parseArgs(argv) {
  const out = { agent: 'pi', outFile: '', geminiDir: path.join(os.homedir(), '.gemini'), appDataDir: 'antigravity-cli' }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--agent' && argv[i + 1]) out.agent = argv[++i]
    else if (arg === '--out' && argv[i + 1]) out.outFile = argv[++i]
    else if (arg === '--gemini-dir' && argv[i + 1]) out.geminiDir = argv[++i]
    else if (arg === '--app-data-dir' && argv[i + 1]) out.appDataDir = argv[++i]
  }
  if (!out.outFile) throw new Error('--out <path> is required')
  return out
}

function sanitizeJsonText(text, cwd) {
  let cleaned = text.split(cwd).join('/workspace/fixture')
  const home = os.homedir()
  if (home) cleaned = cleaned.split(home).join('/home/fixture')
  try {
    const parsed = JSON.parse(cleaned)
    // Trim giant model/command/tool catalogs down to representative entries so fixtures stay readable.
    if (parsed?.id === 'pi-models' && Array.isArray(parsed?.data?.models)) {
      parsed.data.models = parsed.data.models.slice(0, 3)
    }
    if (parsed?.id === 'pi-commands' && Array.isArray(parsed?.data?.commands)) {
      parsed.data.commands = parsed.data.commands.slice(0, 4)
    }
    if (parsed?.method === 'session/update' && parsed?.params?.update?.sessionUpdate === 'available_commands_update' && Array.isArray(parsed.params.update.availableCommands)) {
      parsed.params.update.availableCommands = parsed.params.update.availableCommands.slice(0, 4)
    }
    if (parsed?.type === 'agent_end' && Array.isArray(parsed?.messages)) {
      for (const msg of parsed.messages) {
        if (Array.isArray(msg.tools)) msg.tools = msg.tools.slice(0, 2)
      }
    }
    if ((parsed?.type === 'message_start' || parsed?.type === 'message_end') && parsed?.message?.role === 'system') {
      if (parsed.message.sections) parsed.message.sections = {}
      if (Array.isArray(parsed.message.toolsAdded)) parsed.message.toolsAdded = []
    }
    if (parsed?.type === 'turn_end' && Array.isArray(parsed?.toolResults)) {
      parsed.toolResults = parsed.toolResults.slice(0, 2)
    }
    return JSON.stringify(parsed)
  } catch {
    return cleaned
  }
}

async function runSession(command, args, cwd, script) {
  const proc = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], shell: false })
  const entries = []
  let buffer = ''
  const waiters = []
  const now = () => Date.now()

  const notify = (line) => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(line)) {
        const [waiter] = waiters.splice(i, 1)
        clearTimeout(waiter.timer)
        waiter.resolve(line)
      }
    }
  }

  proc.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8')
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (!line) continue
      entries.push({ at: now(), dir: 'stdout', text: sanitizeJsonText(line, cwd) })
      notify(line)
    }
  })

  const send = (obj) => {
    const line = JSON.stringify(obj)
    entries.push({ at: now(), dir: 'stdin', text: sanitizeJsonText(line, cwd) })
    proc.stdin.write(`${line}\n`)
  }

  const waitFor = (pred, timeoutMs = 30_000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for agent frame')), timeoutMs)
    waiters.push({ pred, resolve, timer })
  })

  try {
    await script({ send, waitFor, cwd })
  } finally {
    proc.kill('SIGTERM')
    await new Promise((resolve) => setTimeout(resolve, 200))
    if (proc.exitCode === null) proc.kill('SIGKILL')
  }
  return entries
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'conclave-wire-rec-'))
  writeFileSync(path.join(cwd, 'hello.txt'), 'hello from fixture\n')
  try {
    let entries
    if (opts.agent === 'pi') {
      entries = await runSession('pi', ['--mode', 'rpc', '--no-session'], cwd, async ({ send, waitFor }) => {
        send({ id: 'pi-state', type: 'get_state' })
        await waitFor((l) => l.includes('"pi-state"'))
        send({ id: 'pi-models', type: 'get_available_models' })
        await waitFor((l) => l.includes('"pi-models"'))
        send({ id: 'pi-commands', type: 'get_commands' })
        await waitFor((l) => l.includes('"pi-commands"'))
        send({ id: 'pi-turn-1', type: 'prompt', message: 'Read hello.txt and reply with its exact contents plus PI_WIRE_OK.' })
        await waitFor((l) => l.includes('"agent_end"'), 45_000)
      })
    } else if (opts.agent === 'antigravity') {
      entries = await runSession(
        'agy',
        ['acp', '--gemini-dir', opts.geminiDir, '--app-data-dir', opts.appDataDir],
        cwd,
        async ({ send, waitFor }) => {
          send({
            jsonrpc: '2.0',
            id: 'antigravity-init',
            method: 'initialize',
            params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'conclave', version: '0.2.0' } }
          })
          await waitFor((l) => l.includes('"antigravity-init"'))
          send({
            jsonrpc: '2.0',
            id: 'antigravity-auth',
            method: 'authenticate',
            params: { methodId: 'oauth-personal' }
          })
          await waitFor((l) => l.includes('"antigravity-auth"'))
          send({ jsonrpc: '2.0', id: 'antigravity-new', method: 'session/new', params: { cwd, mcpServers: [] } })
          const newLine = await waitFor((l) => l.includes('"antigravity-new"'))
          const sessionId = JSON.parse(newLine).result.sessionId
          send({
            jsonrpc: '2.0',
            id: 'antigravity-prompt-1',
            method: 'session/prompt',
            params: { sessionId, prompt: [{ type: 'text', text: 'Reply with exactly AGY_WIRE_OK and nothing else.' }] }
          })
          await waitFor((l) => l.includes('"antigravity-prompt-1"'), 45_000)
        }
      )
    } else {
      throw new Error(`unsupported agent ${opts.agent}`)
    }

    mkdirSync(path.dirname(opts.outFile), { recursive: true })
    writeFileSync(opts.outFile, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
    console.log(`Recorded ${entries.length} wire entries to ${opts.outFile}`)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

await main()
