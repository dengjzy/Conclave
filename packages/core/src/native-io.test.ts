import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { resolveNativeBinary } from '@conclave/protocol/node'
import { expect, it, vi } from 'vitest'
import { findFilesIn } from './agent-transcripts'
import { hashNativeFile, scanNativeFiles } from './native-io'
import { createHash } from 'node:crypto'

function expectsNativeIo(): boolean {
  return Boolean(resolveNativeBinary('conclave-io'))
}

it('discovers the same transcript paths and metadata with the sidecar and TypeScript', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'conclave-native-io-'))
  try {
    const nested = path.join(root, 'nested')
    await mkdir(nested)
    const file = path.join(nested, '中文😀.jsonl')
    const packed = path.join(root, 'packed.jsonl.zst')
    await Promise.all([
      writeFile(file, '{}\n'), writeFile(packed, 'packed'),
      writeFile(path.join(root, 'other.JSONL.ZST'), 'skip'), writeFile(path.join(root, 'script.js'), 'skip')
    ])
    const roots = [{ root, depth: 1, suffixes: ['.jsonl', '.jsonl.zst'] }, { root: nested, depth: 0, suffixes: ['.jsonl'] }]
    const wanted = (name: string) => /\.jsonl(?:\.zst)?$/.test(name)
    if (expectsNativeIo()) {
      const native = await scanNativeFiles(roots)
      expect(native?.map((files) => files.length)).toEqual([3, 1])
    }
    const selected = await findFilesIn(roots, wanted)
    vi.stubEnv('CONCLAVE_IO_BACKEND', 'typescript')
    const fallback = await findFilesIn(roots, wanted)
    const sorted = (result: typeof fallback) => result.map((files) => files.toSorted((a, b) => a.file.localeCompare(b.file)))
    expect(sorted(selected)).toEqual(sorted(fallback))
    expect(sorted(fallback).map((files) => files.map((item) => item.file))).toEqual([[file, packed], [file]])
  } finally {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

it('hashes Line artifacts and detects changed bytes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'conclave-native-hash-'))
  try {
    const bytes = Buffer.from('abc')
    const digest = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    const file = path.join(root, 'line.md')
    await writeFile(file, bytes)
    const hash = async () => await hashNativeFile(file) ?? createHash('sha256').update(await import('node:fs/promises').then(fs => fs.readFile(file))).digest('hex')
    expect(await hash()).toBe(digest)
    await writeFile(file, 'wrong contents')
    expect(await hash()).not.toBe(digest)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
