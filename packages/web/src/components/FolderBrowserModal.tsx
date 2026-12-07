import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { RpcResult } from '@conclave/protocol'
import { perform, useCore } from '../core-store'
import { createDirectoryParams, directoryListingParams, folderBreadcrumbs } from '../folder-browser'
import { t } from '../i18n'
import { FolderIcon, CloseIcon } from './icons'

export function FolderBrowserModal({
  initialPath = '',
  nodeId,
  spaceId,
  nodeLabel,
  onSelect,
  onClose
}: {
  initialPath?: string
  nodeId?: string
  spaceId?: string
  nodeLabel?: string
  onSelect: (path: string) => void
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const rpc = useCore(state => state.rpc)
  const request = useRef(0)
  const [listing, setListing] = useState<RpcResult<'fs.listDirectories'> | null>(null)
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open && typeof dialog.showModal === 'function') {
      dialog.showModal()
    }
    return () => {
      if (dialog?.open) dialog.close()
    }
  }, [])

  const loadDirectory = useCallback(async (path?: string) => {
    const asked = ++request.current
    setLoading(true)
    setError(null)
    try {
      if (!rpc) throw new Error(t('coreStore.notConnectedToConclaveCore'))
      const next = await rpc.call('fs.listDirectories', directoryListingParams(path, { nodeId, spaceId }))
      if (asked === request.current) setListing(next)
    } catch (err) {
      if (asked === request.current) setError(err instanceof Error ? err.message : t('FolderBrowser.readFailed'))
    } finally {
      if (asked === request.current) setLoading(false)
    }
  }, [rpc, nodeId, spaceId])

  useEffect(() => {
    setListing(null)
    setName('')
    void loadDirectory(initialPath)
    return () => { request.current++ }
  }, [initialPath, loadDirectory])

  const current = listing?.current ?? ''
  const parent = listing?.parent
  const breadcrumbs = folderBreadcrumbs(current)
  const createParams = createDirectoryParams(current, name, { nodeId, spaceId })
  const busy = loading || creating
  const createDirectory = async (event: FormEvent) => {
    event.preventDefault()
    if (!rpc || !createParams || busy) return
    const asked = request.current
    setCreating(true)
    setError(null)
    try {
      await rpc.call('fs.createDirectory', createParams)
      if (asked !== request.current) return
      setName('')
      await loadDirectory(current)
    } catch (err) {
      if (asked === request.current) setError(err instanceof Error ? err.message : t('FolderBrowser.createFailed'))
    } finally {
      setCreating(false)
    }
  }
  const openNativePicker = async () => {
    const res = await perform(rpc => rpc.call('system.pickFolder', { defaultPath: current || undefined }))
    if (res?.path) onSelect(res.path)
  }

  return (
    <dialog
      ref={dialogRef}
      className="modal folder-browser-modal"
      aria-labelledby="folder-browser-title"
      onClick={(event) => {
        if (event.target === dialogRef.current) onClose()
      }}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <div className="modal-body folder-browser-body">
        <header className="modal-header">
          <h2 id="folder-browser-title" className="folder-browser-title">
            <FolderIcon />
            {t('FolderBrowser.selectDirectory')}
          </h2>
          {nodeLabel && <span className="muted">{nodeLabel}</span>}
          <button type="button" className="icon-button modal-close" onClick={onClose} aria-label={t('BackdropPicker.close')}>
            <CloseIcon />
          </button>
        </header>

        <div className="folder-browser-navigation">
          <button type="button" className="button ghost" disabled={busy} onClick={() => void loadDirectory()}>
            {t('FolderBrowser.home')}
          </button>
          {breadcrumbs.length > 0 && <nav className="folder-browser-breadcrumbs mono" aria-label={t('FolderBrowser.currentPath')}>
            {breadcrumbs.map((crumb, index) => (
              <span key={crumb.path} className="folder-browser-crumb">
                {index > 0 && <span className="folder-browser-separator" aria-hidden="true">›</span>}
                {index === breadcrumbs.length - 1
                  ? <span aria-current="location">{crumb.name}</span>
                  : <button type="button" className="link-button" disabled={busy} onClick={() => void loadDirectory(crumb.path)}>{crumb.name}</button>}
              </span>
            ))}
          </nav>}
        </div>

        <div className="folder-browser-list-box" aria-busy={loading}>
          {loading && <div className="folder-browser-status" role="status">{t('FolderBrowser.loading')}</div>}
          {error && <div className="folder-browser-status is-error" role="alert">{error}</div>}
          {!loading && listing && (
            <ul className="folder-browser-list">
              {parent && (
                <li>
                  <button type="button" className="folder-browser-row is-parent" disabled={busy} onClick={() => void loadDirectory(parent)}>
                    <span className="folder-browser-row-main"><FolderIcon />{t('FolderBrowser.parent')}</span>
                  </button>
                </li>
              )}
              {listing.directories.length === 0 && (
                <li className="folder-browser-status">{t('FolderBrowser.empty')}</li>
              )}
              {listing.directories.map((dir) => (
                <li key={dir.path}>
                  <button type="button" className="folder-browser-row" disabled={busy} onClick={() => void loadDirectory(dir.path)}>
                    <span className="folder-browser-row-main">
                      <FolderIcon />
                      <span className="folder-browser-row-name">{dir.name}</span>
                    </span>
                    {dir.isGit && <span className="folder-browser-git-badge" aria-hidden="true">git</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <form className="folder-browser-create" onSubmit={createDirectory}>
          <input className="input mono" aria-label={t('FolderBrowser.newFolder')} placeholder={t('FolderBrowser.folderName')} value={name} disabled={busy || !current} onChange={event => setName(event.target.value)} />
          <button type="submit" className="button" disabled={busy || !createParams}>{t('FolderBrowser.newFolder')}</button>
        </form>

        <footer className="modal-footer folder-browser-footer">
          {(!nodeId || nodeId === 'local') && <button type="button" className="button ghost" disabled={busy} onClick={() => void openNativePicker()}>
            {t('FolderBrowser.nativePicker')}
          </button>}
          <div className="folder-browser-actions">
            <button type="button" className="button" onClick={onClose}>
              {t('FolderBrowser.cancel')}
            </button>
            <button type="button" className="button primary" disabled={busy || !current} onClick={() => onSelect(current)}>
              {t('FolderBrowser.selectCurrent')}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  )
}
