import { createHash } from 'node:crypto'
import { existsSync, lstatSync, realpathSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import type { AgentKind } from '@conclave/protocol'
import type { TranscriptSummary } from './agent-transcripts'
import type { TranscriptOrigin } from './session-imports'
import { Rejection } from './rejection'

type Candidate = { agent: AgentKind; sessionId: string; file: string; bytes: number; stamp: string }
const DAY = 86_400_000

function candidate(file: string, root: string, cutoff: number) {
  try {
    const canonical = realpathSync(root)
    const relative = path.relative(root, file)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return
    const resolved = path.join(canonical, relative)
    if (realpathSync(file) !== resolved) return
    const stat = lstatSync(resolved, { bigint: true })
    if (!stat.isFile() || stat.nlink !== 1n || Number(stat.mtimeMs) >= cutoff) return
    for (let dir = path.dirname(resolved); ; dir = path.dirname(dir)) {
      if (existsSync(path.join(dir, '.git'))) return
      if (path.dirname(dir) === dir) break
    }
    return { file: resolved, bytes: Number(stat.size), stamp: [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join('/') }
  } catch { return }
}

export function transcriptCandidates(found: readonly (TranscriptSummary & { agent: AgentKind })[], origins: readonly TranscriptOrigin[],
  protectedSessions: ReadonlySet<string>, days: number) {
  const roots = new Map(origins.map(o => [o.agent, o.transcripts.retentionRoot?.()]))
  const candidates: Candidate[] = []
  const cutoff = Date.now() - days * DAY
  for (const item of [...found].sort((a, b) => a.modifiedAt - b.modifiedAt || a.file.localeCompare(b.file))) {
    const root = roots.get(item.agent)
    if (!root || item.modifiedAt >= cutoff || protectedSessions.has(item.agent + ':' + item.sessionId)) continue
    const file = candidate(item.file, root, cutoff)
    if (file) candidates.push({ agent: item.agent, sessionId: item.sessionId, ...file })
    if (candidates.length === 100) break
  }
  return candidates
}

export function retentionPreview(candidates: Candidate[]) {
  return { count: candidates.length, bytes: candidates.reduce((sum, c) => sum + c.bytes, 0),
    fingerprint: createHash('sha256').update(JSON.stringify(candidates)).digest('hex') }
}

export function pruneTranscripts(candidates: Candidate[], fingerprint: string) {
  if (retentionPreview(candidates).fingerprint !== fingerprint) throw new Rejection('cleanup-preview-changed')
  let removed = 0
  let bytes = 0
  for (const file of candidates) {
    // Immediately before unlink, verify this is still the single-link file that was reviewed.
    const current = candidate(file.file, path.dirname(file.file), Date.now())
    if (!current || current.stamp !== file.stamp) continue
    try { unlinkSync(file.file) } catch { continue }
    removed++
    bytes += file.bytes
  }
  return { removed, bytes }
}
