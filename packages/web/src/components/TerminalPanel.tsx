import type { Terminal } from '@conclave/protocol'
import { t, tr } from '../i18n'
import { useEffect, useState } from 'react'
import { addQuote } from '../chat-quotes'
import {
  closeTerminal, openTerminal, selectTerminal, setTerminalMaximized, toggleTerminalPanel, useActiveSpace, useCore,
  useTerminalCommandsSupported, useUserTerminals, type CoreState
} from '../core-store'
import { AgentIcon, CloseIcon, MaximizeIcon, PlusIcon, QuoteIcon, RestoreIcon } from './icons'
import { isMaintenanceTerminal } from '../terminal-visibility'
import { SessionTerminal } from './SessionTerminal'
import { terminalSelection } from './terminal-surface'
import { localNodeLabel, useCoreNodes, useNodeLabel } from '../workspace-nodes'

// Where a passage of the terminal goes: the conversation whose agent runs it, else the chat the
// user has open, a task's included.
function quoteTarget(state: CoreState, terminal: Terminal | undefined): string | null {
  if (terminal?.conversationId) return terminal.conversationId
  return state.selectedConversationId
}

// What the terminal shows, as text to quote: the spaces it pads each row with dropped.
function selectedLines(sessionId: string): string {
  return terminalSelection(sessionId).split('\n').map((line) => line.trimEnd()).join('\n').trim()
}

// Quotes what is selected in the terminal into a chat's input, to ask the agent about it; shown by
// the selection itself. It says where the passage went, then goes.
function QuoteSelection({ terminal, dismiss }: { terminal: Terminal; dismiss: () => void }) {
  const target = useCore((s) => quoteTarget(s, terminal))
  const title = useCore((s) => (target ? s.conversations[target]?.title ?? null : null))
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const timer = setTimeout(dismiss, 1200)
    return () => clearTimeout(timer)
  }, [done, dismiss])
  const quote = () => {
    const text = selectedLines(terminal.sessionId)
    if (!target || !text) return
    addQuote(target, null, text)
    setDone(true)
  }
  if (done) return <span className="terminal-quote-done" role="status">{title ? t('TerminalPanel.quotedIn', { title: title }) : t('TerminalPanel.quotedInComposer')}</span>
  return (
    <button
      type="button"
      className="button terminal-quote-button"
      disabled={!target}
      title={target ? (title ? t('TerminalPanel.quoteInComposer', { title: title }) : t('TerminalPanel.quoteInChatComposer')) : t('TerminalPanel.openAConversationBeforeQuoting')}
      // Keeps the terminal's selection and focus while the click reads it.
      onMouseDown={(event) => event.preventDefault()}
      onClick={quote}
    >{tr('TerminalPanel.quoteInChat', { value1: <QuoteIcon /> })}</button>
  )
}

// Finite commands show how they ended; agent terminals also show whose they are.
function TabLabel({ terminal }: { terminal: Terminal }) {
  const owner = useCore((s) => (terminal.conversationId ? s.conversations[terminal.conversationId] : undefined))
  const node = useNodeLabel(terminal.nodeId)
  const label = terminal.nodeId && terminal.nodeId !== 'local' ? `${node} · ${terminal.title}` : terminal.title
  if (!terminal.command) return <>{label}</>
  const failed = terminal.exited && terminal.exitCode !== 0
  return (
    <>
      {terminal.conversationId && <span className="terminal-tab-agent" aria-hidden="true"><AgentIcon agent={owner?.agent ?? null} /></span>}
      {/* Before the command, which a narrow tab cuts short. */}
      {terminal.exited && <span className="terminal-tab-exit" data-failed={failed || undefined}>{failed ? terminal.exitCode ?? t('SquadWorkPanel.ended') : '✓'}</span>}
      {label}
    </>
  )
}

function tabTitle(terminal: Terminal, owner: string | null): string {
  if (!terminal.command) return terminal.cwd
  const ended = terminal.exited ? t('TerminalPanel.ended', { value1: terminal.exitCode === null || terminal.exitCode === undefined ? '' : t('TerminalPanel.exitCode', { value1: terminal.exitCode }) }) : ''
  return `${terminal.conversationId ? t('TerminalPanel.agentRun', { value1: owner ?? t('BrowserPanel.conversation') }) : ''}${terminal.command}\n${terminal.cwd}${ended}`
}

function TerminalBody({ terminal, autoFocus = true }: { terminal?: Terminal; autoFocus?: boolean }) {
  return <>
    {terminal?.nodeOffline && <div className="node-conversation-offline" role="status">{t('Nodes.offlineHistory')}</div>}
    <div className="terminal-panel-body">
      {terminal ? <SessionTerminal key={terminal.sessionId} sessionId={terminal.sessionId} autoFocus={autoFocus} readOnly={terminal.nodeOffline} selectionAction={dismiss => <QuoteSelection terminal={terminal} dismiss={dismiss} />} /> :
        <p className="inspector-empty muted">{t('InstalledAgentsSettings.openingTerminal')}</p>}
    </div>
  </>
}

export function WorkspaceTerminal({ id, autoFocus = true }: { id: string; autoFocus?: boolean }) {
  const terminal = useCore(s => s.terminals.find(each => each.id === id && !isMaintenanceTerminal(each, s.agentCli, s.agentCliByNode)))
  return (
    <section className="side-panel terminal-panel workspace-terminal" aria-label={t('SettingsPage.terminal')} data-testid="workspace-terminal">
      {terminal && <header className="terminal-panel-header">
        <strong><TabLabel terminal={terminal} /></strong>
        <code title={terminal.cwd}>{terminal.cwd}</code>
        <button type="button" className="button" disabled={terminal.exited} onClick={() => closeTerminal(id)}>{t('Shell.endTerminal')}</button>
      </header>}
      {terminal ? <TerminalBody terminal={terminal} autoFocus={autoFocus} /> : <p className="inspector-empty muted">{t('Shell.terminalEnded')}</p>}
    </section>
  )
}

// The app's own terminals: the user's shells, and commands agents run where the user can watch.
// The dock puts them below the browser when both are open. Hiding the panel leaves them running in
// the daemon; closing a tab ends what runs in it.
export function TerminalPanel() {
  const all = useUserTerminals()
  const inWorkspace = useCore(s => s.settingsOpen ? null : s.terminalWorkTabId)
  const terminals = inWorkspace ? all.filter(terminal => terminal.id !== inWorkspace) : all
  const activeId = useCore((s) => s.activeTerminalId)
  const maximized = useCore((s) => s.terminalMaximized)
  const commandsSupported = useTerminalCommandsSupported()
  const conversations = useCore((s) => s.conversations)
  const nodes = useCoreNodes(false)
  const { space } = useActiveSpace()
  const contextNode = useCore(s => s.selectedConversationId ? s.conversations[s.selectedConversationId]?.nodeId : undefined)
  const [choice, setChoice] = useState<{ spaceId: string; nodeId: string }>()
  const target = (choice?.spaceId === space.id ? choice.nodeId : contextNode) ?? 'local'
  const targetNode = nodes.find(node => node.id === target)
  const ready = target === 'local' || targetNode?.status === 'online'
  const active = terminals.find((terminal) => terminal.id === activeId) ?? terminals.at(-1)
  return (
    <aside className="side-panel terminal-panel" aria-label={t('SettingsPage.terminal')} data-maximized={maximized || undefined}>
      <header className="terminal-panel-header">
        <div className="terminal-tab-strip">
          <div className="terminal-tabs" role="tablist" aria-label={t('SettingsPage.terminal')}>
            {terminals.map((terminal) => (
              <div key={terminal.id} className="terminal-tab" data-active={terminal.id === active?.id || undefined} data-agent={terminal.conversationId ? true : undefined}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={terminal.id === active?.id}
                  title={tabTitle(terminal, terminal.conversationId ? conversations[terminal.conversationId]?.title ?? null : null)}
                  onClick={() => selectTerminal(terminal.id)}
                >
                  <TabLabel terminal={terminal} />
                </button>
                <button type="button" className="terminal-tab-close" aria-label={t('TerminalPanel.closeTerminal', { value1: terminal.title })} title={t('TerminalPanel.closeEndThisTerminal')} onClick={() => closeTerminal(terminal.id)}>
                  ×
                </button>
              </div>
            ))}
          </div>
          {(nodes.length > 0 || target !== 'local') && <select className="input node-picker terminal-node-picker" aria-label={t('Nodes.terminalTarget')} data-testid="terminal-node" value={target} onChange={event => setChoice({ spaceId: space.id, nodeId: event.target.value })}>
            <option value="local">{localNodeLabel()}</option>
            {target !== 'local' && !targetNode && <option value={target} disabled>{target}</option>}
            {nodes.map(node => <option key={node.id} value={node.id} disabled={node.status !== 'online'}>{node.label}</option>)}
          </select>}
          <button type="button" className="tool-button terminal-tab-add" aria-label={t('TerminalPanel.newTerminal')} data-tooltip={t('TerminalPanel.newTerminal')} disabled={!ready} onClick={() => void openTerminal(undefined, target)}>
            <PlusIcon />
          </button>
        </div>
        <button
          type="button"
          className="tool-button"
          aria-label={maximized ? t('BrowserSidePanel.restore') : t('BrowserSidePanel.maximize')}
          data-tooltip={maximized ? t('BrowserSidePanel.restore') : t('BrowserSidePanel.maximize')}
          onClick={() => setTerminalMaximized(!maximized)}
        >
          {maximized ? <RestoreIcon /> : <MaximizeIcon />}
        </button>
        <button type="button" className="tool-button" aria-label={t('TerminalPanel.hideTerminal')} data-tooltip={t('TerminalPanel.hideTerminalKeepsRunning')} onClick={() => void toggleTerminalPanel()}>
          <CloseIcon />
        </button>
      </header>
      <TerminalBody terminal={active} />
    </aside>
  )
}
