import { accessSync, constants, existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function installRoot() {
  let dir = path.dirname(fileURLToPath(import.meta.url))
  for (;;) {
    if (existsSync(path.join(dir, 'bin', 'conclave.mjs'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) return process.cwd()
    dir = parent
  }
}

function executable(file) {
  try {
    if (!statSync(file).isFile()) return false
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveNativeBinary(name, env = process.env, root = installRoot()) {
  const prefix = name === 'conclave-daemon' ? 'CONCLAVE_DAEMON' : 'CONCLAVE_IO'
  if (env[`${prefix}_BACKEND`] === 'typescript') return undefined
  const override = env[`${prefix}_BINARY`]
  if (override) {
    const file = path.resolve(root, override)
    return executable(file) ? file : undefined
  }
  const basename = process.platform === 'win32' ? `${name}.exe` : name
  const target = env.CARGO_TARGET_DIR ? path.resolve(root, env.CARGO_TARGET_DIR) : path.join(root, 'target')
  const dirs = [
    path.join(root, 'runtime'), path.join(root, 'native'),
    path.join(target, 'release'), path.join(target, 'debug'),
    path.join(root, 'native', 'target', 'release'), path.join(root, 'native', 'target', 'debug')
  ]
  return dirs.map(dir => path.join(dir, basename)).find(executable)
}
