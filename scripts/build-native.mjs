import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))

export function buildNative({ required = false } = {}) {
  const result = spawnSync('cargo', ['build', '--locked', '--release', '--workspace'], { cwd: root, stdio: 'inherit' })
  if (result.error?.code === 'ENOENT') {
    if (required) throw new Error('Install Cargo or supply Linux x86-64 binaries with CONCLAVE_DAEMON_BINARY and CONCLAVE_IO_BINARY.')
    console.log('[build-native] Cargo is unavailable. The source runtime can use the TypeScript daemon and IO fallback.')
    return
  }
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`cargo build failed (${result.signal ?? result.status})`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildNative()
