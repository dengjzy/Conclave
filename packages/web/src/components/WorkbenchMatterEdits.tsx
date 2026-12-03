import { useState, type FormEvent } from 'react'
import { IMAGE_MIME_TYPES, MatterInput, MatterMedia, Publication, PublicationStatus, type Matter } from '@conclave/protocol'
import { uploadImageFiles } from '../attachment-images'
import { activeSpaceSnapshot, dismissError, perform, refreshSpace } from '../core-store'
import { t } from '../i18n'
import { SpaceFormDialog } from './MatterBoard'
import { publicationStatus } from './WorkbenchLayouts'

type EditMatter = Pick<Matter, 'id' | 'spaceId'>

function checkSubrecord<T extends { id: string }>(entries: T[], original: T | undefined): void {
  if (!original) return
  const current = entries.find(entry => entry.id === original.id)
  if (!current) throw new Error(t('SavedViews.recordRemoved'))
  if (JSON.stringify(current) !== JSON.stringify(original)) throw new Error(t('SavedViews.recordChanged'))
}

async function updateMatter(matter: EditMatter, change: (current: Matter) => Partial<Matter>): Promise<boolean> {
  const saved = await perform(async rpc => {
    const latest = await rpc.call('matters.get', { id: matter.id })
    if (!latest || latest.spaceId !== matter.spaceId || activeSpaceSnapshot().space.id !== matter.spaceId) return null
    return rpc.call('matters.save', { ...MatterInput.parse({ ...latest, ...change(latest) }), expectedUpdatedAt: latest.updatedAt })
  })
  if (saved && activeSpaceSnapshot().space.id === matter.spaceId) await refreshSpace()
  return Boolean(saved)
}

function localTime(value: number | undefined): string {
  if (value === undefined) return ''
  const date = new Date(value)
  return new Date(value - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function PublicationFields({ matter, entry, close }: { matter: EditMatter; entry?: Publication; close: () => void }) {
  const [channel, setChannel] = useState(entry?.channel ?? '')
  const [account, setAccount] = useState(entry?.account ?? '')
  const [assetVersion, setAssetVersion] = useState(entry?.assetVersion ?? '')
  const [titleOverride, setTitleOverride] = useState(entry?.titleOverride ?? '')
  const [externalUrl, setExternalUrl] = useState(entry?.externalUrl ?? '')
  const [status, setStatus] = useState<PublicationStatus>(entry?.status ?? 'draft')
  const [scheduledAt, setScheduledAt] = useState(localTime(entry?.scheduledAt))
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState(false)

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    dismissError()
    const replacement = {
      id: entry?.id ?? crypto.randomUUID(), channel, status,
      account: account.trim() || undefined,
      titleOverride: titleOverride.trim() || undefined,
      assetVersion: assetVersion.trim() || undefined,
      externalUrl: externalUrl.trim() || undefined,
      scheduledAt: scheduledAt ? new Date(scheduledAt).getTime() : undefined
    }
    const success = await updateMatter(matter, current => {
      checkSubrecord(current.publications, entry)
      const parsed = Publication.parse(replacement)
      return { publications: entry ? current.publications.map(item => item.id === entry.id ? parsed : item) : [...current.publications, parsed] }
    })
    setBusy(false)
    if (success) close()
  }
  const remove = async () => {
    if (!entry || busy) return
    setBusy(true)
    const success = await updateMatter(matter, current => {
      checkSubrecord(current.publications, entry)
      return { publications: current.publications.filter(item => item.id !== entry.id) }
    })
    setBusy(false)
    if (success) close()
  }

  return <form onSubmit={event => void save(event)} className="workbench-matter-form">
    <div className="workbench-form-pair">
      <label>{t('SavedViews.channel')}<input data-testid="workbench-publication-channel" autoFocus required maxLength={120} value={channel} onChange={event => setChannel(event.target.value)} /></label>
      <label>{t('SavedViews.account')}<input data-testid="workbench-publication-account" maxLength={120} value={account} onChange={event => setAccount(event.target.value)} /></label>
    </div>
    <label>{t('SavedViews.titleOverride')}<input maxLength={200} value={titleOverride} onChange={event => setTitleOverride(event.target.value)} /></label>
    <label>{t('SavedViews.assetVersion')}<input data-testid="workbench-publication-version" maxLength={120} value={assetVersion} onChange={event => setAssetVersion(event.target.value)} /></label>
    <div className="workbench-form-pair">
      <label>{t('SavedViews.schedule')}<input data-testid="workbench-publication-date" type="datetime-local" value={scheduledAt} onChange={event => setScheduledAt(event.target.value)} /></label>
      <label>{t('SavedViews.status')}<select data-testid="workbench-publication-status" value={status} onChange={event => setStatus(PublicationStatus.parse(event.target.value))}>
        {PublicationStatus.options.map(value => <option key={value} value={value}>{publicationStatus(value)}</option>)}
      </select></label>
    </div>
    <label>{t('SavedViews.externalUrl')}<input type="url" maxLength={4096} value={externalUrl} onChange={event => setExternalUrl(event.target.value)} /></label>
    {removing && entry && <p role="status">{t('SavedViews.confirmPublication', { name: entry.channel })}</p>}
    <footer>
      {entry && <button className="button danger" type="button" disabled={busy} onClick={() => removing ? void remove() : setRemoving(true)}>{t('SavedViews.deletePublication')}</button>}
      <button className="button ghost" type="button" onClick={() => removing ? setRemoving(false) : close()}>{t('ConfirmDialog.cancel')}</button>
      {!removing && <button className="button primary" data-testid="workbench-publication-save" disabled={busy || !channel.trim()}>{t('SavedViews.saveRecord')}</button>}
    </footer>
  </form>
}

function MediaFields({ matter, entry, close }: { matter: EditMatter; entry?: MatterMedia; close: () => void }) {
  const [kind, setKind] = useState<MatterMedia['kind']>(entry?.kind ?? 'image')
  const [role, setRole] = useState<NonNullable<MatterMedia['role']>>(entry?.role ?? 'cover')
  const [name, setName] = useState(entry?.name ?? '')
  const [url, setUrl] = useState(entry?.url ?? '')
  const [poster, setPoster] = useState(entry?.posterUrl ?? '')
  const [file, setFile] = useState<File>()
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState(false)

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    dismissError()
    const uploaded = file && kind === 'image' ? (await uploadImageFiles([file]))[0] : undefined
    if (file && kind === 'image' && !uploaded) { setBusy(false); return }
    const attachmentId = uploaded?.id ?? (kind === 'image' && !url.trim() ? entry?.attachmentId : undefined)
    const replacement = {
      id: entry?.id ?? crypto.randomUUID(), kind, role, attachmentId, cues: entry?.cues,
      name: name.trim() || uploaded?.name || undefined,
      url: uploaded ? undefined : url.trim() || undefined,
      posterUrl: kind === 'video' ? poster.trim() || undefined : undefined
    }
    const success = await updateMatter(matter, current => {
      checkSubrecord(current.media, entry)
      const parsed = MatterMedia.parse(replacement)
      return { media: entry ? current.media.map(item => item.id === entry.id ? parsed : item) : [parsed, ...current.media] }
    })
    setBusy(false)
    if (success) close()
  }
  const remove = async () => {
    if (!entry || busy) return
    setBusy(true)
    const success = await updateMatter(matter, current => {
      checkSubrecord(current.media, entry)
      return { media: current.media.filter(item => item.id !== entry.id) }
    })
    setBusy(false)
    if (success) close()
  }

  return <form onSubmit={event => void save(event)} className="workbench-matter-form">
    <div className="workbench-form-pair">
      <label>{t('SavedViews.mediaKind')}<select value={kind} onChange={event => setKind(MatterMediaKind(event.target.value))}>
        <option value="image">{t('SavedViews.image')}</option><option value="video">{t('SavedViews.video')}</option><option value="audio">{t('SavedViews.audio')}</option>
      </select></label>
      <label>{t('SavedViews.mediaRole')}<select value={role} onChange={event => setRole(event.target.value === 'cover' ? 'cover' : 'preview')}>
        <option value="cover">{t('SavedViews.cover')}</option><option value="preview">{t('SavedViews.inspect')}</option>
      </select></label>
    </div>
    <label>{t('SavedViews.mediaName')}<input maxLength={200} value={name} onChange={event => setName(event.target.value)} /></label>
    {kind === 'image' && <label>{t('SavedViews.imageFile')}
      <input type="file" data-testid="workbench-media-file" accept={IMAGE_MIME_TYPES.join(',')} onChange={event => setFile(event.target.files?.[0])} />
    </label>}
    <label>{t('SavedViews.mediaUrl')}<input type="url" data-testid="workbench-media-url" maxLength={4096} value={url} onChange={event => setUrl(event.target.value)} /></label>
    {kind === 'video' && <label>{t('SavedViews.posterUrl')}<input type="url" maxLength={4096} value={poster} onChange={event => setPoster(event.target.value)} /></label>}
    {removing && <p role="status">{t('SavedViews.confirmMedia')}</p>}
    <footer>
      {entry && <button className="button danger" type="button" disabled={busy} onClick={() => removing ? void remove() : setRemoving(true)}>{t('SavedViews.deleteMedia')}</button>}
      <button className="button ghost" type="button" onClick={() => removing ? setRemoving(false) : close()}>{t('ConfirmDialog.cancel')}</button>
      {!removing && <button className="button primary" data-testid="workbench-media-save" disabled={busy || !(url.trim() || kind === 'image' && (file || entry?.attachmentId))}>{t('SavedViews.saveRecord')}</button>}
    </footer>
  </form>
}

function MatterMediaKind(value: string): MatterMedia['kind'] {
  return value === 'video' || value === 'audio' ? value : 'image'
}

export type WorkbenchMatterEdit = { matter: Matter } & ({ type: 'publication'; entry?: Publication } | { type: 'media'; entry?: MatterMedia })

export function WorkbenchMatterDialog({ edit, close }: { edit: WorkbenchMatterEdit; close: () => void }) {
  const title = edit.type === 'publication' ? t(edit.entry ? 'SavedViews.editPublication' : 'SavedViews.addPublication') :
    t(edit.entry ? 'SavedViews.editMedia' : 'SavedViews.attachMedia')
  return <SpaceFormDialog title={title} close={close}>
    {edit.type === 'publication' ? <PublicationFields matter={edit.matter} entry={edit.entry} close={close} /> :
      <MediaFields matter={edit.matter} entry={edit.entry} close={close} />}
  </SpaceFormDialog>
}
