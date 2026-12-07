import type { RpcParams } from '@conclave/protocol'

type FolderBrowserScope = Pick<RpcParams<'fs.listDirectories'>, 'nodeId' | 'spaceId'>

function folderPathRoot(path: string): string {
  return /^[a-z]:[\\/]|^\\\\[^\\]+\\[^\\]+\\?|^\//i.exec(path)?.[0] ?? ''
}

export function folderBreadcrumbs(path: string): { name: string; path: string }[] {
  if (!path) return []
  const root = folderPathRoot(path)
  const parts = path.slice(root.length).split(path.includes('\\') && root !== '/' ? /[\\/]/ : '/').filter(Boolean)
  const crumbs = root ? [{ name: root, path: root }] : []
  let parent = root
  for (const name of parts) {
    parent = joinFolderPath(parent, name)
    crumbs.push({ name, path: parent })
  }
  return crumbs
}

function joinFolderPath(parent: string, name: string): string {
  const separator = parent.includes('\\') && folderPathRoot(parent) !== '/' ? '\\' : '/'
  return parent && !parent.endsWith(separator) ? parent + separator + name : parent + name
}

export function directoryListingParams(path: string | undefined, scope: FolderBrowserScope): RpcParams<'fs.listDirectories'> {
  return path?.trim() ? { ...scope, path } : scope
}

export function createDirectoryParams(current: string, name: string, scope: FolderBrowserScope): RpcParams<'fs.createDirectory'> | null {
  const child = name.trim()
  if (!current || !child || child === '.' || child === '..' || /[\\/]/.test(child)) return null
  return { ...scope, path: joinFolderPath(current, child) }
}
