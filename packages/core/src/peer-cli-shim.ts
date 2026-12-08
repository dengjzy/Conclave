import { randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PEER_CLI_ENV_KEYS = ['CONCLAVE_HOME', 'CONCLAVE_CONVERSATION_ID', 'CONCLAVE_BIN', 'CONCLAVE_PEER_TARGETS'] as const

export function resolveConclaveCliEntry(): string | null {
  const override = process.env.CONCLAVE_CLI_PATH
  const candidates = [
    ...(override ? [path.resolve(override)] : []),
    fileURLToPath(new URL('../../../bin/conclave.mjs', import.meta.url)),
    fileURLToPath(new URL('../../bin/conclave.mjs', import.meta.url))
  ]
  return candidates.find((candidate) => statSync(candidate, { throwIfNoEntry: false })?.isFile()) ?? null
}

function posixQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

export function ensurePeerCliShim(home: string, cliEntry: string): string {
  const dir = path.join(home, 'bin')
  const windows = process.platform === 'win32'
  const file = path.join(dir, windows ? 'conclave.cmd' : 'conclave')
  const content = windows
    ? `@echo off\r\n"${process.execPath}" "${cliEntry}" %*\r\n`
    : `#!/bin/sh\nexec ${posixQuote(process.execPath)} ${posixQuote(cliEntry)} "$@"\n`
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (lstatSync(file, { throwIfNoEntry: false })?.isFile() && readFileSync(file, 'utf8') === content) return dir

  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, content, { flag: 'wx', mode: 0o755 })
    if (!windows) chmodSync(temporary, 0o755)
    renameSync(temporary, file)
  } finally {
    rmSync(temporary, { force: true })
  }
  return dir
}

export function appendPathDir(currentPath: string | undefined, dir: string): string {
  if (!currentPath) return dir
  return currentPath.split(path.delimiter).includes(dir) ? currentPath : `${currentPath}${path.delimiter}${dir}`
}
