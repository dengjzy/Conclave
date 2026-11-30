import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AudioWavBase64, MAX_WORKBENCH_AUDIO_BYTES, type CapabilityAction,
  type CapabilityRun, type RpcConnection, type RpcResult
} from '@conclave/protocol'
import { bytesToBase64 } from '../base64'
import { useCore } from '../core-store'
import { localized, t } from '../i18n'
import { dayAndTime } from '../labels'
import './capability-runs.css'

const STATUS: Record<CapabilityRun['status'], string> = localized(() => ({
  queued: t('AgentProfiles.queued'),
  running: t('CapabilityRuns.running'),
  unreachable: t('CapabilityRuns.unreachable'),
  succeeded: t('CapabilityRuns.succeeded'),
  failed: t('AgentProfiles.failed')
}))

function timecode(ms: number): string {
  const minutes = Math.floor(ms / 60_000).toString().padStart(2, '0')
  const seconds = Math.floor(ms / 1000 % 60).toString().padStart(2, '0')
  return `${minutes}:${seconds}.${(ms % 1000).toString().padStart(3, '0')}`
}

function RunHistory({ run, title, busy, onReview }: {
  run: CapabilityRun
  title: string
  busy: boolean
  onReview: () => void
}) {
  return <article className="capability-run" aria-label={title} data-run-id={run.id} data-status={run.status}>
    <header><strong>{title}</strong><span role="status">{STATUS[run.status]}</span></header>
    <p className="muted">{run.nodeId === 'local' ? t('CapabilityRuns.localNode') : run.nodeLabel} · {dayAndTime(run.createdAt)}</p>
    {run.status === 'failed' && run.error && <p className="capability-error">{run.error}</p>}
    {run.status === 'succeeded' && <>
      {run.segments?.length ? <ol className="capability-transcript">
        {run.segments.map((segment, index) => <li key={index}>
          <span className="mono">{timecode(segment.startMs)} – {timecode(segment.endMs)}</span>
          <span>{segment.text}</span>
        </li>)}
      </ol> : <p>{t('CapabilityRuns.emptyTranscript')}</p>}
      {run.reviewedAt != null
        ? <p className="muted">{t('CapabilityRuns.reviewed', { time: dayAndTime(run.reviewedAt) })}</p>
        : <button className="button" type="button" disabled={busy} onClick={onReview}>{t('CapabilityRuns.review')}</button>}
    </>}
  </article>
}

export function CapabilityRuns({ taskId, actions, focusedActionId }: { taskId: string; actions?: CapabilityAction[]; focusedActionId?: string }) {
  const rpc = useCore((state) => state.rpc)
  const supported = rpc?.features.includes('workbench-capability-runs')
  const [data, setData] = useState<RpcResult<'capabilities.list'> | null>(null)
  const [revision, setRevision] = useState(0)
  const [listError, setListError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [actionId, setActionId] = useState(focusedActionId ?? '')
  const [nodeId, setNodeId] = useState('local')
  const input = useRef<HTMLInputElement>(null)
  const pendingFocus = useRef(focusedActionId)
  const attachInput = useCallback((element: HTMLInputElement | null) => {
    input.current = element
    if (element) setFile(element.files?.[0] ?? null)
  }, [])
  const alive = useRef(false)
  const request = useRef<{ file: File; actionId: string; nodeId: string; id: string } | null>(null)
  const action = actions?.find((each) => each.id === actionId) ?? actions?.[0]
  const node = data?.nodes.find((each) => each.id === nodeId)

  useEffect(() => {
    if (data && action && pendingFocus.current === action.id) {
      input.current?.focus()
      pendingFocus.current = undefined
    }
  }, [data, action])

  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    if (!rpc || !supported) return
    let current = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const result = await rpc.call('capabilities.list', { taskId })
        if (!current) return
        setData(result)
        setListError('')
        if (result.runs.some((run) => ['queued', 'running', 'unreachable'].includes(run.status))) {
          timer = setTimeout(load, 1500)
        }
      } catch (error) {
        if (current) setListError(error instanceof Error ? error.message : String(error))
      }
    }
    void load()
    const refresh = () => setRevision((value) => value + 1)
    window.addEventListener('focus', refresh)
    return () => {
      current = false
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [rpc, supported, taskId, revision])

  const available = rpc ? supported : data !== null
  if (!available || (!action && !data?.runs.length && !listError)) return null

  const mutate = async (operation: (connection: RpcConnection) => Promise<void>) => {
    if (busy || !rpc) return
    setBusy(true)
    setActionError('')
    try {
      await operation(rpc)
    } catch (error) {
      if (alive.current) setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      if (alive.current) {
        setBusy(false)
        setRevision((value) => value + 1)
      }
    }
  }
  const start = async (connection: RpcConnection) => {
    if (!action || !file || !node) return
    const audioBase64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()))
    if (!AudioWavBase64.safeParse(audioBase64).success) throw new Error(t('CapabilityRuns.invalidAudio'))
    if (!alive.current || input.current?.files?.[0] !== file || useCore.getState().rpc !== connection) return
    // A lost reply can be retried without creating a second execution.
    if (request.current?.file !== file || request.current.actionId !== action.id || request.current.nodeId !== node.id) {
      request.current = { file, actionId: action.id, nodeId: node.id, id: crypto.randomUUID() }
    }
    await connection.call('capabilities.start', { taskId, actionId: action.id, nodeId: node.id, audioBase64, requestId: request.current.id })
    if (!alive.current) return
    request.current = null
    setFile(null)
    if (input.current) input.current.value = ''
  }

  return <section className="capability-runs" aria-label={t('CapabilityRuns.title')}>
    <h3 className="agenda-section-heading">{t('CapabilityRuns.title')}</h3>
    {action && <div className="capability-form">
      {actions && actions.length > 1 && <label className="contract-field">{t('CapabilityRuns.action')}
        <select className="input" value={action.id} disabled={busy} onChange={(event) => setActionId(event.target.value)}>
          {actions.map((each) => <option key={each.id} value={each.id}>{each.title}</option>)}
        </select>
      </label>}
      <label className="contract-field">{t('CapabilityRuns.file')}
        <input ref={attachInput} type="file" accept=".wav,audio/wav,audio/x-wav,audio/wave" disabled={busy || !data}
          onChange={(event) => {
            const chosen = event.currentTarget.files?.[0] ?? null
            const invalid = chosen !== null && (chosen.size === 0 || chosen.size > MAX_WORKBENCH_AUDIO_BYTES)
            setActionError(invalid ? t('CapabilityRuns.invalidAudio') : '')
            setFile(invalid ? null : chosen)
            if (invalid) event.currentTarget.value = ''
          }} />
      </label>
      <label className="contract-field">{t('CapabilityRuns.node')}
        <select className="input" value={node?.id ?? ''} disabled={busy || !data?.nodes.length} onChange={(event) => setNodeId(event.target.value)}>
          {!node && <option value="">{t('CapabilityRuns.chooseNode')}</option>}
          {data?.nodes.map((each) => <option key={each.id} value={each.id}>{each.id === 'local' ? t('CapabilityRuns.localNode') : each.label}</option>)}
        </select>
      </label>
      <button type="button" className="button" disabled={busy || !rpc || !node || !file} onClick={() => void mutate(start)}>{action.title}</button>
    </div>}
    {action && node?.id === 'local' && <small className="muted">{t('CapabilityRuns.englishAudio')}</small>}
    {listError && <div className="capability-error" role="alert">{listError} <button type="button" className="button ghost"
      onClick={() => setRevision((value) => value + 1)}>{t('common.retry')}</button></div>}
    {actionError && <p className="capability-error" role="alert">{actionError}</p>}
    {data?.runs.map((run) => <RunHistory key={run.id} run={run} title={actions?.find((each) => each.id === run.actionId)?.title ?? t('CapabilityRuns.title')}
      busy={busy || !rpc} onReview={() => void mutate(async (connection) => { await connection.call('capabilities.review', { taskId, runId: run.id }) })} />)}
  </section>
}
