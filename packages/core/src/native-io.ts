import { spawn } from 'node:child_process'
import { Sha256 } from '@conclave/protocol'
import { resolveNativeBinary } from '@conclave/protocol/node'
import { z } from 'zod'

export type FileScanRoot = { root: string; depth: number; suffixes: readonly string[] }

const FileCandidate = z.object({ file: z.string(), mtimeMs: z.number(), size: z.number().int().nonnegative() })
export type FileCandidate = z.infer<typeof FileCandidate>
const ScanResponse = z.object({ roots: z.array(z.array(FileCandidate)) })
const HashResponse = z.object({ sha256: Sha256 })
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024

export async function scanNativeFiles(roots: readonly FileScanRoot[]): Promise<FileCandidate[][] | null> {
  const response = ScanResponse.safeParse(await requestNativeIo('scan-files', { roots })).data
  return response?.roots.length === roots.length ? response.roots : null
}

export async function hashNativeFile(file: string): Promise<string | null> {
  const response = HashResponse.safeParse(await requestNativeIo('hash-file', { file })).data
  return response?.sha256 ?? null
}

async function requestNativeIo(command: 'scan-files' | 'hash-file', args: object): Promise<unknown> {
  const binary = resolveNativeBinary('conclave-io')
  if (!binary) return null
  return new Promise((resolve) => {
    const child = spawn(binary, [command], {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, signal: AbortSignal.timeout(30_000)
    })
    const chunks: Buffer[] = []
    let bytes = 0
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_RESPONSE_BYTES) child.kill()
      else chunks.push(chunk)
    })
    child.stdin.on('error', () => resolve(null))
    child.stdout.on('error', () => resolve(null))
    child.on('error', () => resolve(null))
    child.on('close', (code) => {
      if (code !== 0 || bytes > MAX_RESPONSE_BYTES) { resolve(null); return }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        resolve(null)
      }
    })
    child.stdin.end(JSON.stringify(args))
  }).catch(() => null)
}
