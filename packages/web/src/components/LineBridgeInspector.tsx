import { useCallback, useEffect, useState } from 'react'
import type { Conversation, LineExitAction, LineExitOutcome, LineIndexSnapshot, LineOrigin, RpcConnection } from '@conclave/protocol'
import { t } from '../i18n'
import { selectConversation, useCore } from '../core-store'
import { CopyButton } from './CopyButton'
import { ExternalUrl } from './LineOriginBadge'
import './line-controls.css'

export function approximateLineTokens(text: string): number {
  const wide = text.match(/[^\u0000-\u007f]/gu)?.length ?? 0
  return Math.ceil(wide + (Array.from(text).length - wide) / 4)
}

export function LineIndexPreview({ index }: { index: LineIndexSnapshot }) {
  return <>
    <div className="line-bridge-path">
      <code title={index.indexPath}>{index.indexPath}</code>
      <CopyButton text={index.indexPath} label={t('LineBridge.copyPath')} />
    </div>
    <p className="muted">{t('LineBridge.indexStats', { works: index.workCount, tokens: approximateLineTokens(index.content) })}</p>
    <pre className="line-bridge-source"><code>{index.content}</code></pre>
  </>
}

export function LineEntryDetails({ origin }: { origin: LineOrigin | null | undefined }) {
  const externalId = origin?.externalId
  return <section>
    <h3>{t('LineBridge.entry')}</h3>
    {origin ? <dl className="line-bridge-entry">
      <dt>{t('LineBridge.source')}</dt><dd>{origin.source}</dd>
      {origin.label && <><dt>{t('LineBridge.originLabel')}</dt><dd>{origin.label}</dd></>}
      {origin.nodeId && <><dt>{t('LineBridge.originNode')}</dt><dd>{origin.nodeId}</dd></>}
      {externalId && <><dt>{t('LineBridge.externalId')}</dt><dd>{origin.source === 'conclave://line'
        ? <button type="button" className="link-button" onClick={() => selectConversation(externalId)}>{externalId}</button>
        : externalId}</dd></>}
      {origin.url && <><dt>URL</dt><dd><ExternalUrl value={origin.url} /></dd></>}
    </dl> : <p className="muted">{t('LineBridge.noOrigin')}</p>}
  </section>
}

export function LineExitResult({ result }: { result: LineExitOutcome }) {
  return <div className="line-bridge-outcome" role="status">
    <strong>{t(result.ok ? 'LineBridge.exitOk' : 'LineBridge.exitFailed')}</strong>
    {result.status !== undefined && <span className="mono"> · HTTP {result.status}</span>}
    {result.url && <div><ExternalUrl value={result.url} /></div>}
    {result.output && <pre className="line-bridge-source">{result.output}</pre>}
    {result.error && <p>{result.error}</p>}
  </div>
}

export function runLineExit(rpc: RpcConnection, id: string, actionId: string): Promise<LineExitOutcome> {
  return rpc.call('lines.runExit', { id, actionId }).catch((error: unknown) => ({ actionId, ok: false, error: error instanceof Error ? error.message : String(error) }))
}

type Read<T> = { value: T } | { error: string }
function useLineRead<T>(active: boolean, refresh: number, load: () => Promise<T>) {
  const [state, setState] = useState<{ load: typeof load; refresh: number; result: Read<T> } | null>(null)
  useEffect(() => {
    if (!active) return
    let current = true
    const finish = (result: Read<T>) => { if (current) setState({ load, refresh, result }) }
    void load().then(value => finish({ value }), (error: unknown) => finish({ error: error instanceof Error ? error.message : String(error) }))
    return () => { current = false }
  }, [active, refresh, load])
  return state?.load === load && state.refresh === refresh ? state.result : null
}

export function LineBridgeInspector({ conversation, tab, refresh }: { conversation: Conversation; tab: 'index' | 'exits' | null; refresh: number }) {
  const { id, nodeOffline } = conversation
  const rpc = useCore(s => s.rpc)
  const ready = Boolean(rpc && !nodeOffline)
  const readIndex = useCallback(() => rpc ? rpc.call('lines.index', { id }) : Promise.reject(), [rpc, id])
  const readExits = useCallback(() => rpc ? rpc.call('lines.exits', { id }) : Promise.reject(), [rpc, id])
  const index = useLineRead(ready && tab === 'index', refresh, readIndex)
  const exits = useLineRead(ready && tab === 'exits', refresh, readExits)
  const [pending, setPending] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<LineExitOutcome | null>(null)
  const run = async (action: LineExitAction) => {
    if (!rpc || !ready || pending) return
    setPending(action.id)
    setOutcome(null)
    setOutcome(await runLineExit(rpc, id, action.id))
    setPending(null)
  }
  const offline = <p className="muted">{t('LineBridge.unavailable')}</p>
  if (tab === 'index') return <div className="line-bridge-view">
    {!ready ? offline : !index ? <p role="status" className="muted">{t('LineBridge.loading')}</p>
      : 'error' in index ? <p role="alert">{index.error}</p> : <LineIndexPreview index={index.value} />}
  </div>
  if (tab !== 'exits') return null
  return <div className="line-bridge-view">
    <LineEntryDetails origin={conversation.origin} />
    <section>
      <h3>{t('LineBridge.exits')}</h3>
      {!ready ? offline : !exits ? <p role="status" className="muted">{t('LineBridge.loading')}</p>
        : 'error' in exits ? <p role="alert">{exits.error}</p>
        : exits.value.length === 0 ? <p className="muted">{t('LineBridge.noExits')}</p>
        : <ul className="line-bridge-exits">{exits.value.map(action => <li key={action.id}>
          <button type="button" className="button" disabled={Boolean(pending)} aria-busy={pending === action.id} onClick={() => void run(action)}>{action.label}</button>
          {outcome?.actionId === action.id && <LineExitResult result={outcome} />}
        </li>)}</ul>}
    </section>
  </div>
}
