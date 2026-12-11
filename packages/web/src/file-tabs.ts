import { create } from 'zustand'
import { spaceIdOf, type Conversation, type ResolvedFile, type RpcParams } from '@conclave/protocol'

// The folders the files panel shows, and the conversation they came from when there is one: a
// core without project-files reads files only through a conversation.
export type FileNodeScope = Pick<RpcParams<'files.read'>, 'nodeId' | 'spaceId'>
export type FileScope = FileNodeScope & { conversationId: string | null; roots: readonly string[] }

export function conversationFileScope(conversation: Conversation, roots: readonly string[], remoteWorkspace: boolean) {
  const { id: conversationId, nodeId } = conversation
  if (!nodeId || nodeId === 'local') return { conversationId, roots }
  if (!remoteWorkspace || conversation.nodeOffline) return null
  return { conversationId, roots, nodeId, spaceId: spaceIdOf(conversation) }
}

// Open files belong to the folders, so chats on the same checkout share them; a chat with no
// project folder of its own keeps its own.
export function fileScopeKey(scope: FileScope): string {
  if (scope.nodeId && scope.nodeId !== 'local' && scope.roots.length) return ['node', scope.nodeId, scope.spaceId, ...scope.roots].join('\0')
  return scope.roots.length ? scope.roots.join('\0') : `conversation:${scope.conversationId ?? ''}`
}

export function fileScopeParams({ conversationId, roots, nodeId, spaceId }: FileScope) {
  const target = nodeId ? { nodeId, spaceId } : {}
  return conversationId ? { ...target, conversationId } : { ...target, roots: [...roots] }
}

// `dirty`: the editor holds changes not saved to disk.
export type FileTab = { file: ResolvedFile; line: number | null; reveal: number; scrollTop: number; scrollLeft: number; dirty: boolean; preview: boolean }
// `expanded` lists the open folders of the file tree; null until the user folds one, when every project is open.
export type FileTabs = { tabs: FileTab[]; active: string | null; wrap: boolean; tree: boolean; expanded: string[] | null }
export const EMPTY_FILE_TABS: FileTabs = { tabs: [], active: null, wrap: true, tree: true, expanded: null }
export const useFileTabs = create<Record<string, FileTabs>>()(() => ({}))

export function openedFile(state: FileTabs, file: ResolvedFile, line: number | null): FileTabs {
  const existing = state.tabs.find((tab) => tab.file.path === file.path)
  const tab: FileTab = { file, line, reveal: (existing?.reveal ?? 0) + 1, scrollTop: existing?.scrollTop ?? 0, scrollLeft: existing?.scrollLeft ?? 0, dirty: existing?.dirty ?? false, preview: line === null && (existing?.preview ?? /\.svg$/i.test(file.path)) }
  return { ...state, active: file.path, tabs: existing ? state.tabs.map((each) => each.file.path === file.path ? tab : each) : [...state.tabs, tab] }
}

export function closedFile(state: FileTabs, path: string): FileTabs {
  const index = state.tabs.findIndex((tab) => tab.file.path === path)
  const tabs = state.tabs.filter((tab) => tab.file.path !== path)
  return { ...state, tabs, active: state.active === path ? (tabs[Math.min(index, tabs.length - 1)]?.file.path ?? null) : state.active }
}

export function markedDirty(state: FileTabs, path: string, dirty: boolean): FileTabs {
  return state.tabs.some((tab) => tab.file.path === path && tab.dirty !== dirty)
    ? { ...state, tabs: state.tabs.map((tab) => tab.file.path === path ? { ...tab, dirty } : tab) } : state
}

export function expandedFolders(state: FileTabs, roots: readonly string[]): readonly string[] {
  return state.expanded ?? roots
}

export function toggledFolder(state: FileTabs, roots: readonly string[], folder: string): FileTabs {
  const expanded = expandedFolders(state, roots)
  return { ...state, expanded: expanded.includes(folder) ? expanded.filter((each) => each !== folder) : [...expanded, folder] }
}

// Opens `folder` and the folders from its project down to it, so the tree shows what is inside.
export function revealedFolder(state: FileTabs, roots: readonly string[], folder: string): FileTabs {
  const root = [...roots].sort((a, b) => b.length - a.length).find((root) => folder === root || (folder.startsWith(root) && /^[\\/]/.test(folder.slice(root.length))))
  if (!root) return state
  const separator = folder.charAt(root.length)
  const wanted = [root]
  if (folder !== root) for (const part of folder.slice(root.length + 1).split(separator)) wanted.push(`${wanted.at(-1)}${separator}${part}`)
  const expanded = expandedFolders(state, roots)
  const missing = wanted.filter((each) => !expanded.includes(each))
  return missing.length === 0 ? state : { ...state, expanded: [...expanded, ...missing] }
}

export function revealedFile(state: FileTabs, roots: readonly string[], file: string): FileTabs {
  const end = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))
  return end > 0 ? revealedFolder(state, roots, file.slice(0, end)) : state
}

export function updateFileTabs(id: string, change: (state: FileTabs) => FileTabs): void {
  if (!id) return
  useFileTabs.setState((state) => {
    const before = state[id] ?? EMPTY_FILE_TABS
    const next = change(before)
    return next === before ? state : { [id]: next }
  })
}

export function forgetFileTabs(id: string): void {
  const { [id]: _deleted, ...kept } = useFileTabs.getState()
  useFileTabs.setState(kept, true)
  for (const key of drafts.keys()) if (key.startsWith(`${id}\0`)) drafts.delete(key)
}

// Unsaved edits of a tab whose editor is not showing, with the disk text and mtime they started from.
export type FileDraft = { text: string; base: string; mtimeMs: number | null }
const drafts = new Map<string, FileDraft>()

export function fileDraft(id: string, path: string): FileDraft | undefined {
  return drafts.get(`${id}\0${path}`)
}

export function keepFileDraft(id: string, path: string, draft: FileDraft): void {
  drafts.set(`${id}\0${path}`, draft)
}

export function dropFileDraft(id: string, path: string): void {
  drafts.delete(`${id}\0${path}`)
}

export function saveFileScroll(id: string, path: string, scrollTop: number, scrollLeft: number): void {
  updateFileTabs(id, (state) => state.tabs.some((tab) => tab.file.path === path && (tab.scrollTop !== scrollTop || tab.scrollLeft !== scrollLeft))
    ? { ...state, tabs: state.tabs.map((tab) => tab.file.path === path ? { ...tab, scrollTop, scrollLeft } : tab) } : state)
}
