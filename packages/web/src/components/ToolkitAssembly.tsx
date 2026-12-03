import { useEffect, useState } from 'react'
import { ExternalAppSpec, ToolkitBundle, type Resource, type ToolkitState } from '@conclave/protocol'
import { perform, useActiveSpace, useCore } from '../core-store'
import { t } from '../i18n'
import { useWorkspaceToolkits } from '../workspace-toolkits'
import { useSavedWorkbenchViews } from '../saved-workbench-state'
import { AppServiceCard, ScopedToolCatalog } from './WorkspaceToolkits'
import './workspace-toolkits.css'

function AppEditor({ spaceId, app, done }: { spaceId: string; app?: ExternalAppSpec; done: () => void }) {
  const [name, setName] = useState(app?.name ?? 'ComfyUI')
  const [kind, setKind] = useState<ExternalAppSpec['kind']>(app?.kind ?? 'comfyui')
  const [nodeId, setNodeId] = useState(app?.nodeId ?? 'local')
  const [health, setHealth] = useState(app?.healthUrl ?? '')
  const [launch, setLaunch] = useState(app?.launchUrl ?? 'http://127.0.0.1:8188')
  const [forward, setForward] = useState(app?.sshForwardHint ?? '')
  const [hint, setHint] = useState(app?.resourceHints ?? '')
  const [resourceId, setResource] = useState(app?.watchDirectory?.resourceId ?? '')
  const [relative, setRelative] = useState(app?.watchDirectory?.relativePath ?? '.')
  const [resources, setResources] = useState<Resource[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const nodes = useCore(s => s.nodes)
  const rpc = useCore(s => s.rpc)
  const [resourceError, setResourceError] = useState(false)
  useEffect(() => {
    if (!rpc) return
    let alive = true
    setResources([])
    setResourceError(false)
    void rpc.call('externalApps.resources', { spaceId, nodeId }).then(list => { if (alive) setResources(list) }, () => { if (alive) setResourceError(true) })
    return () => { alive = false }
  }, [spaceId, nodeId, rpc])
  async function save() {
    const spec = ExternalAppSpec.safeParse({ spaceId, id: app?.id ?? crypto.randomUUID(), name, kind, nodeId, launchUrl: launch,
      healthUrl: health || null, sshForwardHint: forward || undefined, resourceHints: hint || undefined,
      watchDirectory: resourceId ? { resourceId, relativePath: relative || '.' } : null })
    if (!spec.success) { setError(t('Toolkit.invalid')); return }
    setBusy(true)
    const saved = await perform(client => client.call('externalApps.save', spec.data))
    setBusy(false)
    if (saved) done()
  }
  return <form className="toolkit-form" onSubmit={e => { e.preventDefault(); void save() }}>
    <label>{t('Toolkit.name')}<input required value={name} onChange={e => setName(e.target.value)}/></label>
    <label>{t('Toolkit.kind')}<select value={kind} onChange={e => setKind(ExternalAppSpec.shape.kind.parse(e.target.value))}>
      <option value="comfyui">ComfyUI</option><option value="motionharness">MotionHarness</option><option value="other">{t('Toolkit.other')}</option>
    </select></label>
    <label>{t('Toolkit.node')}<select value={nodeId} onChange={e => { setNodeId(e.target.value); setResource('') }}>
      {nodes.filter(node => node.id === 'local' || node.transport.kind === 'core').map(n => <option value={n.id} key={n.id}>{n.label}</option>)}
    </select></label>
    <label>{t('Toolkit.launch')}<input required value={launch} onChange={e => setLaunch(e.target.value)}/></label>
    <label>{t('Toolkit.health')}<input type="url" value={health} onChange={e => setHealth(e.target.value)}/></label>
    <label>{t('Toolkit.forward')}<input value={forward} placeholder="ssh -L 8188:127.0.0.1:8188 ubuntu-build" onChange={e => setForward(e.target.value)}/></label>
    <label>{t('Toolkit.hints')}<input value={hint} onChange={e => setHint(e.target.value)}/></label>
    <label>{t('Toolkit.resource')}<select value={resourceId} onChange={e => setResource(e.target.value)}>
      <option value="">{t('Toolkit.noWatch')}</option>{resources.map(r => <option value={r.id} key={r.id}>{r.label}</option>)}
    </select></label>
    {resourceError && <small>{t('Toolkit.watchUnavailable')}</small>}
    {resourceId && <label>{t('Toolkit.subpath')}<input value={relative} onChange={e => setRelative(e.target.value)}/></label>}
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" onClick={done}>{t('Toolkit.cancel')}</button><button type="submit" disabled={busy}>{t('Toolkit.save')}</button></footer>
  </form>
}

function BundleEditor({ spaceId, bundle, data, done }: { spaceId: string; bundle?: ToolkitBundle; data: ToolkitState; done: () => void }) {
  const [name, setName] = useState(bundle?.name ?? '')
  const [defaults, setDefaults] = useState(bundle?.spaceDefault ?? false)
  const [selected, setSelected] = useState(() => new Set([
    ...(bundle?.externalAppIds ?? []).map(id => 'app/' + id),
    ...(bundle?.mcpServers ?? []).map(name => 'MCP/' + name),
    ...(bundle?.skills ?? []).map(s => 'Skill/' + s.repo + '/' + s.skill)
  ]))
  const [busy, setBusy] = useState(false)
  const choices = [
    ...data.apps.map(app => ({ key: 'app/' + app.id, label: app.name, kind: app.nodeId })),
    ...data.tools.map(tool => ({ key: tool.kind + '/' + (tool.repo ? tool.repo + '/' : '') + tool.name, label: tool.name, kind: tool.kind }))
  ]
  async function save() {
    const spec = ToolkitBundle.parse({ spaceId, id: bundle?.id ?? crypto.randomUUID(), name, spaceDefault: defaults,
      externalAppIds: data.apps.filter(app => selected.has('app/' + app.id)).map(a => a.id),
      mcpServers: data.tools.filter(tool => tool.kind === 'MCP' && selected.has('MCP/' + tool.name)).map(t => t.name),
      skills: data.tools.flatMap(tool => tool.repo && selected.has('Skill/' + tool.repo + '/' + tool.name) ? [{ repo: tool.repo, skill: tool.name }] : [])
    })
    setBusy(true)
    const saved = await perform(client => client.call('toolkits.save', spec))
    setBusy(false)
    if (saved) done()
  }
  return <form className="toolkit-form" onSubmit={e => { e.preventDefault(); void save() }}>
    <label>{t('Toolkit.name')}<input maxLength={200} required value={name} onChange={e => setName(e.target.value)}/></label>
    <label className="toolkit-check"><input type="checkbox" checked={defaults} onChange={e => setDefaults(e.target.checked)}/>{t('Toolkit.defaults')}</label>
    <div className="toolkit-choices">{choices.map(choice => <label className="toolkit-check" key={choice.key}>
      <input type="checkbox" checked={selected.has(choice.key)} onChange={e => {
        const next = new Set(selected)
        if (e.target.checked) next.add(choice.key)
        else next.delete(choice.key)
        setSelected(next)
      }}/>{choice.label}<small>{choice.kind}</small></label>)}</div>
    <footer><button type="button" onClick={done}>{t('Toolkit.cancel')}</button>
      <button type="submit" disabled={busy || !name.trim()}>{t('Toolkit.save')}</button></footer>
  </form>
}

export function ToolkitAssembly() {
  const { space } = useActiveSpace()
  return <AssemblyContent key={space.id} spaceId={space.id}/>
}

function AssemblyContent({ spaceId }: { spaceId: string }) {
  const { available, data, error } = useWorkspaceToolkits({ spaceId })
  const { recipes } = useSavedWorkbenchViews(spaceId)
  const [edit, setEdit] = useState<{ kind: 'app' | 'bundle'; id?: string }>()
  if (!available) return null
  if (!data) return error ? <p role="alert">{error}</p> : null
  return <div className="toolkit-assembly" data-testid="toolkit-assembly">
    <section><header><h3>{t('Toolkit.bundles')}</h3><button onClick={() => setEdit({ kind: 'bundle' })}>{t('Toolkit.newBundle')}</button></header>
      {edit?.kind === 'bundle' ? <BundleEditor key={edit.id} spaceId={spaceId} data={data} bundle={data.bundles.find(b => b.id === edit.id)} done={() => setEdit(undefined)}/> :
        <div className="toolkit-bundle-grid">{data.bundles.map(bundle => <article key={bundle.id}>
          <strong>{bundle.name}</strong><small>{t('Toolkit.count', { count: bundle.externalAppIds.length + bundle.mcpServers.length + bundle.skills.length })}</small>
          <button type="button" onClick={() => setEdit({ kind: 'bundle', id: bundle.id })}>{t('Toolkit.edit')}</button>
          {recipes.length > 0 && <details><summary>{t('Toolkit.recipe')}</summary>{recipes.map(recipe =>
            <label className="toolkit-check" key={recipe.id}><input type="checkbox" checked={recipe.toolkitBundleIds.includes(bundle.id)} onChange={e => {
              const ids = recipe.toolkitBundleIds.filter(id => id !== bundle.id)
              if (e.target.checked) ids.push(bundle.id)
              void perform(client => client.call('launchRecipes.save', { ...recipe, expectedRevision: recipe.revision, toolkitBundleIds: ids }))
            }}/>{recipe.name}</label>)}</details>}
        </article>)}</div>}
      {!data.bundles.length && !edit && <p className="muted">{t('Toolkit.noBundles')}</p>}
    </section>
    <section><header><h3>{t('Toolkit.apps')}</h3><button onClick={() => setEdit({ kind: 'app' })}>{t('Toolkit.newApp')}</button></header>
      {edit?.kind === 'app' ? <AppEditor key={edit.id} spaceId={spaceId} app={data.apps.find(a => a.id === edit.id)} done={() => setEdit(undefined)}/> :
        data.apps.map(app => <div key={app.id} className="toolkit-app-setting"><AppServiceCard app={app}/><button onClick={() => setEdit({ kind: 'app', id: app.id })}>{t('Toolkit.edit')}</button></div>)}
      {!data.apps.length && !edit && <p className="muted">{t('Toolkit.noApps')}</p>}
    </section>
    <section><header><h3>{t('Toolkit.tools')}</h3><small>{t('Toolkit.activeTools', { count: data.tools.filter(tool => tool.active).length })}</small></header>
      <ScopedToolCatalog tools={data.tools}/></section>
  </div>
}
