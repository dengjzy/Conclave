import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpRegistryService } from './acp-registry'

const tempDirs: string[] = []
const servers: http.Server[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeArchive(binName: string, content: string): { bytes: Buffer; sha256: string } {
  const stage = makeTempDir('conclave-acp-pkg-')
  const binDir = path.join(stage, 'bin')
  mkdirSync(binDir, { recursive: true })
  const script = path.join(binDir, binName)
  writeFileSync(script, content)
  chmodSync(script, 0o755)
  const tgz = path.join(stage, 'pkg.tar.gz')
  execFileSync('tar', ['-czf', tgz, '-C', stage, 'bin'])
  const bytes = Buffer.from(execFileSync('cat', [tgz]))
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return { bytes, sha256 }
}

async function startServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<string> {
  const server = http.createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('unexpected address')
  return `http://127.0.0.1:${address.port}`
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('AcpRegistryService', () => {
  it('fetches registry, installs binary with sha256 verification, updates version, and uninstalls', async () => {
    const v1 = makeArchive('demo-acp', '#!/usr/bin/env sh\necho "v1"\n')
    const v2 = makeArchive('demo-acp', '#!/usr/bin/env sh\necho "v2"\n')
    let activeVersion = '1.0.0'
    let baseUrl = ''

    baseUrl = await startServer((req, res) => {
      if (req.url === '/registry.json') {
        const archive = activeVersion === '1.0.0' ? v1 : v2
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          version: '1',
          agents: [
            {
              id: 'demo-agent',
              name: 'Demo ACP Agent',
              version: activeVersion,
              description: 'Test registry agent',
              distribution: {
                binary: {
                  'linux-x86_64': {
                    archive: `${baseUrl}/demo-${activeVersion}.tar.gz`,
                    cmd: './bin/demo-acp',
                    args: ['--acp'],
                    sha256: archive.sha256
                  }
                }
              }
            },
            {
              id: 'npx-agent',
              name: 'Npx ACP Agent',
              version: '0.2.0',
              description: 'Npx agent',
              distribution: {
                npx: { package: '@example/acp@0.2.0', args: ['--stdio'] }
              }
            }
          ]
        }))
        return
      }
      if (req.url === '/demo-1.0.0.tar.gz') {
        res.writeHead(200)
        res.end(v1.bytes)
        return
      }
      if (req.url === '/demo-2.0.0.tar.gz') {
        res.writeHead(200)
        res.end(v2.bytes)
        return
      }
      res.writeHead(404)
      res.end()
    })

    const toolsDir = makeTempDir('conclave-acp-tools-')
    const service = new AcpRegistryService(toolsDir, {
      registryUrl: `${baseUrl}/registry.json`,
      platformKey: 'linux-x86_64'
    })

    const found = await service.search({ query: 'demo' })
    expect(found).toHaveLength(1)
    expect(found[0]?.supportedOnCurrentPlatform).toBe(true)
    expect(found[0]?.distributionKinds).toEqual(['binary'])

    const installed = await service.install('demo-agent')
    expect(installed.version).toBe('1.0.0')
    expect(existsSync(installed.command)).toBe(true)
    const launch = await service.launchCommand('demo-agent')
    expect(launch.command).toBe(installed.command)
    expect(launch.args).toEqual(['--acp'])

    const driver = service.createDriver('demo-agent', 'Demo ACP Agent', 'stage-1', { cwd: toolsDir, extraDirs: [], resume: null })
    expect(driver.due().length).toBeGreaterThan(0)

    activeVersion = '2.0.0'
    const updated = await service.update('demo-agent')
    expect(updated.version).toBe('2.0.0')
    expect(existsSync(updated.command)).toBe(true)

    await service.uninstall('demo-agent')
    expect(await service.list()).toHaveLength(0)
  })

  it('rejects archives whose sha256 checksum does not match', async () => {
    const pkg = makeArchive('bad-acp', '#!/usr/bin/env sh\necho "bad"\n')
    let baseUrl = ''
    baseUrl = await startServer((req, res) => {
      if (req.url === '/registry.json') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          agents: [
            {
              id: 'bad-agent',
              name: 'Bad Agent',
              version: '1.0.0',
              distribution: {
                binary: {
                  'linux-x86_64': {
                    archive: `${baseUrl}/bad.tar.gz`,
                    cmd: './bin/bad-acp',
                    sha256: '0'.repeat(64)
                  }
                }
              }
            }
          ]
        }))
        return
      }
      res.writeHead(200)
      res.end(pkg.bytes)
    })

    const service = new AcpRegistryService(makeTempDir('conclave-acp-bad-'), {
      registryUrl: `${baseUrl}/registry.json`,
      platformKey: 'linux-x86_64'
    })
    await expect(service.install('bad-agent')).rejects.toThrow(/SHA-256/)
    expect(await service.list()).toHaveLength(0)
  })
})
