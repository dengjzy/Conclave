import { useId, useState, type FormEvent } from 'react'
import { Node, type NodeTransport } from '@conclave/protocol'
import { useActiveSpace, perform, refreshSpace } from '../core-store'
import { useFederationSupported } from '../workspace-nodes'
import { t } from '../i18n'
import { Segmented } from './SettingsControls'

const value = (form: FormData, key: string) => String(form.get(key) ?? '').trim()
const jsonText = (data: unknown) => JSON.stringify(data)

export function NodeEditor({ node, close, saved }: { node?: Node; close: () => void; saved: (id: string) => void }) {
  const { space } = useActiveSpace()
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    try {
      const record = await perform(rpc => rpc.call('nodes.save', {
        ...Node.parse({
          ...node, id: node?.id ?? 'node-' + crypto.randomUUID(), label: value(form, 'name'),
          transport: JSON.parse(value(form, 'transport')), allowedSpaces: JSON.parse(value(form, 'allowedSpaces')),
          supportsAgentHost: form.has('supportsAgentHost')
        }),
        ...(value(form, 'token') ? { token: value(form, 'token') } : {})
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
      <NodeFields node={node} spaceId={space.id} />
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

function NodeFields({ node, spaceId }: { node?: Node; spaceId: string }) {
  const transportLabelId = useId()
  const federation = useFederationSupported()
  const isLocalId = node?.id === 'local'
  const [transport, setTransport] = useState<NodeTransport>(node?.transport ?? defaultTransportFor(federation ? 'core' : 'local'))
  const [allSpaces, setAllSpaces] = useState<boolean>(node ? node.allowedSpaces === null : false)
  return (
    <>
      <input type="hidden" name="transport" value={jsonText(transport)} />
      <input type="hidden" name="allowedSpaces" value={jsonText(allSpaces ? null : node?.allowedSpaces ?? [spaceId])} />
      {!isLocalId && (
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
            onChange={(next) => setTransport(defaultTransportFor(next, transport))}
          />
        </div>
      )}

      {transport.kind === 'core' && (
        <div className="node-field-grid">
          <label className="node-field-span">{t('Nodes.coreUrl')}
            <input className="input" data-testid="node-core-url" type="url" required value={transport.url} placeholder="http://127.0.0.1:43552" onChange={e => setTransport({ ...transport, url: e.target.value })} />
          </label>
          <label className="node-field-span">{t('Nodes.coreToken')}
            <input className="input" data-testid="node-core-token" type="password" name="token" autoComplete="new-password" required={!node?.hasCredential}
              placeholder={node?.hasCredential ? t('McpSettingsSection.alreadySetLeaveEmptyToKeep') : undefined} />
          </label>
        </div>
      )}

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

    </>
  )
}
