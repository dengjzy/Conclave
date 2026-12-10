import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearCachedAgentCatalogs, loadCachedAgentCatalog, loadCachedAgentCatalogs, saveCachedAgentCatalog } from './agent-catalog-cache'

const storage = new Map<string, string>()
const key = 'conclave.agentCatalogsByNode'
const catalog = (id: string) => ({ models: [{ id, label: id, isDefault: true, description: null, efforts: [] }] })

beforeEach(() => {
  storage.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key)
  })
})
afterEach(() => vi.unstubAllGlobals())

it('persists independent catalogs per node and agent', () => {
  saveCachedAgentCatalog('local', 'antigravity', catalog('local-model'))
  saveCachedAgentCatalog('dell', 'antigravity', catalog('remote-model'))
  saveCachedAgentCatalog('dell', 'codex', catalog('another-model'))
  expect(JSON.parse(storage.get(key) ?? '{}')).toEqual({
    'local:antigravity': catalog('local-model'), 'dell:antigravity': catalog('remote-model'), 'dell:codex': catalog('another-model')
  })
  expect(loadCachedAgentCatalog('dell', 'antigravity')).toEqual(catalog('remote-model'))
  expect(loadCachedAgentCatalog('local', 'codex')).toBeNull()
  clearCachedAgentCatalogs()
  expect(loadCachedAgentCatalogs()).toEqual({})
})

it('recovers from corrupted storage and skips only entries that fail validation', () => {
  storage.set(key, '{bad json')
  expect(loadCachedAgentCatalog('local', 'codex')).toBeNull()
  saveCachedAgentCatalog('local', 'codex', catalog('valid'))
  expect(loadCachedAgentCatalog('local', 'codex')).toEqual(catalog('valid'))
  storage.set(key, JSON.stringify({ 'local:codex': { models: ['bad'] }, 'dell:codex': catalog('valid') }))
  expect(loadCachedAgentCatalog('local', 'codex')).toBeNull()
  expect(loadCachedAgentCatalogs()).toEqual({ 'dell:codex': catalog('valid') })
})

it('keeps storage optional', () => {
  vi.stubGlobal('localStorage', undefined)
  expect(loadCachedAgentCatalog('local', 'codex')).toBeNull()
  expect(() => saveCachedAgentCatalog('local', 'codex', catalog('valid'))).not.toThrow()
  expect(() => clearCachedAgentCatalogs()).not.toThrow()
})
