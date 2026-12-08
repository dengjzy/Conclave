import { z } from 'zod'

const UNSEEN_KEY = 'conclave.unseen'
const TABS_KEY = 'conclave.open-tabs'
const UNSEEN_LIMIT = 200
const Unseen = z.record(z.string(), z.literal(true))
const TabsBySpace = z.record(z.string(), z.array(z.string()))

type UnseenLines = Readonly<z.infer<typeof Unseen>>
type Tabs = z.infer<typeof TabsBySpace>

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

export function loadOpenTabs(): Tabs {
  const stored = TabsBySpace.safeParse(read(TABS_KEY))
  return stored.success ? Object.fromEntries(Object.entries(stored.data).map(([spaceId, ids]) => [spaceId, [...new Set(ids)]])) : {}
}

export function saveOpenTabs(tabs: Tabs): void {
  write(TABS_KEY, tabs)
}
