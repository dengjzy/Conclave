import { useEffect, useRef } from 'react'
import { aggregateLineStatus, peerChildrenOf } from '../peer-child-lines'
import { closeConversationTab, openConversationDraft, selectConversation, useCore } from '../core-store'
import { t } from '../i18n'
import { PRIMARY_KEY_LABEL } from '../shortcut-keys'
import { AgentIcon, CloseIcon, PlusIcon } from './icons'
import { LineStatusMark } from './LineStatusMark'
import './line-controls.css'

export function LineTabBar({ tabs }: { tabs: readonly string[] }) {
  const active = useCore(s => s.selectedConversationId)
  const conversations = useCore(s => s.conversations)
  const unseen = useCore(s => s.unseen)
  const activeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => { activeButton.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [active])
  return (
    <nav className="line-tab-bar" aria-label={t('LineTabBar.title')}>
      {tabs.map(id => {
        const line = conversations[id]
        if (!line) return null
        const closeLabel = t('LineTabBar.close', { title: line.title })
        return (
          <div className="line-session-tab" key={id} data-active={active === id} onMouseDown={event => {
            if (event.button === 1) event.preventDefault()
          }} onAuxClick={event => {
            if (event.button === 1) { event.preventDefault(); closeConversationTab(id) }
          }}>
            <button type="button" className="line-tab-select" data-line-tab={id} ref={active === id ? activeButton : null}
              aria-current={active === id || undefined} onClick={() => selectConversation(id)} title={line.title}>
              <AgentIcon agent={line.agent} />
              <span className="line-truncate">{line.title}</span>
              <LineStatusMark status={aggregateLineStatus(line, peerChildrenOf(id, conversations), unseen)} />
            </button>
            <button type="button" className="icon-button line-tab-close" aria-label={closeLabel} title={closeLabel} onClick={() => closeConversationTab(id)}><CloseIcon /></button>
          </div>
        )
      })}
      <button type="button" className="icon-button line-tab-new" data-testid="line-tab-new"
        aria-label={t('ConversationDraft.newConversation')} title={`${t('ConversationDraft.newConversation')} (${PRIMARY_KEY_LABEL}N)`}
        onClick={() => openConversationDraft()}><PlusIcon /></button>
    </nav>
  )
}
