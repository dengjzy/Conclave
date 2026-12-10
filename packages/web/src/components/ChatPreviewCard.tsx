import { t, tr } from '../i18n'
import { createContext, useContext, useState } from 'react'
import { isPreviewImage, type ChatItem } from '@conclave/protocol'
import { canRevealFile, revealFile } from '../desktop-bridge'
import { previewUrl } from '../file-links'
import { LocalImageViewer } from './ChatMarkdown'
import { ChatPaths } from './ChatToolCard'
import { RefreshIcon } from './icons'
import { ChatToolIcon } from './ChatToolIcon'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

// The node a conversation's files live on; null when they are on this machine. A remote node's
// paths are not on this disk, so Core cannot serve them.
export const ChatNode = createContext<string | null>(null)

// What the agent asked to show: the file, and a title if it gave one.
function previewArgs(item: ToolItem): { path: string; title: string | null } {
  try {
    const parsed: unknown = item.input ? JSON.parse(item.input) : null
    if (parsed && typeof parsed === 'object') {
      const path = 'path' in parsed && typeof parsed.path === 'string' ? parsed.path : item.title
      const title = 'title' in parsed && typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : null
      return { path, title }
    }
  } catch {
    // The title is the path the agent gave, as describeClaudeTool took it.
  }
  return { path: item.title, title: null }
}

// A picture the agent asked to show: fitted to the card, opened full size on a click.
function PreviewImage({ path, src, label }: { path: string; src: string; label: string }) {
  const [viewing, setViewing] = useState(false)
  const [missing, setMissing] = useState(false)
  if (missing) return <p className="chat-preview-note muted">{tr('ChatBrowserCard.imageIsNoLongerAvailable', { path: path })}</p>
  return (
    <>
      <button type="button" className="chat-preview-image" aria-label={t('ChatPreviewCard.viewImage', { label: label })} onClick={() => setViewing(true)}>
        <img src={src} alt="" draggable={false} onError={() => setMissing(true)} />
      </button>
      {viewing && <LocalImageViewer images={[{ path, src }]} index={0} onIndex={() => {}} onClose={() => setViewing(false)} />}
    </>
  )
}

// A file the agent asked to show, rendered where it asked. A page or an SVG is a frame that is a
// page of its own, with no way to the app around it or to the network (the preview URL answers with
// a sandbox policy), following the app's light or dark scheme; a picture is an image. It reads the
// file as it stands now, so a later edit shows on refresh.
export function ChatPreviewCard({ item }: { conversationId?: string; item: ToolItem }) {
  const { path, title } = previewArgs(item)
  const shorten = useContext(ChatPaths)
  const node = useContext(ChatNode)
  const [generation, setGeneration] = useState(0)
  // A page's script may focus a field as it loads, which pulls the chat to the card every time the
  // conversation opens. The frame takes no focus until the pointer first comes over the card.
  const [awake, setAwake] = useState(false)
  const refused = item.status === 'failed' || item.status === 'denied'
  // The call arrives before it runs, and the file it names may still be on its way (written by a
  // call beside it); the tool checks it is there, so the page loads once the call is done.
  const pending = item.status === 'running'
  const src = previewUrl(path, generation)
  return (
    <div className="chat-preview" data-status={item.status} onPointerEnter={() => setAwake(true)}>
      <div className="chat-preview-head">
        <ChatToolIcon name={item.name} status={item.status} />
        <span className="chat-preview-title">{title ?? shorten(path)}</span>
        {title && <span className="chat-preview-path" title={path}>{shorten(path)}</span>}
        <span className="chat-preview-actions">
          <button type="button" className="tool-button" aria-label={t('ChatPreviewCard.reload')} data-tooltip={t('ChatPreviewCard.reload')} data-tooltip-side="top-end" onClick={() => setGeneration((n) => n + 1)}><RefreshIcon /></button>
          {canRevealFile() && node === null && (
            <button type="button" className="link-button" onClick={() => void revealFile([path])}>{t('ChatPreviewCard.showFile')}</button>
          )}
        </span>
      </div>
      {refused
        ? <p className="chat-preview-note muted">{item.output ?? t('ChatPreviewCard.couldNotDisplayThisFile')}</p>
        : pending
          ? <p className="chat-preview-note muted">{t('ChatPreviewCard.preparingPreview')}</p>
          : node !== null
            ? <p className="chat-preview-note muted">{tr('ChatPreviewCard.fileIsOnRemoteNode', { node: node })}</p>
            : isPreviewImage(path)
              ? <PreviewImage key={generation} path={path} src={src} label={title ?? path} />
              : <iframe key={generation} className="chat-preview-frame" title={title ?? path} src={src} sandbox="allow-scripts" referrerPolicy="no-referrer" inert={!awake} />}
    </div>
  )
}
