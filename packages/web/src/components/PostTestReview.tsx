import { useEffect, useState } from 'react'
import type { Conversation, RpcResult } from '@conclave/protocol'
import { perform, useCore } from '../core-store'
import { paneText } from './WorkspacePeerRoom'
import { FileDiffView, FileList } from './Inspector'

export function usePostTestReview(chat?: Conversation, matterId?: string) {
  const rpc = useCore(s => s.rpc)
  const terminals = useCore(s => s.terminals)
  const gitRevision = useCore(s => s.gitRevision)
  const [review, setReview] = useState<RpcResult<'workspace.testReview'>>(null)
  useEffect(() => {
    setReview(null)
    if (!rpc || !chat || chat.nodeOffline || !chat.projectPaths.length) return
    let active = true
    let pending = false
    const read = async () => {
      if (pending) return
      pending = true
      try {
        const result = await rpc.call('workspace.testReview', { id: chat.id, matterId })
        if (active) setReview(result)
      } catch { /* Reconnect or the next check refreshes the summary. */ }
      finally { pending = false }
    }
    void read()
    const timer = setInterval(() => void read(), 5000)
    return () => { active = false; clearInterval(timer) }
  }, [rpc, chat?.id, chat?.updatedAt, chat?.nodeOffline, matterId, gitRevision, terminals])
  return review
}

export function PostTestReview({ review, chat, matterId }: { matterId?: string; review: RpcResult<'workspace.testReview'>; chat?: Conversation }) {
  const [confirm, setConfirm] = useState('')
  const [message, setMessage] = useState('')
  const [selection, select] = useState<{ project: string; file: string }>()
  const rpc = useCore(s => s.rpc)
  const gitRevision = useCore(s => s.gitRevision)
  const [sha, setSha] = useState('')
  const [busy, setBusy] = useState(false)
  if (!review || !chat) return <p className="pane-empty">{paneText('完成项目测试后，这里会显示结果和工作区改动。', 'Project test results and working changes appear here after a check.')}</p>
  return <section className="pane-review" data-testid="post-test-review">
    <h3>{paneText('Diff + 测试摘要', 'Diff + test summary')}</h3>
    <div className="pane-test-command"><b data-passed={review.check.passed}>{review.check.passed ? paneText('通过', 'Passed') : paneText('失败', 'Failed')}</b><code>{review.check.command}</code></div>
    <pre>{review.check.summary}</pre>
    {review.folders.map(folder => <div key={folder.path}>
      <header><code>{folder.branch ?? folder.path}</code><small>{folder.files.length} {paneText('个文件', 'files')}</small></header>
      {rpc && selection?.project === folder.path && folder.files.some(file => file.path === selection.file)
        ? <FileDiffView file={selection.file} loadKey={JSON.stringify([chat.id, selection, gitRevision])}
            load={() => rpc.call('conversations.diff', { id: chat.id, project: folder.path, file: selection.file, deliveryMatterId: matterId })}
            onBack={() => select(undefined)} />
        : <FileList files={folder.files} onOpen={file => select({ project: folder.path, file })} />}
      {folder.files.length > 0 && review.check.passed && (confirm === folder.path ?
        <form onSubmit={async e => {
          e.preventDefault()
          if (busy || !message.trim()) return
          setBusy(true)
          try {
            const result = await perform(rpc => rpc.call('git.execute', { kind: 'conversation', id: chat.id, project: folder.path, deliveryMatterId: matterId,
              action: { kind: 'commit', message: message.trim(), push: false } }))
            if (result?.commit) { setSha(result.commit); setConfirm(''); select(undefined) }
          } finally { setBusy(false) }
        }}><label>{paneText('提交以上全部工作区改动', 'Commit all working changes above')}<input className="input" data-testid="workspace-commit-message" value={message} onChange={e => setMessage(e.target.value)} autoFocus required /></label>
          <button className="button" data-testid="workspace-commit-confirm" disabled={busy || !message.trim()}>{paneText('确认 Commit', 'Confirm commit')}</button>
          <button type="button" className="link-button" onClick={() => setConfirm('')}>{paneText('取消', 'Cancel')}</button>
        </form> : <button className="button" data-testid="workspace-commit-preview" onClick={() => setConfirm(folder.path)}>{paneText('两步 Commit', 'Prepare commit')}</button>)}
    </div>)}
    {sha && <output data-testid="workspace-commit-sha">{paneText('已提交', 'Committed')} <code>{sha.slice(0, 12)}</code></output>}
  </section>
}
