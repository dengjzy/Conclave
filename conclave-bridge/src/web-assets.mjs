import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { HttpError } from './http.mjs'
import { localArtifact } from './paths.mjs'

const root = fileURLToPath(new URL('../web/', import.meta.url))
const types = { js: 'text/javascript', css: 'text/css', html: 'text/html' }
export async function serveWorkbench(path, response) {
  const name = path === '/' ? 'index.html' : /^\/(assets\/[\w.-]+\.(?:css|js))$/.exec(path)?.[1]
  if (!name) return false
  let body
  try {
    body = await readFile(await localArtifact(root, 'dist/' + name))
  } catch (err) {
    if (err.code === 'ENOENT' && path === '/')
      throw new HttpError(503, 'Build the Bridge client with pnpm --dir conclave-bridge/web-app build')
    throw new HttpError(404, 'Asset not found')
  }
  response.writeHead(200, {
    'Content-Type': types[name.split('.').at(-1)] + '; charset=utf-8',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': path === '/' ? 'no-cache' : 'public, max-age=31536000, immutable',
  })
  response.end(body)
  return true
}
