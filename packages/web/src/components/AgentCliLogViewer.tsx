import { plainOutput, type Terminal } from '@conclave/protocol'
import { useEffect, useRef, useState } from 'react'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { CopyButton } from './CopyButton'

const MAX_LOG_LENGTH = 512 * 1024

type LogState = { raw: string; exited?: boolean; exitCode?: number; unavailable?: boolean }

export function AgentCliLogViewer({ terminal, id, collapse }: { terminal: Terminal; id: string; collapse: () => void }) {
  const rpc = useCore(s => s.rpc)
  const output = useRef<HTMLPreElement>(null)
  const [log, setLog] = useState<LogState>({ raw: '' })
  const { sessionId } = terminal
  useEffect(() => {
    if (!rpc) return
    let disposed = false
    let attached = false
    let cursor = 0
    let raw = ''
    const queued: Array<{ offset: number; data: string }> = []
    const append = ({ offset, data }: { offset: number; data: string }) => {
      const skip = Math.max(0, cursor - offset)
      if (skip >= data.length) return
      raw = (raw + data.slice(skip)).slice(-MAX_LOG_LENGTH)
      cursor = offset + data.length
    }
    const stopData = rpc.on('sessions.data', event => {
      if (event.sessionId !== sessionId) return
      if (!attached) queued.push(event)
      else {
        append(event)
        setLog(previous => ({ ...previous, raw }))
      }
    })
    const stopExit = rpc.on('sessions.exit', event => {
      if (event.sessionId === sessionId) setLog(previous => ({ ...previous, exited: true, exitCode: event.exitCode }))
    })
    setLog({ raw: '' })
    void rpc.call('sessions.attach', { sessionId }).then(({ buffer, bufferStart, exited }) => {
      if (disposed) return
      append({ offset: bufferStart, data: buffer })
      queued.sort((a, b) => a.offset - b.offset).forEach(append)
      queued.length = 0
      attached = true
      setLog(previous => ({ ...previous, raw, exited: previous.exited || exited }))
    }).catch(() => {
      if (!disposed) setLog(previous => ({ ...previous, unavailable: true }))
    })
    return () => {
      disposed = true
      stopData()
      stopExit()
      void rpc.call('sessions.detach', { sessionId }).catch(() => {})
    }
  }, [rpc, sessionId])

  const text = plainOutput(log.raw)
  const exited = terminal.exited || log.exited
  const code = terminal.exitCode ?? log.exitCode
  useEffect(() => {
    const element = output.current
    if (!exited && element) element.scrollTop = element.scrollHeight
  }, [text, exited])
  const outcome = !exited ? 'running' : code === 0 ? 'succeeded' : code === undefined ? 'ended' : 'failed'
  return (
    <div id={id} className="agent-cli-log" data-testid="agent-cli-log">
      <div className="agent-cli-log-head">
        <code title={terminal.command ?? terminal.title}>{terminal.command ?? terminal.title}</code>
        <span className="agent-cli-log-status" data-outcome={outcome}>{
          outcome === 'failed' ? t('agentCli.logFailed', { code: code ?? '' }) : t(`agentCli.log.${outcome}`)
        }</span>
        <CopyButton text={text} label={t('agentCli.copyLog')} />
        <button type="button" className="button ghost small" onClick={collapse}>{t('agentCli.collapseLog')}</button>
      </div>
      <pre ref={output} className="agent-cli-log-output mono" data-testid="agent-cli-log-output" aria-label={t('agentCli.output')} tabIndex={0}>{text}</pre>
      {log.unavailable && <p className="settings-row-description" role="status">{t('agentCli.logUnavailable')}</p>}
    </div>
  )
}
