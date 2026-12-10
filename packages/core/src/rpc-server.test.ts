import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { rpcSchemas } from '@conclave/protocol'
import { startRpcServer, type RpcHandlers, type RpcServer } from './rpc-server'

const TOKEN = 'preview-token'
// A 1×1 PNG: enough for an image element, and its header is what the browser trusts.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')

const handlers = Object.fromEntries(
  Object.keys(rpcSchemas).map((method) => [method, () => { throw new Error(`${method} is not stubbed`) }])
) as unknown as RpcHandlers

async function start(limit?: number): Promise<RpcServer> {
  return startRpcServer({ port: 0, token: TOKEN, handlers, previewLimitBytes: limit })
}

const preview = (server: RpcServer, file: string, query = '') =>
  `http://127.0.0.1:${server.port}/api/preview?path=${encodeURIComponent(file)}${query}`

describe('GET /api/preview', () => {
  let root: string
  let server: RpcServer
  let image: string
  let directory: string

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'conclave-http-preview-'))
    image = path.join(root, 'shot #1.png')
    await writeFile(image, PNG)
    directory = path.join(root, 'folder')
    await mkdir(directory)
    server = await start()
  })

  afterAll(async () => {
    await server.close()
    await rm(root, { recursive: true, force: true })
  })

  it('serves an image to a Bearer token, a URL token or the session cookie', async () => {
    const bearer = await fetch(preview(server, image), { headers: { authorization: `Bearer ${TOKEN}` } })
    expect(bearer.status).toBe(200)
    expect(bearer.headers.get('content-type')).toBe('image/png')
    expect(bearer.headers.get('cache-control')).toBe('no-store')
    expect(bearer.headers.get('x-content-type-options')).toBe('nosniff')
    expect(bearer.headers.get('content-security-policy')).toContain('sandbox')
    expect(Buffer.from(await bearer.arrayBuffer())).toEqual(PNG)

    const query = await fetch(preview(server, image, `&token=${TOKEN}`))
    expect(query.status).toBe(200)
    expect(query.headers.get('content-type')).toBe('image/png')

    const cookie = await fetch(preview(server, image), { headers: { cookie: `other=1; conclave_token=${TOKEN}` } })
    expect(cookie.status).toBe(200)
  })

  it('refuses a request without a token, with a wrong one, or with a wrong cookie', async () => {
    for (const headers of [{}, { authorization: 'Bearer nope' }, { cookie: 'conclave_token=nope' }]) {
      const response = await fetch(preview(server, image), { headers })
      expect(response.status).toBe(401)
    }
    expect((await fetch(preview(server, image, '&token=nope'))).status).toBe(401)
  })

  it('reports a missing file and a directory as not found', async () => {
    expect((await fetch(preview(server, path.join(root, 'gone.png'), `&token=${TOKEN}`))).status).toBe(404)
    expect((await fetch(preview(server, directory, `&token=${TOKEN}`))).status).toBe(404)
  })

  it('rejects a relative path and a path carrying a NUL byte', async () => {
    expect((await fetch(preview(server, 'relative.png', `&token=${TOKEN}`))).status).toBe(400)
    expect((await fetch(preview(server, path.join(root, 'shot\0.png'), `&token=${TOKEN}`))).status).toBe(400)
    expect((await fetch(`http://127.0.0.1:${server.port}/api/preview?token=${TOKEN}`)).status).toBe(400)
  })

  it('types a page and an unknown extension for the browser', async () => {
    const html = path.join(root, 'page.html')
    await writeFile(html, '<p>preview</p>')
    const page = await fetch(preview(server, html, `&token=${TOKEN}`))
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'")

    const unknown = path.join(root, 'blob.zzz')
    await writeFile(unknown, 'x')
    expect((await fetch(preview(server, unknown, `&token=${TOKEN}`))).headers.get('content-type')).toBe('application/octet-stream')
  })

  it('refuses a file above the limit', async () => {
    const small = await start(8)
    try {
      const response = await fetch(preview(small, image, `&token=${TOKEN}`))
      expect(response.status).toBe(413)
    } finally {
      await small.close()
    }
  })
})
