import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { pruneTranscripts, retentionPreview, transcriptCandidates } from './transcript-retention'

it('previews only aged standalone provider files and rechecks identity before reclaiming bytes', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'conclave-retention-'))
  try {
    const logs = path.join(root, 'logs')
    mkdirSync(logs)
    mkdirSync(path.join(logs, 'worktree'))
    writeFileSync(path.join(logs, 'worktree/.git'), 'gitdir: ../git')
    const make = (name: string, age = 100) => {
      const file = path.join(logs, name)
      writeFileSync(file, 'abcdef')
      const stamp = (Date.now() - age * 86400000) / 1000
      utimesSync(file, stamp, stamp)
      return { file, cwd: root, sessionId: name, modifiedAt: stamp * 1000, startedAt: 0,
        agent: 'claude' as const, title: name, firstPrompt: name, named: false }
    }
    const rows = [make('old'), make('linked'), make('worktree/stale'), make('new', 1), make('../outside')]
    const alias = path.join(logs, 'alias')
    symlinkSync(rows[4]!.file, alias)
    rows.push({ ...rows[0]!, file: alias })
    const origin = { agent: 'claude' as const, transcripts: { retentionRoot: () => logs, scan: async () => [],
      read: async () => ({ entries: [], messages: [] }) } }
    const scan = () => transcriptCandidates(rows, [origin], new Set(['claude:linked']), 30)
    const preview = retentionPreview(scan())
    expect(preview).toMatchObject({ count: 1, bytes: 6 })
    writeFileSync(rows[0]!.file, 'replaced')
    expect(() => pruneTranscripts(scan(), preview.fingerprint)).toThrow('cleanup-preview-changed')
    rows[0] = make('old')
    const candidates = scan()
    expect(pruneTranscripts(candidates, retentionPreview(candidates).fingerprint)).toEqual({ bytes: 6, removed: 1 })
    expect(readFileSync(rows[2]!.file, 'utf8')).toBe('abcdef')
    expect(readFileSync(alias, 'utf8')).toBe('abcdef')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
