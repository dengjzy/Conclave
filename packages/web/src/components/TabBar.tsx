import { useEffect, useRef } from 'react'
import { activateWorkTab, closeWorkTab, openConversationDraft, setSection, useCore } from '../core-store'
import { t } from '../i18n'
import { agentLabel } from '../labels'
import { usePreferences } from '../preferences'
import { DEFAULT_WORKSPACE, workTabKey, type WorkTab } from '../workspace-tabs'
import { localNodeLabel } from '../workspace-nodes'
import { spaceIdOf } from '@conclave/protocol'
import { CloseIcon, PlusIcon } from './icons'
import { globalPageLabel } from './TopBar'
import './workspace-tabs.css'

export function useWorkTabLabel(tab: WorkTab, spaceId: string): string | null {
  const matterId = tab.kind === 'matter' ? tab.id : tab.kind === 'draft' ? tab.matter?.id : tab.kind === 'conversation' ? tab.matterId : undefined
  const matter = useCore(s => matterId ? s.matters.find(row => row.id === matterId && row.spaceId === spaceId) : undefined)
  const chat = useCore(s => tab.kind === 'conversation' ? s.conversations[tab.id] : undefined)
  const terminal = useCore(s => tab.kind === 'terminal' ? s.terminals.find(row => row.id === tab.id) : undefined)
  const nodeId = chat?.nodeId ?? terminal?.nodeId ?? (tab.kind === 'draft' ? tab.target?.nodeId : undefined)
  const node = useCore(s => nodeId ? s.nodes.find(row => row.id === nodeId)?.label : undefined)
  const target = node ?? (nodeId === 'local' ? localNodeLabel() : nodeId)
  if (tab.kind === 'draft') return [matter?.title ?? tab.label ?? tab.from?.title ?? t('Shell.readyDraft'), tab.target?.agent && agentLabel(tab.target.agent), target].filter(Boolean).join(' · ')
  if (tab.kind === 'conversation' && chat && spaceIdOf(chat) === spaceId && chat.deletion?.state !== 'running') return [matter?.title ?? tab.label ?? chat.title, agentLabel(chat.agent), target].filter(Boolean).join(' · ')
  if (terminal && (!terminal.spaceId || terminal.spaceId === spaceId)) return [terminal.title, target].filter(Boolean).join(' · ')
  return matter?.title ?? null
}

function WorkTabButton({ tab, spaceId, active }: { tab: WorkTab; spaceId: string; active: boolean }) {
  const title = useWorkTabLabel(tab, spaceId)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (active) button.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, title])
  if (!title) return null
  const key = workTabKey(tab)
  return (
    <div className="work-tab" data-testid="work-tab" data-tab-kind={tab.kind} data-tab-id={tab.id} data-active={active || undefined}>
      <button type="button" ref={button} data-testid="work-tab-select" aria-current={active ? 'page' : undefined}
        title={title} onClick={() => activateWorkTab(tab)}><span>{title}</span></button>
      <button type="button" className="icon-button" data-testid="work-tab-close" aria-label={t('Shell.closeTab', { title })}
        onClick={() => closeWorkTab(key)}><CloseIcon /></button>
    </div>
  )
}

export function TabBar() {
  const spaceId = usePreferences(s => s.activeSpaceId)
  const layout = usePreferences(s => s.workspaceTabs[spaceId] ?? DEFAULT_WORKSPACE)
  const settingsOpen = useCore(s => s.settingsOpen)
  return (
    <nav className="work-tab-bar" data-testid="work-tab-bar" aria-label={t('Shell.tabBar')}>
      <button type="button" className="global-work-tab" data-testid="global-work-tab"
        aria-current={!layout.active || settingsOpen ? 'page' : undefined} onClick={() => { if (!settingsOpen) setSection(layout.page) }}>
        {settingsOpen ? t('Assembly.title') : globalPageLabel(layout.page)} <span>{t('Shell.global')}</span>
      </button>
      <div className="work-tab-track">
        {layout.tabs.map(tab => <WorkTabButton key={workTabKey(tab)} tab={tab} spaceId={spaceId} active={!settingsOpen && workTabKey(tab) === layout.active} />)}
      </div>
      <button type="button" className="work-tab-add" data-testid="new-work-tab" aria-label={t('Shell.newTab')}
        onClick={() => openConversationDraft()}><PlusIcon /><span>{t('Shell.newTab')}</span></button>
    </nav>
  )
}
