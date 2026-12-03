import { randomUUID } from 'node:crypto'
import { activatedSkillNames, agentDescriptor, DEFAULT_SPACE_ID, ExternalAppSpec, LaunchRecipe, ToolkitBundle, ToolSelection,
  WatchedMedia, type AppFile, type AppHealth, type McpServer, type RpcParsedParams, type SkillRepo, type ToolkitContext,
  type ToolkitState } from '@conclave/protocol'
import { isCoreNode, type CoreNodeFederation } from './core-node-federation'
import { AppDirectoryScanner, probeApp } from './external-apps'
import { Rejection } from './rejection'
import { runInTransaction } from './sqlite-transaction'
import type { WorkflowCatalog } from './workflow-catalog'
import type { NodeMesh } from './node-mesh'

type Tools = { servers: readonly McpServer[]; repos: readonly SkillRepo[] }
type Owner = { spaceId: string; appId: string; matterId: string | null; tabId: string }

export class WorkspaceToolkits {
  readonly scanner: AppDirectoryScanner
  private timer?: NodeJS.Timeout
  private scanning?: Promise<void>
  private changed?: (spaceId: string) => void
  private federation?: CoreNodeFederation
  constructor(private readonly catalog: WorkflowCatalog, private readonly mesh: Pick<NodeMesh, 'get'>) {
    this.scanner = new AppDirectoryScanner(catalog)
  }
  private get db() { return this.catalog.db }

  start(federation: CoreNodeFederation, changed: (spaceId: string) => void) {
    this.changed = changed
    this.federation = federation
    this.timer = setInterval(() => { void this.scan() }, 2000)
    this.timer.unref()
  }
  async stop() {
    clearInterval(this.timer)
    await this.scanning
  }

  private app(spaceId: string, id: string) {
    const row = this.db.prepare('SELECT spec FROM external_apps WHERE space_id=? AND id=?').get(spaceId, id)
    if (!row) throw new Rejection('external-app-not-found')
    return ExternalAppSpec.parse(JSON.parse(String(row.spec)))
  }

  private remote(nodeId: string, spaceId: string) {
    this.catalog.checkNode(nodeId, spaceId)
    const node = this.mesh.get(nodeId)
    if (!isCoreNode(node) || !this.federation) throw new Rejection('node-federation-unavailable')
    return { node, federation: this.federation }
  }

  async resources(spaceId: string, nodeId: string) {
    this.catalog.requireSpace(spaceId)
    if (nodeId === 'local') return this.catalog.resources(spaceId).filter(r => r.kind === 'directory' && r.nodeId === 'local')
    const { node, federation } = this.remote(nodeId, spaceId)
    return federation.onNode(node, 'externalApps.resources', { nodeId: 'local', spaceId: DEFAULT_SPACE_ID })
  }

  async saveApp(app: ExternalAppSpec) {
    this.catalog.requireSpace(app.spaceId)
    this.catalog.checkNode(app.nodeId, app.spaceId)
    if (app.watchDirectory) {
      const id = app.watchDirectory.resourceId
      if (app.nodeId === 'local') this.scanner.resource(app.spaceId, app.watchDirectory)
      else if (!(await this.resources(app.spaceId, app.nodeId)).some(r => r.id === id)) throw new Rejection('app-watch-directory-unavailable')
    }
    if (app.nodeId !== 'local' && !app.sshForwardHint && app.healthUrl) {
      const node = this.mesh.get(app.nodeId)
      const ssh = node.transport.kind === 'core' ? node.transport.sshTarget : node.transport.kind === 'ssh' ? node.transport : undefined
      if (ssh && /^[a-zA-Z0-9][a-zA-Z0-9.:-]*$/.test(ssh.host) && (!ssh.user || /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(ssh.user))) {
        const endpoint = new URL(app.healthUrl)
        const port = endpoint.port || (endpoint.protocol === 'https:' ? '443' : '80')
        const target = ssh.user ? ssh.user + '@' + ssh.host : ssh.host
        app = { ...app, sshForwardHint: `ssh -L ${port}:127.0.0.1:${port} ${ssh.port ? '-p ' + ssh.port + ' ' : ''}${target}` }
      }
    }
    this.db.prepare('INSERT INTO external_apps(space_id,id,spec) VALUES(?,?,?) ON CONFLICT(space_id,id) DO UPDATE SET spec=excluded.spec')
      .run(app.spaceId, app.id, JSON.stringify(app))
    this.changed?.(app.spaceId)
    return app
  }

  async probe(spaceId: string, id: string): Promise<AppHealth> {
    const app = this.app(spaceId, id)
    const offline: AppHealth = { status: 'offline', checkedAt: Date.now() }
    if (!app.healthUrl) return offline
    if (app.nodeId === 'local') return probeApp(app.healthUrl)
    try {
      const { node, federation } = this.remote(app.nodeId, spaceId)
      return await federation.onNode(node, 'externalApps.nodeHealth', { url: app.healthUrl })
    } catch { return offline }
  }

  private bundles(spaceId: string) {
    return this.db.prepare('SELECT spec FROM toolkit_bundles WHERE space_id=? ORDER BY rowid').all(spaceId)
      .map(r => ToolkitBundle.parse(JSON.parse(String(r.spec))))
  }

  saveBundle(bundle: ToolkitBundle, tools: Tools) {
    this.catalog.requireSpace(bundle.spaceId)
    for (const id of bundle.externalAppIds) this.app(bundle.spaceId, id)
    if (bundle.mcpServers.some(name => !tools.servers.some(server => server.name === name)) ||
      bundle.skills.some(ref => !tools.repos.some(repo => repo.id === ref.repo && repo.skills.some(s => !s.problem && s.name === ref.skill)))) {
      throw new Rejection('toolkit-tool-not-found')
    }
    this.db.prepare('INSERT INTO toolkit_bundles(space_id,id,spec) VALUES(?,?,?) ON CONFLICT(space_id,id) DO UPDATE SET spec=excluded.spec')
      .run(bundle.spaceId, bundle.id, JSON.stringify(bundle))
    this.refreshActive(bundle.spaceId)
    this.changed?.(bundle.spaceId)
    return bundle
  }

  remove(kind: 'app' | 'bundle', spaceId: string, id: string) {
    if (kind === 'app' && this.bundles(spaceId).some(bundle => bundle.externalAppIds.includes(id))) throw new Rejection('external-app-in-use')
    if (kind === 'bundle' && this.db.prepare("SELECT 1 FROM launch_recipes r,json_each(r.data_json,'$.toolkitBundleIds') b WHERE space_id=? AND b.value=?").get(spaceId, id))
      throw new Rejection('toolkit-bundle-in-use')
    const table = kind === 'app' ? 'external_apps' : 'toolkit_bundles'
    this.db.prepare('DELETE FROM ' + table + ' WHERE space_id=? AND id=?').run(spaceId, id)
    this.refreshActive(spaceId)
    this.changed?.(spaceId)
  }

  private mounted(context: ToolkitContext) {
    const bundles = this.bundles(context.spaceId)
    const row = context.recipeId && this.db.prepare('SELECT data_json FROM launch_recipes WHERE space_id=? AND id=?').get(context.spaceId, context.recipeId)
    const recipe = row ? LaunchRecipe.parse(JSON.parse(String(row.data_json))).toolkitBundleIds : []
    const overrides = this.db.prepare('SELECT bundle_id,enabled FROM toolkit_mounts WHERE space_id=? AND tab_id=?')
      .all(context.spaceId, context.tabId ?? '')
    const enabled = bundles.filter(b => {
      const override = overrides.find(r => r.bundle_id === b.id)
      return override ? Boolean(override.enabled) : b.spaceDefault || recipe.includes(b.id)
    })
    return { bundles, enabled }
  }

  private resolve(context: ToolkitContext, { servers, repos }: Tools) {
    const space = this.catalog.space(context.spaceId)
    if (context.matterId && this.catalog.matter(context.matterId).spaceId !== space.id) throw new Rejection('matter-space-mismatch')
    const { bundles, enabled } = this.mounted(context)
    const scoped = enabled.length > 0
    const agent = context.agent
    const tools: ToolkitState['tools'] = []
    for (const server of servers) {
      const inSpace = !space.mcpServers || space.mcpServers.includes(server.name)
      const forAgent = agent ? agentDescriptor(agent).capabilities.userMcp && server.agents.includes(agent) : server.agents.length > 0
      const inBundle = enabled.some(b => b.mcpServers.includes(server.name))
      tools.push({ kind: 'MCP', name: server.name, active: server.enabled && inSpace && forAgent && (!scoped || inBundle),
        scopes: ['core', ...(inSpace ? ['space' as const] : []), ...(inBundle ? ['tab' as const] : []), ...(forAgent ? ['agent' as const] : [])] })
    }
    for (const repo of repos) {
      const active = activatedSkillNames(repo)
      const forAgent = agent ? agentDescriptor(agent).capabilities.skills && (!repo.activation?.agents || repo.activation.agents.includes(agent)) : true
      for (const skill of repo.skills.filter(s => !s.problem)) {
        const inBundle = enabled.some(b => b.skills.some(s => s.repo === repo.id && s.skill === skill.name))
        tools.push({ kind: 'Skill', name: skill.name, repo: repo.id, active: forAgent && (scoped ? inBundle : active.includes(skill.name)),
          scopes: ['core', 'space', ...(inBundle ? ['tab' as const] : []), ...(forAgent ? ['agent' as const] : [])] })
      }
    }
    return { bundles, enabled: enabled.map(b => b.id), tools }
  }

  list(context: ToolkitContext, catalog: Tools): ToolkitState {
    const resolved = this.resolve(context, catalog)
    const apps = this.db.prepare('SELECT spec FROM external_apps WHERE space_id=? ORDER BY rowid').all(context.spaceId)
      .map(r => ExternalAppSpec.parse(JSON.parse(String(r.spec))))
    const outputs = this.db.prepare(`SELECT spec FROM external_app_outputs WHERE space_id=?
      AND (tab_id=? OR matter_id=?) ORDER BY rowid DESC LIMIT 100`).all(context.spaceId, context.tabId ?? '', context.matterId ?? null)
      .map(r => WatchedMedia.parse(JSON.parse(String(r.spec))))
    return { ...resolved, apps, outputs }
  }

  activate(context: ToolkitContext & { tabId: string }) {
    this.catalog.requireSpace(context.spaceId)
    if (context.matterId && this.catalog.matter(context.matterId).spaceId !== context.spaceId) throw new Rejection('matter-space-mismatch')
    this.db.prepare(`INSERT INTO toolkit_activity(space_id,tab_id,matter_id,recipe_id) VALUES(?,?,?,?)
      ON CONFLICT(space_id) DO UPDATE SET tab_id=excluded.tab_id,matter_id=excluded.matter_id,recipe_id=excluded.recipe_id`)
      .run(context.spaceId, context.tabId, context.matterId ?? null, context.recipeId ?? null)
    this.refreshActive(context.spaceId)
  }

  private refreshActive(spaceId: string) {
    const row = this.db.prepare('SELECT tab_id,matter_id,recipe_id FROM toolkit_activity WHERE space_id=?').get(spaceId)
    if (!row) return
    const context = { spaceId, tabId: String(row.tab_id), recipeId: typeof row.recipe_id === 'string' ? row.recipe_id : null }
    runInTransaction(this.db, () => {
      const ids = new Set(this.mounted(context).enabled.flatMap(b => b.externalAppIds))
      this.db.prepare('DELETE FROM external_app_watch WHERE space_id=? AND tab_id=?').run(spaceId, context.tabId)
      for (const id of ids) this.db.prepare(`INSERT INTO external_app_watch(space_id,app_id,tab_id,matter_id) VALUES(?,?,?,?)
        ON CONFLICT(space_id,app_id) DO UPDATE SET tab_id=excluded.tab_id,matter_id=excluded.matter_id`)
        .run(spaceId, id, context.tabId, row.matter_id ?? null)
    })
  }

  selection(context: ToolkitContext, tools: Tools) {
    const state = this.resolve(context, tools)
    return state.enabled.length ? {
      mcpServers: state.tools.filter(t => t.active && t.kind === 'MCP').map(t => t.name),
      skills: state.tools.flatMap(t => t.active && t.kind === 'Skill' && t.repo ? [{ repo: t.repo, skill: t.name }] : [])
    } : null
  }

  mount(context: RpcParsedParams<'toolkits.mount'>) {
    if (!this.bundles(context.spaceId).some(b => b.id === context.id)) throw new Rejection('toolkit-bundle-not-found')
    runInTransaction(this.db, () => {
      this.db.prepare(`INSERT INTO toolkit_mounts(space_id,bundle_id,tab_id,enabled) VALUES(?,?,?,?)
        ON CONFLICT(space_id,bundle_id,tab_id) DO UPDATE SET enabled=excluded.enabled`)
        .run(context.spaceId, context.id, context.tabId, Number(context.enabled))
      this.activate(context)
    })
    this.changed?.(context.spaceId)
  }

  scan() {
    this.scanning ??= this.scanTargets().finally(() => { this.scanning = undefined })
    return this.scanning
  }

  queueSession(routeId: string, selection: ToolSelection | null) {
    this.db.prepare('INSERT OR REPLACE INTO pending_tool_selection(route_id, selection) VALUES(?,?)')
      .run(routeId, JSON.stringify(selection))
  }

  private async syncSessions() {
    if (!this.federation) return
    for (const row of this.db.prepare('SELECT route_id,selection FROM pending_tool_selection').all()) {
      const route = this.federation.routes.get('conversation', String(row.route_id))
      if (!route || this.federation.isOffline(route)) continue
      try {
        const selection = ToolSelection.nullable().parse(JSON.parse(String(row.selection)))
        await this.federation.onRoute(route, 'toolkits.configureSession', { id: route.remoteId, selection })
        this.db.prepare('DELETE FROM pending_tool_selection WHERE route_id=? AND selection=?').run(route.id, String(row.selection))
      } catch { /* Retain the newest selection through a disconnected attach. */ }
    }
  }

  private async scanTargets() {
    await this.syncSessions()
    const targets = this.db.prepare('SELECT space_id,app_id,tab_id,matter_id FROM external_app_watch').all()
    for (const row of targets) {
      try {
        const owner = { spaceId: String(row.space_id), appId: String(row.app_id), tabId: String(row.tab_id),
          matterId: typeof row.matter_id === 'string' ? row.matter_id : null }
        const app = this.app(owner.spaceId, owner.appId)
        if (!app.watchDirectory) continue
        const directory = app.watchDirectory
        let after: string | undefined
        do {
          const remote = app.nodeId === 'local' ? null : this.remote(app.nodeId, owner.spaceId)
          const page = remote ? await remote.federation.onNode(remote.node, 'externalApps.scanDirectory', { spaceId: DEFAULT_SPACE_ID, directory, after })
            : await this.scanner.scan({ spaceId: owner.spaceId, directory, after })
          // A different tab or a reconfigured app may take ownership during filesystem IO.
          const live = this.db.prepare('SELECT 1 FROM external_app_watch WHERE space_id=? AND app_id=? AND tab_id=? AND matter_id IS ?')
            .get(owner.spaceId, owner.appId, owner.tabId, owner.matterId)
          if (!live || JSON.stringify(this.app(owner.spaceId, owner.appId)) !== JSON.stringify(app)) break
          for (const file of page.files) this.register(owner, app.nodeId, directory.resourceId, file)
          after = page.next ?? undefined
        } while (after)
      } catch { /* Unmounted directories and offline nodes are rescanned after reconnect. */ }
    }
  }

  private register(owner: Owner, nodeId: string, resourceId: string, file: AppFile) {
    const { spaceId, appId, matterId, tabId } = owner
    const registered = runInTransaction(this.db, () => {
      const previous = this.db.prepare(`SELECT digest,revision FROM external_app_outputs
        WHERE space_id=? AND app_id=? AND node_id=? AND resource_id=? AND relative_path=? ORDER BY revision DESC LIMIT 1`)
        .get(spaceId, appId, nodeId, resourceId, file.relativePath)
      if (previous?.digest === file.digest) return false
      const revision = Number(previous?.revision ?? 0) + 1
      const entry: WatchedMedia = { ...file, id: randomUUID(), kind: file.relativePath.endsWith('.json') ? 'media_bundle' : 'media',
        nodeId, resourceId, revision, tabId, matterId, appId, createdAt: Date.now() }
      this.db.prepare(`INSERT INTO external_app_outputs(id,space_id,app_id,node_id,resource_id,relative_path,revision,tab_id,matter_id,digest,spec)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(entry.id, spaceId, appId, nodeId, resourceId, file.relativePath, revision, tabId, matterId, file.digest, JSON.stringify(entry))
      if (matterId) this.db.prepare(`INSERT INTO artifacts(id,space_id,matter_id,node_id,revision,kind,title,uri_or_path,digest,metadata_json,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(entry.id, spaceId, matterId, nodeId, revision, entry.kind, (file.relativePath.split('/').at(-1) ?? 'media').slice(0,200),
        file.relativePath, file.digest, JSON.stringify({ appId, resourceId, relativePath: file.relativePath, tabId, byteSize: file.size }), entry.createdAt)
      return true
    })
    if (registered) this.changed?.(spaceId)
  }
}
