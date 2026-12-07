import { useEffect, useRef } from 'react'
import { activateWorkTab, closeWorkTab, openConversationDraft, setSection, useCore, type CoreState } from '../core-store'
import { t } from '../i18n'
import { agentLabel } from '../labels'
import { usePreferences } from '../preferences'
import { DEFAULT_WORKSPACE, workTabKey, type WorkTab } from '../workspace-tabs'
import { localNodeLabel } from '../workspace-nodes'
import { spaceIdOf } from '@conclave/protocol'
import { CloseIcon, PlusIcon } from './icons'
import { globalPageLabel } from '../workspace-tabs'
import './workspace-tabs.css'

function workTabLabel(tab: WorkTab, spaceId: string, { matters, conversations, terminals }: Pick<CoreState, 'matters' | 'conversations' | 'terminals'>) {
  const matterId = tab.kind === 'matter' ? tab.id : tab.kind === 'draft' ? tab.matter?.id : tab.kind === 'conversation' ? tab.matterId : undefined
  const matter = matterId ? matters.find(row => row.id === matterId && row.spaceId === spaceId) : undefined
  if (tab.kind === 'draft') {
    const title = matter?.title ?? tab.label ?? tab.from?.title ?? t('Shell.readyDraft')
    return { title: tab.target?.agent ? `${title} · ${agentLabel(tab.target.agent)}` : title, nodeId: tab.target?.nodeId }
  }
  if (tab.kind === 'conversation') {
    const chat = conversations[tab.id]
    if (chat && spaceIdOf(chat) === spaceId && chat.deletion?.state !== 'running') {
      return { title: `${matter?.title ?? tab.label ?? chat.title} · ${agentLabel(chat.agent)}`, nodeId: chat.nodeId ?? 'local' }
    }
  }
  if (tab.kind === 'terminal') {
    const terminal = terminals.find(row => row.id === tab.id)
    if (terminal && (!terminal.spaceId || terminal.spaceId === spaceId)) return { title: terminal.title, nodeId: terminal.nodeId ?? 'local' }
  }
  return { title: matter?.title, nodeId: undefined }
}

function WorkTabButton({ tab, title, host, showHost, active }: { tab: WorkTab; title: string; host?: string; showHost: boolean; active: boolean }) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (active) button.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, title, host, showHost])
  const key = workTabKey(tab)
  const label = showHost ? `${title} · ${host}` : title
  return (
    <div className="work-tab" data-testid="work-tab" data-tab-kind={tab.kind} data-tab-id={tab.id} data-active={active || undefined}>
      <button type="button" ref={button} data-testid="work-tab-select" aria-current={active ? 'page' : undefined}
        aria-label={label} title={host ? t('Shell.tabHost', { title, node: host }) : title} onClick={() => activateWorkTab(tab)}>
        <span>{title}</span>{showHost && <span className="work-tab-host">{host}</span>}
      </button>
      <button type="button" className="icon-button" data-testid="work-tab-close" aria-label={t('Shell.closeTab', { title: label })}
        onClick={() => closeWorkTab(key)}><CloseIcon /></button>
    </div>
  )
}

export function TabBar() {
  const spaceId = usePreferences(s => s.activeSpaceId)
  const layout = usePreferences(s => s.workspaceTabs[spaceId] ?? DEFAULT_WORKSPACE)
  const settingsOpen = useCore(s => s.settingsOpen)
  const matters = useCore(s => s.matters)
  const conversations = useCore(s => s.conversations)
  const terminals = useCore(s => s.terminals)
  const nodes = useCore(s => s.nodes)
  const tabs = layout.tabs.map(tab => ({ tab, ...workTabLabel(tab, spaceId, { matters, conversations, terminals }) }))
  const remoteTitles = new Set(tabs.filter(({ nodeId }) => nodeId && nodeId !== 'local').map(({ title }) => title))
  return (
    <nav className="work-tab-bar" data-testid="work-tab-bar" aria-label={t('Shell.tabBar')}>
      <button type="button" className="global-work-tab" data-testid="global-work-tab"
        aria-current={!layout.active || settingsOpen ? 'page' : undefined} onClick={() => { if (!settingsOpen) setSection(layout.page) }}>
        {settingsOpen ? t('Assembly.title') : globalPageLabel(layout.page)} <span>{t('Shell.global')}</span>
      </button>
      <div className="work-tab-track">
        {tabs.map(({ tab, title, nodeId }) => {
          if (!title) return null
          const host = nodeId === 'local' ? localNodeLabel() : nodes.find(node => node.id === nodeId)?.label ?? nodeId
          const showHost = !!nodeId && (nodeId !== 'local' || remoteTitles.has(title))
          const key = workTabKey(tab)
          return <WorkTabButton key={key} tab={tab} title={title} host={host} showHost={showHost} active={!settingsOpen && key === layout.active} />
        })}
      </div>
      <button type="button" className="work-tab-add" data-testid="new-work-tab" aria-label={t('Shell.newTab')}
        onClick={() => openConversationDraft()}><PlusIcon /><span>{t('Shell.newTab')}</span></button>
    </nav>
  )
}
