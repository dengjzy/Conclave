import { useEffect, useRef, type ReactNode } from 'react'
import { useCore } from '../core-store'
import { t } from '../i18n'
import { CloseIcon } from './icons'
import './node-form.css'

export function SpaceFormDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const error = useCore((s) => s.error)
  useEffect(() => { dialog.current?.showModal() }, [])
  return (
    <dialog ref={dialog} className="modal space-form" onCancel={close} aria-label={title}>
      <div className="modal-body space-form-body">
        <header className="modal-header">
          <h2>{title}</h2>
          <button type="button" className="icon-button" aria-label={t('BackdropPicker.close')} onClick={close}><CloseIcon /></button>
        </header>
        {children}
        {error && <p className="space-form-error" role="alert">{error}</p>}
      </div>
    </dialog>
  )
}
