import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseDshBalance, readDshUsage } from './dsh-usage'

const ENDPOINT = 'https://api.deepseek.com/user/balance'
const KEY = 'sk-dsh-fixture-secret'
const response = {
  is_available: true,
  balance_infos: [{ currency: 'CNY', total_balance: '465.46', granted_balance: '5.46', topped_up_balance: '460.00' }]
}
const source = { id: 'official', name: 'DeepSeek 工作账号' }
describe('DSH balance', () => {
  let home: string
  const fetch = vi.fn<typeof globalThis.fetch>()
  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), 'conclave-dsh-usage-'))
    vi.stubEnv('DSH_HOME', home)
    vi.stubEnv('DEEPSEEK_API_KEY', '')
    fetch.mockReset().mockImplementation(async () => Response.json(response))
    vi.stubGlobal('fetch', fetch)
  })
  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  })
  const credentials = (key: string) => writeFile(path.join(home, '.credentials.yaml'), `version: 1\nrefs:\n  DEEPSEEK_API_KEY: ${key}\n`)
  const requestedKeys = () => fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization'))

  it('does not query when no DeepSeek credentials are configured', async () => {
    expect(await readDshUsage()).toEqual({ signedIn: false })
    expect(fetch).not.toHaveBeenCalled()
    expect(await readdir(home)).toEqual([])
  })

  it('resolves managed credentials before the environment and the home dotenv file, without changing them', async () => {
    const file = path.join(home, '.credentials.yaml')
    const dotenv = path.join(home, '.env')
    await credentials(KEY)
    await writeFile(dotenv, 'export DEEPSEEK_API_KEY="sk-home-fixture"\n')
    vi.stubEnv('DEEPSEEK_API_KEY', 'sk-environment-fixture')
    const before = await readFile(file, 'utf8')
    const beforeEnv = await readFile(dotenv, 'utf8')

    const reading = await readDshUsage()
    expect(reading).toMatchObject({ signedIn: true, windows: [], balances: [{ id: 'dsh:deepseek:CNY', name: 'DeepSeek', total: 465.46 }] })
    expect(requestedKeys()).toEqual([`Bearer ${KEY}`])
    expect(JSON.stringify(reading)).not.toContain(KEY)
    expect(await readFile(file, 'utf8')).toBe(before)
    expect(await readFile(dotenv, 'utf8')).toBe(beforeEnv)

    await rm(file)
    await readDshUsage()
    vi.stubEnv('DEEPSEEK_API_KEY', '')
    await readDshUsage()
    expect(requestedKeys()).toEqual([`Bearer ${KEY}`, 'Bearer sk-environment-fixture', 'Bearer sk-home-fixture'])
    expect(await readdir(home)).toEqual(['.env'])
    expect(await readFile(dotenv, 'utf8')).toBe(beforeEnv)
  })

  it.each(['', '# no saved API keys\n', '{}\n', 'version: 1\nrecords: {}\n', 'version: 1\nrefs: {}\n', 'version: 1\nrefs: null\n'])('uses fallback credentials for a valid empty managed store %j', async (raw) => {
    const file = path.join(home, '.credentials.yaml')
    await writeFile(file, raw)
    expect(await readDshUsage()).toEqual({ signedIn: false })
    expect(fetch).not.toHaveBeenCalled()
    vi.stubEnv('DEEPSEEK_API_KEY', KEY)
    await readDshUsage()
    expect(requestedKeys()).toEqual([`Bearer ${KEY}`])
    expect(await readFile(file, 'utf8')).toBe(raw)
  })

  it('queries only the official balance endpoint for native credentials', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', KEY)
    expect(await readDshUsage()).toMatchObject({ signedIn: true, balances: [{ id: 'dsh:deepseek:CNY' }] })
    expect(fetch).toHaveBeenCalledExactlyOnceWith(ENDPOINT, expect.objectContaining({ redirect: 'error' }))
  })

  it('uses an explicit DSH home instead of the default home', async () => {
    await writeFile(path.join(home, '.env'), 'DEEPSEEK_API_KEY=ignored')
    const explicit = await mkdtemp(path.join(home, 'account-'))
    await writeFile(path.join(explicit, '.env'), `DEEPSEEK_API_KEY=${KEY}\n`)
    await readDshUsage(explicit)
    expect(requestedKeys()).toEqual([`Bearer ${KEY}`])
  })

  it('rejects redirected responses instead of sending credentials to another host', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', KEY)
    fetch.mockResolvedValueOnce(Response.redirect('https://other.example'))
    await expect(readDshUsage()).rejects.toMatchObject({ code: 'request-failed' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each(['CONCLAVE_MODEL_PROVIDER_KEY', 'DSH_PROVIDER_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'DEEPSEEK_TOKEN', 'DSH_KEY', 'API_KEY'])('does not substitute %s for the native key', async (variable) => {
    vi.stubEnv(variable, KEY)
    expect(await readDshUsage()).toEqual({ signedIn: false })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps currency and availability explicit, including zero and negative balances', () => {
    expect(parseDshBalance({ is_available: false, balance_infos: [
      { currency: 'CNY', total_balance: '0.00', granted_balance: '0', topped_up_balance: '0' },
      { currency: 'USD', total_balance: '-0.01', granted_balance: '0', topped_up_balance: '-0.01' }
    ] }, source)).toEqual([
      { id: 'official:CNY', name: source.name, currency: 'CNY', total: 0, granted: 0, toppedUp: 0, available: false },
      { id: 'official:USD', name: source.name, currency: 'USD', total: -0.01, granted: 0, toppedUp: -0.01, available: false }
    ])
  })

  it.each(['', 'NaN', 'Infinity', '1e3', '12 dollars', '9'.repeat(400), 12, null])('rejects malformed money %j without returning a fabricated balance', (total_balance) => {
    expect(() => parseDshBalance({ ...response, balance_infos: [{ ...response.balance_infos[0], total_balance }] }, source)).toThrow('Invalid DeepSeek balance response')
  })

  it('rejects empty, duplicated and unknown currencies', () => {
    for (const balance_infos of [[], [...response.balance_infos, ...response.balance_infos], [{ ...response.balance_infos[0], currency: 'EUR' }]]) {
      expect(() => parseDshBalance({ ...response, balance_infos }, source)).toThrow('Invalid DeepSeek balance response')
    }
  })

  it.each([401, 403])('reports rejected credentials (%s) as api-key-rejected without exposing the response', async (status) => {
    vi.stubEnv('DEEPSEEK_API_KEY', KEY)
    fetch.mockResolvedValue(new Response(`rejected ${KEY}`, { status }))
    await expect(readDshUsage()).rejects.toMatchObject({ code: 'api-key-rejected', message: 'DeepSeek API key was rejected' })
  })

  it('redacts network errors, invalid JSON and malformed responses', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', KEY)
    fetch.mockRejectedValueOnce(new Error(`failed to send Bearer ${KEY}`))
    await expect(readDshUsage()).rejects.toMatchObject({ code: 'request-failed', message: 'DeepSeek balance request failed' })
    fetch.mockResolvedValueOnce(new Response(`{"key":"${KEY}"`))
    await expect(readDshUsage()).rejects.toMatchObject({ code: 'request-failed', message: 'Invalid DeepSeek balance response' })
    fetch.mockResolvedValueOnce(Response.json({ ...response, balance_infos: [{ ...response.balance_infos[0], total_balance: KEY }] }))
    await expect(readDshUsage()).rejects.toMatchObject({ code: 'request-failed', message: 'Invalid DeepSeek balance response' })
    fetch.mockResolvedValueOnce(new Response(`server echoed ${KEY}`, { status: 503 }))
    await expect(readDshUsage()).rejects.toMatchObject({ code: 'request-failed', message: 'DeepSeek balance endpoint answered 503' })
  })

  it.each([
    `version: 1\nrefs:\n  DEEPSEEK_API_KEY: [${KEY}\n`,
    `version: 99\nrefs:\n  DEEPSEEK_API_KEY: ${KEY}\n`,
    'version: 1\nrefs:\n  DEEPSEEK_API_KEY: 123\n',
    `version: 1\nrefs:\n  DEEPSEEK_API_KEY: !!js ${KEY}\n`
  ])('rejects malformed credential files without leaking their content or falling back to another account', async (raw) => {
    const file = path.join(home, '.credentials.yaml')
    await writeFile(file, raw)
    vi.stubEnv('DEEPSEEK_API_KEY', 'sk-environment-fixture')
    await expect(readDshUsage()).rejects.toMatchObject({ code: 'request-failed', message: 'Invalid DSH credentials file' })
    expect(fetch).not.toHaveBeenCalled()
    expect(await readFile(file, 'utf8')).toBe(raw)
  })
})
