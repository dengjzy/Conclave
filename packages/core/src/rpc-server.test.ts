import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { rpcSchemas } from '@conclave/protocol'
import { startRpcServer, type RpcHandlers, type RpcServer } from './rpc-server'
import { openFilePreview } from './file-preview'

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

  it('uses the paired node for an absolute Windows path and enforces viewer-side HTTP policy', async () => {
    const file = 'D:\\Peer files\\shot %20#1.png'
    const remotePreview = vi.fn(async () => new Response(PNG, { headers: {
      'content-length': String(PNG.length), 'content-security-policy': 'sandbox', 'content-type': 'text/html', 'set-cookie': 'peer=private'
    } }))
    const viewer = await startRpcServer({ port: 0, token: TOKEN, handlers, remotePreview })
    try {
      const url = preview(viewer, file, '&nodeId=peer&spaceId=work')
      expect((await fetch(url)).status).toBe(401)
      const headers = { cookie: `conclave_token=${TOKEN}` }
      expect((await fetch(url, { method: 'POST', headers })).status).toBe(405)
      expect(remotePreview).not.toHaveBeenCalled()
      const result = await fetch(url, { headers })
      expect(remotePreview).toHaveBeenCalledWith({ path: file, nodeId: 'peer', spaceId: 'work' }, 'GET', expect.any(AbortSignal), false)
      expect(result.status).toBe(200)
      expect(result.headers.get('content-type')).toBe('image/png')
      expect(result.headers.get('content-security-policy')).toContain('sandbox')
      expect(result.headers.get('cache-control')).toBe('no-store')
      expect(result.headers.get('x-content-type-options')).toBe('nosniff')
      expect(result.headers.has('set-cookie')).toBe(false)
      expect(Buffer.from(await result.arrayBuffer())).toEqual(PNG)
    } finally {
      await viewer.close()
    }
  })

  it('requires a bounded identity representation from the peer', async () => {
    const remotePreview = vi.fn<() => Promise<Response>>()
    const viewer = await startRpcServer({ port: 0, token: TOKEN, handlers, remotePreview, previewLimitBytes: 8 })
    try {
      const url = preview(viewer, image, `&nodeId=peer&token=${TOKEN}`)
      const sandbox = { 'content-security-policy': 'sandbox' }
      remotePreview.mockResolvedValueOnce(new Response(PNG, { headers: { ...sandbox, 'content-length': String(PNG.length) } }))
      expect((await fetch(url)).status).toBe(413)
      remotePreview.mockResolvedValueOnce(new Response(PNG, { headers: sandbox }))
      expect((await fetch(url)).status).toBe(502)
      remotePreview.mockResolvedValueOnce(new Response(PNG, { headers: { ...sandbox, 'content-length': '1', 'content-encoding': 'gzip' } }))
      expect((await fetch(url)).status).toBe(502)
      remotePreview.mockResolvedValueOnce(new Response('<html/>', { headers: { 'content-type': 'text/html', 'content-length': '7' } }))
      expect((await fetch(url)).status).toBe(502)
      remotePreview.mockResolvedValueOnce(new Response('private peer error', { status: 401 }))
      const denied = await fetch(url)
      expect(denied.status).toBe(502)
      expect(await denied.json()).toEqual({ error: 'node-preview-failed' })
    } finally {
      await viewer.close()
    }
  })

  it('stops streaming when the peer body disagrees with its advertised length', async () => {
    for (const actual of [7, 9]) {
      const read = await openFilePreview({ path: '/peer.png', nodeId: 'peer' }, 'GET', 8, async () =>
        new Response(Buffer.alloc(actual), { headers: { 'content-security-policy': 'sandbox', 'content-length': '8' } }))
      if (!read.body) throw new Error('Expected a preview body')
      await expect(buffer(read.body)).rejects.toMatchObject({ reason: 'node-preview-failed' })
    }
  })
})
