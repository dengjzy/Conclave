import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveNativeBinary } from '../packages/protocol/src/node/native-binary.mjs'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))

export function daemonLaunch(root, env = process.env, { requireRust = false } = {}) {
  const binary = resolveNativeBinary('conclave-daemon', env, root)
  if (binary) return { command: binary, args: [], backend: 'rust' }
  if (requireRust) throw new Error('The Rust conclave-daemon executable is required. Build the Cargo workspace or set CONCLAVE_DAEMON_BINARY.')
  return { command: process.execPath, args: ['--import', 'tsx', path.join(root, 'packages/daemon/src/main.ts')], backend: 'typescript' }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { command, args } = daemonLaunch(repoRoot)
  const child = spawn(command, [...args, ...process.argv.slice(2)], { stdio: 'inherit' })
  const interrupt = () => child.kill('SIGINT')
  const terminate = () => child.kill('SIGTERM')
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', terminate)
  child.once('error', (error) => {
    console.error(error.message)
    process.exitCode = 1
  })
  child.once('close', (code) => {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', terminate)
    process.exitCode = code ?? 1
  })
}
