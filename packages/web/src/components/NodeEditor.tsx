import { useId, useState, type FormEvent } from 'react'
import { CoreNodeUrl, Node, type NodeTransport } from '@conclave/protocol'
import { useActiveSpace, perform, refreshSpace } from '../core-store'
import { isLoopbackUrl, useFederationSupported } from '../workspace-nodes'
import { t } from '../i18n'
import { Segmented } from './SettingsControls'

const value = (form: FormData, key: string) => String(form.get(key) ?? '').trim()
const optionalValue = (form: FormData, key: string) => value(form, key) || undefined
const portValue = (form: FormData, key: string) => {
  const port = value(form, key)
  return port ? Number(port) : undefined
}
const fallbackLines = (text: string) => text.split(/\r?\n/).map(line => line.trim())
const savedNode = Node.omit({ hasCredential: true, activeUrl: true, tunnelState: true, tunnelError: true })
type CoreTransport = Extract<NodeTransport, { kind: 'core' }>

function readCoreTransport(form: FormData, original: CoreTransport): CoreTransport | string {
  const url = value(form, 'coreUrl')
  if (!CoreNodeUrl.safeParse(url).success) return t('Nodes.invalidCoreUrl')
  const seen = new Set([new URL(url).href])
  const fallbackUrls: string[] = []
  for (const [index, line] of fallbackLines(String(form.get('fallbackUrls') ?? '')).entries()) {
    if (!line) continue
    if (!CoreNodeUrl.safeParse(line).success) return t('Nodes.invalidFallbackUrl', { line: index + 1 })
    const normalized = new URL(line).href
    if (seen.has(normalized)) continue
    seen.add(normalized)
    fallbackUrls.push(line)
  }
  if (fallbackUrls.length > 8) return t('Nodes.tooManyFallbackUrls')
  const host = value(form, 'sshHost')
  return {
    kind: 'core', url, credentialKey: original.credentialKey,
    ...(fallbackUrls.length ? { fallbackUrls } : {}),
    ...(host ? { sshTarget: {
      host,
      user: optionalValue(form, 'sshUser'),
      port: portValue(form, 'sshPort'),
      remotePort: portValue(form, 'sshRemotePort'),
      identityFile: optionalValue(form, 'sshIdentity'),
      remoteHome: optionalValue(form, 'sshRemoteHome'),
      manageTunnel: form.has('manageTunnel')
    } } : {})
  }
}

export function NodeEditor({ node, close, saved }: { node?: Node; close: () => void; saved: (id: string) => void }) {
  const { space } = useActiveSpace()
  const federation = useFederationSupported()
  const transportLabelId = useId()
  const [transport, setTransport] = useState<NodeTransport>(node?.transport ?? defaultTransportFor(federation ? 'core' : 'local'))
  const [allSpaces, setAllSpaces] = useState(node ? node.allowedSpaces === null : false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const hasCredential = node?.transport.kind === 'core' && node.hasCredential === true
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(undefined)
    const form = new FormData(event.currentTarget)
    const connection = transport.kind === 'core' ? readCoreTransport(form, transport) : transport
    if (typeof connection === 'string') { setError(connection); return }
    const parsed = savedNode.safeParse({
      ...node, id: node?.id ?? 'node-' + crypto.randomUUID(), label: value(form, 'name'),
      transport: connection, allowedSpaces: allSpaces ? null : node?.allowedSpaces ?? [space.id],
      supportsAgentHost: form.has('supportsAgentHost')
    })
    if (!parsed.success) { setError(t('Nodes.invalidConfiguration')); return }
    const token = connection.kind === 'core' ? optionalValue(form, 'token') : undefined
    if (connection.kind === 'core' && !token && !hasCredential) { setError(t('Nodes.credentialMissing')); return }
    const keepCredential = connection.kind === 'core' && hasCredential && !token
    setBusy(true)
    try {
      const record = await perform(rpc => rpc.call('nodes.save', {
        ...parsed.data,
        ...(token ? { token } : {}),
        ...(keepCredential ? { keepCredential: true } : {})
      }))
      if (record) {
        await refreshSpace()
        saved(record.id)
      }
    } finally { setBusy(false) }
  }
  return (
    <form className="node-form" data-testid="node-form" onSubmit={event => void submit(event)}>
      <label>{t('Nodes.name')}
        <input className="input" name="name" data-testid="node-name" required maxLength={80} defaultValue={node?.label} autoFocus />
      </label>
      {node?.id !== 'local' && (
        <div className="node-field-group">
          <span id={transportLabelId} className="node-field-title">{t('Nodes.transport')}</span>
          <Segmented
            labelId={transportLabelId}
            value={transport.kind}
            options={[
              ...(federation ? [{ value: 'core' as const, label: t('Nodes.coreTransport') }] : []),
              { value: 'local', label: t('Nodes.transportLocal') },
              { value: 'ssh', label: t('Nodes.transportSsh') },
              { value: 'http', label: t('Nodes.transportHttp') },
              { value: 'custom_command', label: t('Nodes.transportCmd') }
            ]}
            onChange={(next) => {
              setTransport(defaultTransportFor(next, node?.transport))
              setError(undefined)
            }}
          />
        </div>
      )}

      {transport.kind === 'core' && <CoreNodeFields transport={transport} hasCredential={hasCredential} />}

      {transport.kind === 'ssh' && (
        <div className="node-field-grid">
          <label>{t('Nodes.sshHost')}
            <input className="input" data-testid="node-ssh-host" required value={transport.host} placeholder="dev-box.local" onChange={(e) => setTransport({ ...transport, host: e.target.value })} />
          </label>
          <label>{t('Nodes.sshUser')}
            <input className="input" value={transport.user ?? ''} onChange={(e) => setTransport({ ...transport, user: e.target.value || undefined })} />
          </label>
          <label>{t('Nodes.sshPort')}
            <input className="input" type="number" min={1} max={65535} value={transport.port ?? ''} placeholder="22" onChange={(e) => setTransport({ ...transport, port: e.target.value ? Number(e.target.value) : undefined })} />
          </label>
          <label>{t('Nodes.sshIdentity')}
            <input className="input" value={transport.identityFile ?? ''} placeholder="~/.ssh/id_ed25519" onChange={(e) => setTransport({ ...transport, identityFile: e.target.value || undefined })} />
          </label>
          <label className="node-field-span">{t('Nodes.sshCwd')}
            <input className="input" value={transport.defaultCwd ?? ''} placeholder="/home/user/workspace" onChange={(e) => setTransport({ ...transport, defaultCwd: e.target.value || undefined })} />
          </label>
        </div>
      )}

      {transport.kind === 'http' && (
        <div className="node-field-grid">
          <label className="node-field-span">{t('Nodes.httpUrl')}
            <input className="input" data-testid="node-http-url" type="url" required value={transport.url} placeholder="http://127.0.0.1:8787" onChange={(e) => setTransport({ ...transport, url: e.target.value })} />
          </label>
          <label className="node-field-span">{t('Nodes.credentialKey')}
            <input className="input" value={transport.credentialKey ?? ''} placeholder="CONCLAVE_NODE_TOKEN" onChange={(e) => setTransport({ ...transport, credentialKey: e.target.value || undefined })} />
          </label>
        </div>
      )}

      {transport.kind === 'custom_command' && (
        <div className="node-field-grid">
          <label>{t('Nodes.customCommand')}
            <input className="input mono" required value={transport.command} onChange={(e) => setTransport({ ...transport, command: e.target.value })} />
          </label>
          <label>{t('Nodes.customArgs')}
            <input className="input mono" value={transport.args.join(' ')} onChange={(e) => setTransport({ ...transport, args: e.target.value.split(/\s+/).filter(Boolean) })} />
          </label>
        </div>
      )}

      <label className="node-check-field">
        <input type="checkbox" name="supportsAgentHost" defaultChecked={node?.supportsAgentHost ?? true} />
        <span>{t('Nodes.supportsAgentHost')}</span>
      </label>
      <label className="node-check-field">
        <input type="checkbox" checked={allSpaces} onChange={(e) => setAllSpaces(e.target.checked)} />
        <span>{t('Nodes.allSpaces')}</span>
      </label>
      {error && <p className="space-form-error" role="alert">{error}</p>}
      <footer>
        <button type="button" className="button ghost" disabled={busy} onClick={close}>{t('ConfirmDialog.cancel')}</button>
        <button type="submit" className="button primary" disabled={busy} data-testid="node-save">{t('FileEditor.save')}</button>
      </footer>
    </form>
  )
}

function defaultTransportFor(kind: NodeTransport['kind'], prev?: NodeTransport): NodeTransport {
  if (kind === 'local') return { kind: 'local' }
  if (kind === 'ssh') return prev?.kind === 'ssh' ? prev : { kind: 'ssh', host: '', port: 22 }
  if (kind === 'http') return prev?.kind === 'http' ? prev : { kind: 'http', url: 'http://127.0.0.1:8787' }
  if (kind === 'core') return prev?.kind === 'core' ? prev : { kind: 'core', url: '' }
  return prev?.kind === 'custom_command' ? prev : { kind: 'custom_command', command: '', args: [] }
}

function CoreNodeFields({ transport, hasCredential }: { transport: CoreTransport; hasCredential: boolean }) {
  const target = transport.sshTarget
  const [url, setUrl] = useState(transport.url)
  const [fallbacks, setFallbacks] = useState((transport.fallbackUrls ?? []).join('\n'))
  const [host, setHost] = useState(target?.host ?? '')
  const [managed, setManaged] = useState(target?.manageTunnel ?? false)
  const [sshOpen, setSshOpen] = useState(Boolean(target?.host) || isLoopbackUrl(url))
  const credentialHint = useId()
  const needsLoopback = !isLoopbackUrl(url) && !fallbackLines(fallbacks).some(isLoopbackUrl)
  return (
    <>
      <label>{t('Nodes.coreUrl')}
        <input className="input mono" name="coreUrl" data-testid="node-core-url" type="url" required value={url} placeholder="http://127.0.0.1:43552" onChange={e => {
          const next = e.target.value
          if (!isLoopbackUrl(url) && isLoopbackUrl(next)) setSshOpen(true)
          setUrl(next)
        }} />
      </label>
      <label>{t('Nodes.coreFallbackUrls')}
        <textarea className="input mono" name="fallbackUrls" rows={2} data-testid="node-core-fallbacks" value={fallbacks} onChange={e => setFallbacks(e.target.value)} />
      </label>
      <label>{t('Nodes.coreToken')}
        <input className="input" data-testid="node-core-token" type="password" name="token" autoComplete="new-password" required={!hasCredential}
          maxLength={1024} aria-describedby={hasCredential ? credentialHint : undefined} />
        {hasCredential && <small id={credentialHint} className="node-field-hint">{t('Nodes.keepCredentialHint')}</small>}
      </label>
      <details className="node-ssh-section" open={sshOpen} onToggle={event => setSshOpen(event.currentTarget.open)}>
        <summary>{t('Nodes.sshTunnelSection')}</summary>
        <div className="node-field-grid">
          <label>{t('Nodes.coreSshHost')}
            <input className="input" name="sshHost" data-testid="node-core-ssh-host" value={host} maxLength={255}
              placeholder="swrd-netbird / 100.65.115.153" onChange={e => setHost(e.target.value)} />
          </label>
          <label>{t('Nodes.coreSshUser')}
            <input className="input" name="sshUser" defaultValue={target?.user} maxLength={120} />
          </label>
          <label>{t('Nodes.coreSshPort')}
            <input className="input" name="sshPort" type="number" min={1} max={65535} defaultValue={target?.port} placeholder="22" />
          </label>
          <label>{t('Nodes.coreRemotePort')}
            <input className="input" name="sshRemotePort" type="number" min={1} max={65535} defaultValue={target?.remotePort} placeholder="43551" />
          </label>
          <label>{t('Nodes.sshIdentity')}
            <input className="input mono" name="sshIdentity" defaultValue={target?.identityFile} placeholder="~/.ssh/id_ed25519" />
          </label>
          <label>{t('Nodes.sshCwd')}
            <input className="input mono" name="sshRemoteHome" defaultValue={target?.remoteHome} placeholder="/home/user/workspace" />
          </label>
          <label className="node-check-field node-field-span">
            <input name="manageTunnel" type="checkbox" checked={managed} onChange={e => setManaged(e.target.checked)} />
            <span>{t('Nodes.manageSshTunnel')}</span>
          </label>
          {managed && (!host.trim() || needsLoopback) && <p className="node-field-span node-field-hint">
            {t(!host.trim() ? 'Nodes.tunnelNeedsHost' : 'Nodes.tunnelNeedsLoopback')}
          </p>}
        </div>
      </details>
    </>
  )
}
