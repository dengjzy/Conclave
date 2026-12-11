import { execFile } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer } from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { connectRpc } from '../../../../../packages/protocol/src/client.ts'

const sandboxScript = fileURLToPath(new URL('../sandbox.mjs', import.meta.url))
const exec = promisify(execFile)
export const remoteNode = 'build-node'
export const otherSpace = { id: 'federation-second', name: 'Federation second workbench' }
export const externalSession = {
  id: '6bb3a361-7ccb-47a3-9a50-74f5c435d3c0',
  missingId: 'e23bf5f8-7f0c-42f4-bd27-ce5665ae37bf',
  title: 'External Ubuntu project work',
  reply: 'Original imported reply',
  update: 'Incremental imported reply'
}

export async function writeJson(pathname, data) {
  await writeFile(pathname, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
}

export async function unusedLoopbackUrl() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return `http://127.0.0.1:${port}`
}

export async function until(check, label, timeout = 25_000) {
  const deadline = Date.now() + timeout
  let lastError
  do {
    try {
      const result = await check()
      if (result) return result
    } catch (error) {
      lastError = error
    }
    await delay(80)
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for ' + label, { cause: lastError })
}

function externalLine(role, text, id, at) {
  return { type: 'message', id, timestamp: at.toISOString(), message: { role, content: [{ type: 'text', text }] } }
}

export function externalFile(node, name) {
  return path.join(node.home, 'profile', '.pi', 'agent', 'sessions', 'federation', name + '.jsonl')
}

async function writeExternalSessions(node, project) {
  await mkdir(path.dirname(externalFile(node, 'fixture')), { recursive: true })
  const at = new Date(Date.now() - 30_000)
  for (const [name, id, cwd, title] of [
    ['fixture', externalSession.id, project, externalSession.title],
    ['missing', externalSession.missingId, path.join(project, 'removed-project'), 'External project without a directory']
  ]) {
    await writeFile(externalFile(node, name), [
      { type: 'session', version: 3, id, cwd, timestamp: at.toISOString() },
      externalLine('user', title, 'turn-1-user', at),
      externalLine('assistant', externalSession.reply, 'turn-1-reply', at)
    ].map((line) => JSON.stringify(line)).join('\n') + '\n')
  }
}

export async function appendExternalTurn(node) {
  const file = externalFile(node, 'fixture')
  const at = new Date(Date.now() + 3000)
  await appendFile(file, [
    externalLine('user', 'External work continued after first import', 'turn-2-user', at),
    externalLine('assistant', externalSession.update, 'turn-2-reply', at)
  ].map((line) => JSON.stringify(line)).join('\n') + '\n')
  await utimes(file, at, at)
}

export async function saveOtherSpace(client) {
  const spaces = await client.call('workbenchesV2.list', {})
  return client.call('workbenchesV2.save', { ...spaces.find((space) => space.id === 'default'), ...otherSpace })
}

function runSandbox(flags, hiddenDirectory) {
  const args = [sandboxScript, ...flags]
  const command = hiddenDirectory ? 'bwrap' : process.execPath
  const launch = hiddenDirectory ? ['--bind', '/', '/', '--dev-bind', '/dev', '/dev', '--proc', '/proc', '--tmpfs', hiddenDirectory, '--', process.execPath, ...args] : args
  return exec(command, launch, { timeout: 75_000 }).then(({ stdout }) => JSON.parse(stdout))
}

export function sandbox(...flags) {
  return runSandbox(flags)
}

export function nodeInput(target, token = target.token) {
  return {
    id: remoteNode,
    label: remoteNode,
    transport: { kind: 'core', url: new URL(target.url).origin },
    token,
    supportsAgentHost: true,
    allowedSpaces: ['default']
  }
}

export async function runWithFederation(evidence, run, { fixtureAgentUpgrade = false, coreInSampleRepo = false, isolateDisks = false } = {}) {
  await mkdir(evidence, { recursive: true })
  const sandboxFile = (name) => path.join(evidence, name, 'sandbox.json')
  const names = ['primary', 'secondary']
  const launch = (name, hiddenDirectory) => runSandbox(['start', '--out', path.join(evidence, name), '--fake-pi', '--fake-agents', '--fixture-quota',
    ...(coreInSampleRepo ? ['--core-in-sample-repo'] : []),
    ...(fixtureAgentUpgrade && name === 'secondary' ? ['--fixture-agent-upgrade'] : [])], hiddenDirectory)
  const secondary = launch('secondary')
  const primary = isolateDisks ? secondary.then(b => launch('primary', b.scratchDir)) : launch('primary')
  const results = await Promise.allSettled([primary, secondary])
  let externalProject
  let failed = false
  try {
    const [a, b] = results.map((result) => {
      if (result.status === 'rejected') throw result.reason
      return result.value
    })
    for (const name of names) {
      const doctor = await sandbox('doctor', '--sandbox', sandboxFile(name))
      await writeJson(path.join(evidence, name, 'doctor.json'), doctor)
    }
    // SessionImports hides scratch-directory runs. Allocate the external project's cwd outside /tmp.
    externalProject = await mkdtemp(path.join(b.repoRoot, '.conclave-federation-project-'))
    await writeExternalSessions(b, externalProject)
    await run({
      a,
      b,
      externalProject,
      async resume(name) {
        return runSandbox(['resume-core', '--sandbox', sandboxFile(name)], isolateDisks && name === 'primary' ? b.scratchDir : undefined)
      },
      async refresh(name) {
        const state = JSON.parse(await readFile(sandboxFile(name), 'utf8'))
        return connectRpc(state.wsUrl)
      }
    })
  } catch (error) {
    failed = true
    throw error
  } finally {
    if (externalProject) await rm(externalProject, { recursive: true, force: true })
    const cleanups = await Promise.allSettled(names.map(async (name, index) => {
      if (results[index].status === 'fulfilled') await sandbox('stop', '--sandbox', sandboxFile(name))
    }))
    const failure = cleanups.find((result) => result.status === 'rejected')
    if (failure && !failed) throw failure.reason
    if (failure) console.error('Sandbox cleanup failed:', failure.reason.message)
  }
}
