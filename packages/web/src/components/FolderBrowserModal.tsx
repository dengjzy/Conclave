import { useEffect, useRef, useState } from 'react'
import { perform } from '../core-store'
import { FolderIcon, CloseIcon } from './icons'

interface DirectoryItem {
  name: string
  path: string
  isGit: boolean
}

interface DirectoryListing {
  current: string
  parent: string | null
  directories: DirectoryItem[]
}

const QUICK_PATHS = [
  { label: '💼 工作区 (workspace)', path: '/home/swrd/workspace' },
  { label: '📁 日志目录 (temp)', path: '/home/swrd/temp' },
  { label: '📁 工作台 (docs)', path: '/home/swrd/workspace/工作台' },
  { label: '🏠 家目录 (home)', path: '/home/swrd' }
]

export function FolderBrowserModal({
  initialPath = '/home/swrd/workspace',
  onSelect,
  onClose
}: {
  initialPath?: string
  onSelect: (path: string) => void
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [currentPath, setCurrentPath] = useState(initialPath)
  const [listing, setListing] = useState<DirectoryListing | null>(null)
  const [loading, setLoading] = useState(false)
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

  const loadDirectory = async (targetPath: string) => {
    setLoading(true)
    setError(null)
    try {
      const res = await perform((rpc) => rpc.call('fs.listDirectories', { path: targetPath }))
      if (res) {
        setListing(res)
        setCurrentPath(res.current)
      } else {
        setError('无法读取目录')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取目录失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadDirectory(initialPath)
  }, [initialPath])

  const openNativePicker = async () => {
    try {
      const res = await perform((rpc) => rpc.call('system.pickFolder', { defaultPath: currentPath }))
      if (res?.path) {
        onSelect(res.path)
      }
    } catch {}
  }

  const breadcrumbs = currentPath.split('/').filter(Boolean)

  return (
    <dialog
      ref={dialogRef}
      className="modal folder-browser-modal"
      aria-labelledby="folder-browser-title"
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose()
      }}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div className="modal-body folder-browser-body">
        <header className="modal-header">
          <h2 id="folder-browser-title" className="folder-browser-title">
            <FolderIcon />
            选择目录 / 打开项目
          </h2>
          <button type="button" className="icon-button modal-close" onClick={onClose} aria-label="关闭">
            <CloseIcon />
          </button>
        </header>

        <div className="folder-browser-quick">
          {QUICK_PATHS.map((item) => (
            <button
              key={item.path}
              type="button"
              className="button tertiary small"
              onClick={() => void loadDirectory(item.path)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="folder-browser-breadcrumbs">
          <button
            type="button"
            className="link-button folder-browser-root"
            onClick={() => void loadDirectory('/')}
          >
            /
          </button>
          {breadcrumbs.map((seg, idx) => {
            const full = '/' + breadcrumbs.slice(0, idx + 1).join('/')
            const current = idx === breadcrumbs.length - 1
            return (
              <span key={full} className="folder-browser-crumb">
                <span className="folder-browser-sep">/</span>
                <button
                  type="button"
                  className={`link-button${current ? ' is-current' : ''}`}
                  onClick={() => void loadDirectory(full)}
                >
                  {seg}
                </button>
              </span>
            )
          })}
        </div>

        <div className="folder-browser-list-box">
          {loading && <div className="folder-browser-status">正在加载目录...</div>}
          {error && <div className="folder-browser-status is-error">{error}</div>}
          {!loading && listing && (
            <ul className="folder-browser-list">
              {listing.parent && (
                <li>
                  <button
                    type="button"
                    className="folder-browser-row is-parent"
                    onClick={() => void loadDirectory(listing.parent!)}
                  >
                    <span className="folder-browser-row-main">
                      <span>📁</span>
                      <span>.. (返回上一级)</span>
                    </span>
                  </button>
                </li>
              )}
              {listing.directories.length === 0 && (
                <li className="folder-browser-status">当前目录下无子文件夹</li>
              )}
              {listing.directories.map((dir) => (
                <li key={dir.path}>
                  <button
                    type="button"
                    className="folder-browser-row"
                    onClick={() => void loadDirectory(dir.path)}
                  >
                    <span className="folder-browser-row-main">
                      <span>📁</span>
                      <span className="folder-browser-row-name">{dir.name}</span>
                    </span>
                    {dir.isGit && <span className="folder-browser-git-badge">git</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="modal-footer folder-browser-footer">
          <button type="button" className="button tertiary" onClick={() => void openNativePicker()}>
            🖥️ 系统原生窗口
          </button>
          <div className="folder-browser-actions">
            <button type="button" className="button" onClick={onClose}>
              取消
            </button>
            <button type="button" className="button primary" onClick={() => onSelect(currentPath)}>
              选择当前目录
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  )
}
