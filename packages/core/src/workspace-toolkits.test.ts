import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ExternalAppSpec, MatterInput, McpServer, ResourceInput, SkillRepo, ToolkitBundle, toolkitRpcMethods } from '@conclave/protocol'
import { CoreDatabase } from './core-database'
import { probeApp } from './external-apps'
import { NodeRegistry } from './node-registry'
import { WorkflowCatalog } from './workflow-catalog'
import { WorkspaceToolkits } from './workspace-toolkits'

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'conclave-app-watch-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const database = new CoreDatabase(path.join(root, 'conclave.db'))
  cleanup.push(() => database.close())
  const catalog = new WorkflowCatalog(database.database())
  const toolkits = new WorkspaceToolkits(catalog, new NodeRegistry(catalog.db))
  const output = path.join(root, 'renders')
  await mkdir(output)
  const resource = catalog.saveResource(ResourceInput.parse({ spaceId: 'default', label: 'Renders', kind: 'directory', uriOrPath: output, defaultAccess: 'read_only' }))
  const app = await toolkits.saveApp(ExternalAppSpec.parse({
    spaceId: 'default', id: 'comfyui', name: 'ComfyUI', kind: 'comfyui', launchUrl: 'http://127.0.0.1:8188',
    watchDirectory: { resourceId: resource.id }
  }))
  const scope = { spaceId: 'default', tabId: 'studio' }
  const bundle = ToolkitBundle.parse({ ...scope, id: 'edit', name: 'Edit', externalAppIds: [app.id] })
  const tools = { servers: [], repos: [] }
  toolkits.saveBundle(bundle, tools)
  return { root, output, resource, catalog, toolkits, scope, app, bundle, tools }
}

describe('workspace toolkits', () => {
  it('registers output hashes once, versions changed bytes and restores the owning tab on restart', async () => {
    const { output, catalog, toolkits, scope, resource, tools } = await fixture()
    const owner = catalog.saveMatter(MatterInput.parse({ ...scope, title: 'Night edit', stage: 'new', kind: 'topic' }))
    const context = { ...scope, matterId: owner.id }
    toolkits.mount({ ...context, id: 'edit', enabled: true })
    await writeFile(path.join(output, 'frame.png'), 'first')
    await Promise.all([toolkits.scan(), toolkits.scan()])
    await toolkits.scan()
    const restored = new WorkspaceToolkits(catalog, new NodeRegistry(catalog.db))
    expect(restored.list(context, tools).enabled).toEqual(['edit'])
    await writeFile(path.join(output, 'frame.png'), 'second')
    await restored.scan()
    const hashes = ['second','first'].map(value => createHash('sha256').update(value).digest('hex'))
    expect(restored.list(context, tools).outputs.map(a => a.digest)).toEqual(hashes)
    const artifacts = catalog.artifacts({ spaceId: 'default', matterId: owner.id })
    expect(artifacts).toHaveLength(2)
    expect(artifacts.find(a => a.revision === 2)).toMatchObject({ kind: 'media', revision: 2, digest: hashes[0], metadata: { resourceId: resource.id, relativePath: 'frame.png' } })
    restored.mount({ ...context, id: 'edit', enabled: false })
    await writeFile(path.join(output, 'other.json'), '{}')
    await restored.scan()
    expect(restored.list({ ...scope, tabId: 'unrelated' }, tools).outputs).toEqual([])
    expect(restored.list(context, tools).outputs).toHaveLength(2)
    restored.mount({ ...scope, tabId: 'session', id: 'edit', enabled: true })
    await restored.scan()
    expect(catalog.artifacts({ ...scope, tabId: 'session' })).toMatchObject([{ kind: 'media_bundle', workspaceTabId: 'session', matterId: null }])
    expect(restored.list({ ...scope, tabId: 'session' }, tools).outputs).toMatchObject([{ kind: 'media_bundle', matterId: null, relativePath: 'other.json' }])
  })

  it('checks the registered directory, its space and symlinks before reading bytes', async () => {
    const { root, output, resource, catalog, toolkits } = await fixture()
    const scope = { spaceId: 'default', directory: { resourceId: resource.id, relativePath: '.' } }
    await writeFile(path.join(root, 'outside.json'), '{"secret":true}')
    await symlink(path.join(root, 'outside.json'), path.join(output, 'linked.json'))
    await symlink(root, path.join(output, 'linked-folder'))
    expect((await toolkits.scanner.scan(scope)).files).toEqual([])
    expect(toolkitRpcMethods['externalApps.scanDirectory'].params.safeParse({ ...scope, directory: { ...scope.directory, relativePath: '../' } }).success).toBe(false)
    await expect(toolkits.scanner.scan({ ...scope, directory: { ...scope.directory, relativePath: 'linked-folder' } })).rejects.toMatchObject({ reason: 'app-watch-outside-directory' })
    catalog.saveSpace({ ...catalog.space('default'), id: 'second', name: 'Second' })
    await expect(toolkits.scanner.scan({ ...scope, spaceId: 'second' })).rejects.toMatchObject({ reason: 'app-watch-directory-unavailable' })
    expect(ExternalAppSpec.safeParse({ spaceId: 'default', name: 'Danger', id: 'bad', kind: 'other', launchUrl: 'javascript:void(0)' }).success).toBe(false)
  })

  it('resolves agent permissions and tab overrides against installed MCP and skills', async () => {
    const { toolkits, bundle, scope } = await fixture()
    const server = McpServer.parse({ name: 'media', enabled: true, agents: ['pi'], transport: { type: 'http', url: 'https://example.com', headerKeys: [] }, createdAt: 1, updatedAt: 1 })
    const repo = SkillRepo.parse({ id: 'studio', url: 'https://example.com/skills', commit: 'a'.repeat(40), previousCommit: null,
      installedAt: 1, updatedAt: 1, plugin: null, activation: { mode: 'selected', agents: ['pi'], skills: [] },
      skills: [{ name: 'edit', description: '', dir: 'edit', problem: null }] })
    const tools = { servers: [server], repos: [repo] }
    toolkits.saveBundle({ ...bundle, mcpServers: ['media'], skills: [{ repo: 'studio', skill: 'edit' }], spaceDefault: true }, tools)
    expect(toolkits.list({ ...scope, agent: 'pi' }, tools).tools.every(t => t.active)).toBe(true)
    expect(toolkits.list({ ...scope, agent: 'claude' }, tools).tools.every(t => !t.active)).toBe(true)
    toolkits.mount({ ...scope, id: bundle.id, enabled: false })
    expect(toolkits.list({ ...scope, agent: 'pi' }, tools).tools.find(t => t.name === 'edit')?.active).toBe(false)
    expect(toolkits.list({ ...scope, tabId: 'second' }, tools).enabled).toEqual([bundle.id])
    expect(() => toolkits.saveBundle({ ...bundle, externalAppIds: ['gone'] }, tools)).toThrow()
  })

  it('returns service queue metadata and a bounded offline status after the endpoint closes', async () => {
    const http = createServer((_request,response) => response.end(JSON.stringify({ queue_running: [1], queue_pending: [2], devices: [{ vram_free: 2 ** 30 }] })))
    await new Promise<void>(done => http.listen(0, '127.0.0.1', done))
    const address = http.address()
    if (!address || typeof address === 'string') throw Error('HTTP server is missing its port')
    const url = 'http://127.0.0.1:' + address.port
    try { expect(await probeApp(url)).toMatchObject({ status: 'busy', queue: 2, vram: '1.0 GiB free' }) }
    finally { await new Promise<void>(done => http.close(() => done())) }
    expect(await probeApp(url)).toMatchObject({ status: 'offline' })
  })
})
