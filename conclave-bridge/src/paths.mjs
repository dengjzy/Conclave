import { lstat, mkdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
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

export async function makeChildDirectory(parent, name) {
  const path = join(parent, name)
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  if (!(await lstat(path)).isDirectory()) throw new Error(`Not a real directory: ${name}`)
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
