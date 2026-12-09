import { z } from 'zod'

const UNSEEN_KEY = 'conclave.unseen'
const UNSEEN_LIMIT = 200
const Unseen = z.record(z.string(), z.literal(true))

type UnseenLines = Readonly<z.infer<typeof Unseen>>

function read(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') }
  catch { return null }
}

function write(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)) }
  catch { /* The workbench also works without browser storage. */ }
}

export function boundedUnseen(unseen: UnseenLines): UnseenLines {
  const entries = Object.entries(unseen)
  return entries.length > UNSEEN_LIMIT ? Object.fromEntries(entries.slice(-UNSEEN_LIMIT)) : unseen
}

export function loadUnseen(): UnseenLines {
  const stored = Unseen.safeParse(read(UNSEEN_KEY))
  return stored.success ? boundedUnseen(stored.data) : {}
}

export function saveUnseen(unseen: UnseenLines): void {
  write(UNSEEN_KEY, boundedUnseen(unseen))
}
