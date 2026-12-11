import { lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { lstat, mkdir, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { HttpError } from './http.mjs'

export function isWithin(root, path) {
  const suffix = relative(root, path)
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`)
}

export async function absoluteDirectory(path, label) {
  if (typeof path !== 'string' || !isAbsolute(path)) {
    throw new HttpError(400, `${label} must be an absolute directory`)
  }
  const directory = await realpath(path)
  if (!(await stat(directory)).isDirectory()) throw new Error(`${label} is not a directory`)
  return directory
}

export function workspaceDirectory(path, roots) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0') || !path.isWellFormed()) {
    throw new HttpError(400, 'projectDir must be an absolute directory')
  }
  const outside = () => new HttpError(403, 'projectDir is outside the allowed workspace roots')
  const segments = process.platform === 'win32' ? /[/\\]/ : '/'
  if (path.split(segments).includes('..')) throw outside()
  const allowed = roots.flatMap((root) => {
    try {
      const resolved = realpathSync(root)
      return isWithin(root, path) || isWithin(resolved, path) ? [resolved] : []
    } catch {
      return []
    }
  })
  if (!allowed.length) throw outside()
  let directory
  try {
    directory = realpathSync(path)
    if (!statSync(directory).isDirectory()) throw new Error('Not a directory')
  } catch {
    throw new HttpError(400, 'projectDir must be an accessible directory')
  }
  if (!allowed.some((root) => isWithin(root, directory))) throw outside()
  return directory
}

export async function makeChildDirectory(parent, name) {
  const path = join(parent, name)
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  if (!(await lstat(path)).isDirectory()) throw new HttpError(403, `Not a real directory: ${name}`)
  return path
}

export async function localArtifact(root, name) {
  if (typeof name !== 'string' || /[\\:\x00]/.test(name) ||
      name.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Artifact path must be relative to the workspace without traversal')
  }
  let path = root
  for (const part of name.split('/')) {
    path = join(path, part)
    if ((await lstat(path)).isSymbolicLink()) throw new Error('Artifact symlinks are not allowed')
  }
  if (!isWithin(root, await realpath(path))) throw new Error('Artifact is outside the workspace')
  return path
}

export function workspaceReference(path, roots) {
  const root = roots.find((candidate) => isWithin(candidate, path))
  if (!root || path.split(/[/\\]/).includes('..')) throw new HttpError(403, 'Reference is outside allowed roots')
  const base = workspaceDirectory(root, roots)
  let file = base
  try {
    for (const part of relative(root, path).split(sep).filter(Boolean)) {
      file = join(file, part)
      if (lstatSync(file).isSymbolicLink()) throw new HttpError(403, 'Reference symlinks are not allowed')
    }
    const resolved = realpathSync(file)
    if (!isWithin(base, resolved)) throw new HttpError(403, 'Reference is outside allowed roots')
    return resolved
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'Reference path is unavailable')
  }
}

/** Resolve administrator-configured files without following symlinked parents or SQLite sidecars. */
export function configuredFile(path, { createParent = false, sqlite = false } = {}) {
  if (typeof path !== 'string' || !path || path.includes('\0') || path.split(/[/\\]/).includes('..')) {
    throw new Error('Expected a file path without traversal')
  }
  const full = resolve(path)
  const base = parse(full).root
  let parent = base
  for (const part of relative(base, dirname(full)).split(sep).filter(Boolean)) {
    parent = join(parent, part)
    if (createParent) {
      try { mkdirSync(parent, { mode: 0o700 }) } catch (error) { if (error.code !== 'EEXIST') throw error }
    }
    if (!lstatSync(parent).isDirectory()) throw new Error('Configured file parent must be a real directory')
  }
  for (const suffix of sqlite ? ['', '-wal', '-shm', '-journal'] : ['']) {
    try {
      if (!lstatSync(full + suffix).isFile()) throw new Error('Configured files must be regular files without symlinks')
    } catch (error) { if (!createParent || error.code !== 'ENOENT') throw error }
  }
  return join(realpathSync(parent), parse(full).base)
}
