import { useRef, useState } from 'react'
import type { Matter, MatterMedia } from '@conclave/protocol'
import { perform, refreshSpace } from '../core-store'
import { t } from '../i18n'
import { MediaPreview } from './WorkbenchLayouts'

function timecode(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
}

export function WorkspaceStoryboard({ matter }: { matter: Matter }) {
  const [selected, setSelected] = useState('')
  const [active, setActive] = useState<number>()
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const preview = useRef<HTMLDivElement>(null)
  const media = matter.media.find(m => m.id === selected) ?? matter.media[0]
  if (!media) return null
  const cues = media.cues ?? []

  async function update(next: MatterMedia) {
    setBusy(true)
    const result = await perform(c => c.call('matters.save', { ...matter, expectedUpdatedAt: matter.updatedAt,
      media: matter.media.map(m => m.id === next.id ? next : m) }))
    if (result) setEditing(false)
    await refreshSpace()
    setBusy(false)
  }

  return <section className="workspace-storyboard" data-testid="workspace-storyboard">
    <header><select aria-label={t('Storyboard.media')} value={media.id} onChange={e => { setSelected(e.target.value); setActive(undefined); setEditing(false) }}>
      {matter.media.map(m => <option key={m.id} value={m.id}>{m.name ?? m.id}</option>)}</select></header>
    <div className="storyboard-frame" ref={preview}><MediaPreview key={media.id} media={media} cover={false}/></div>
    <div className="storyboard-toolbar"><strong>{t('Storyboard.cues')}</strong>
      <button type="button" className="link-button" onClick={() => setEditing(!editing)}>{editing ? t('Assembly.cancel') : t('Storyboard.add')}</button></div>
    {editing && <form className="storyboard-form" onSubmit={e => {
      e.preventDefault()
      const args = new FormData(e.currentTarget)
      const cue = { seconds: Number(args.get('seconds')), title: String(args.get('title')).trim() }
      void update({ ...media, cues: [...cues.filter(c => c.seconds !== cue.seconds), cue].sort((a, b) => a.seconds - b.seconds) })
    }}><label>{t('Storyboard.seconds')}<input className="input" type="number" name="seconds" min={0} max={86400} step={1} required defaultValue={active ?? 0}/></label>
      <label>{t('Storyboard.shot')}<input className="input" name="title" required maxLength={120} /></label>
      <button className="button" disabled={busy}>{t('Assembly.save')}</button></form>}
    <ol>{cues.map(cue => <li key={cue.seconds}><button type="button" aria-pressed={active === cue.seconds} onClick={() => {
      setActive(cue.seconds)
      const player = preview.current?.querySelector('video, audio')
      if (player instanceof HTMLMediaElement) player.currentTime = cue.seconds
    }}><time>{timecode(cue.seconds)}</time>{cue.title}</button>
      {editing && <button type="button" className="link-button" aria-label={t('Storyboard.remove', { name: cue.title })} disabled={busy}
        onClick={() => void update({ ...media, cues: cues.filter(c => c.seconds !== cue.seconds) })}>×</button>}</li>)}</ol>
  </section>
}
