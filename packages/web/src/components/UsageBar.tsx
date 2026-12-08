import { getLocale, t, tr } from '../i18n'
import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  AGENT_KINDS,
  accountUsage,
  agentAdvice,
  agentDescriptor,
  quotaVerdict,
  tightestWindow,
  usageAccount,
  windowPace,
  usageLevel,
  type AgentAccount,
  type AgentKind,
  type AgentUsage,
  type GlobalResets,
  type QuotaAdvice,
  type ResetCredit,
  type ResetCreditOutcome,
  type ResetCredits,
  type UsageWindow
} from '@conclave/protocol'
import { activateAccount, openUsageCard, setSettingsOpen, spendResetCredit, useActiveSpace, useCore } from '../core-store'
import { accountName, accountsOf } from '../agent-accounts'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { usePreferences } from '../preferences'
import { adviceText, alternativeAgent, paceText } from '../quota-advice-text'
import { clearsText, formatBalance, formatClock, formatDuration, globalResetText, percentText, resetText, shownPercent, SPEND_OUTCOME_TEXT, spendNote, useNow, windowLabel } from '../usage-format'
import { AgentIcon, CheckIcon, InfoIcon } from './icons'
import { Spinner } from './Spinner'
import { forecastRunsOut, useQuotaForecasts } from '../quota-forecast'
import { useNodeUsage } from '../workspace-nodes'

function errorText(usage: AgentUsage): string {
  if (usage.error === 'api-key-rejected') return t('UsageBar.apiKeyRejected')
  return usage.error === 'auth-expired'
    ? t('UsageBar.signInCredentialsExpiredRunToRefresh', { value1: agentDescriptor(usage.agent).cli })
    : t('UsageBar.failedToLoadRetriesAutomatically')
}

// A credit this close to expiring is worth a nudge.
const EXPIRING_SOON_MS = 24 * 60 * 60_000

const expiresSoon = (expiresAt: number | null, now: number) => expiresAt !== null && expiresAt - now < EXPIRING_SOON_MS

function expiryText(expiresAt: number | null, now: number): string {
  if (expiresAt === null) {
    return t('UsageBar.noExpirationDate')
  }
  if (expiresAt <= now) {
    return t('UsageBar.expired')
  }
  const date = new Date(expiresAt)
  const time = date.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false })
  return t('UsageBar.expiresLeft', { value1: date.getMonth() + 1, value2: date.getDate(), time: time, value4: formatDuration(expiresAt - now) })
}

// Spending a reset, from asking first to what came of it: the credit picked by id, or without one
// whichever the service picks. A failed attempt keeps its request id, so retrying it can never
// spend a second one.
type Spending =
  | { phase: 'confirm'; creditId?: string }
  | { phase: 'pending'; creditId?: string; requestId: string }
  | { phase: 'failed'; creditId?: string; requestId: string; error: string }
  | { phase: 'done'; outcome: ResetCreditOutcome }

type SpendProps = {
  spending: Spending | null
  onSpend: (requestId: string, creditId?: string) => void
  onChange: (spending: Spending | null) => void
}

// Under the credit being spent: what it will do, then waiting, or why it did not go through.
function SpendSteps({ usage, credit, spending, onSpend, onChange }: SpendProps & { usage: AgentUsage; credit: ResetCredit | undefined; spending: Spending }) {
  if (spending.phase === 'done') {
    return null
  }
  if (spending.phase === 'pending') {
    return <div className="usage-card-spend-note" role="status">{tr('UsageBar.usingResetCard', { value1: <Spinner /> })}</div>
  }
  const failed = spending.phase === 'failed'
  return (
    <>
      <div className="usage-card-spend-note" role={failed ? 'alert' : undefined} data-failed={failed || undefined}>
        {failed ? spending.error : spendNote(usage, credit?.clears ?? [])}
      </div>
      <div className="usage-card-spend">
        <button type="button" className="button primary" onClick={() => onSpend(failed ? spending.requestId : crypto.randomUUID(), spending.creditId)}>
          {failed ? t('ChatContextMenu.retry') : t('UsageBar.confirmUse')}
        </button>
        <button type="button" className="button" onClick={() => onChange(null)}>{t('ChatCommandSettings.cancel')}</button>
      </div>
    </>
  )
}

export function ResetCreditList({ usage, credits, now, spending, onSpend, onChange, allowSpend = true }: SpendProps & { usage: AgentUsage; credits: ResetCredits; now: number; allowSpend?: boolean }) {
  if (credits.blockedBy === 'cli_version') {
    return <div className="usage-card-credits muted">{t('UsageBar.upgradeClaudeCodeToSeeAvailableResetCards')}</div>
  }
  const unlisted = credits.available - credits.credits.length
  const busy = spending !== null && spending.phase !== 'done'
  const steps = (credit: ResetCredit | undefined) => spending && <SpendSteps usage={usage} credit={credit} spending={spending} onSpend={onSpend} onChange={onChange} />
  // Spent one by one where the service names them; where it does not, it picks the one to spend.
  const byId = allowSpend && credits.usable === true && credits.credits.some((credit) => credit.id)
  const unnamed = allowSpend && credits.usable === true && !byId && credits.available > 0
  const labels = byId ? [] : [...new Set(credits.credits.flatMap((credit) => (credit.label ? [credit.label] : [])))]
  return (
    <div className="usage-card-credits">
      <div className="usage-card-credits-title">{tr('UsageBar.resetCardsAvailable', { value1: credits.available })}</div>
      {labels.map((label) => (
        <div key={label} className="usage-card-credit-label">
          {label}
        </div>
      ))}
      {credits.credits.map((credit, index) => {
        const clears = clearsText(credit.clears)
        if (byId && credit.id) {
          const picked = spending !== null && spending.phase !== 'done' && spending.creditId === credit.id
          return (
            <div key={credit.id} className="usage-card-credit-item">
              <div className="usage-card-credit-row">
                <div className="usage-card-credit-text">
                  <div className="usage-card-credit-label">{credit.label ?? (clears || t('UsageBar.resetCards'))}</div>
                  <div className="usage-card-credit-expiry" data-soon={expiresSoon(credit.expiresAt, now) || undefined}>
                    {expiryText(credit.expiresAt, now)}
                  </div>
                </div>
                {!picked && (
                  <button type="button" className="button" disabled={busy} onClick={() => onChange({ phase: 'confirm', creditId: credit.id })}>{t('KnowledgeBaseSettings.use')}</button>
                )}
              </div>
              {picked && steps(credit)}
            </div>
          )
        }
        return (
          <div key={index} className="usage-card-credit" data-soon={expiresSoon(credit.expiresAt, now) || undefined}>
            {expiryText(credit.expiresAt, now)}
            {clears && ` · ${clears}`}
          </div>
        )
      })}
      {unlisted > 0 && <div className="usage-card-credit">{tr('UsageBar.moreWithoutExpirationDates', { unlisted: unlisted })}</div>}
      {unnamed && (spending === null || spending.phase === 'done' ? (
        <div className="usage-card-spend">
          <button type="button" className="button" onClick={() => onChange({ phase: 'confirm' })}>{t('UsageBar.useOneResetCard')}</button>
        </div>
      ) : steps(credits.credits[0]))}
      {spending?.phase === 'done' && (
        <div className="usage-card-spend-note" role="status" data-outcome={spending.outcome}>{SPEND_OUTCOME_TEXT[spending.outcome]}</div>
      )}
      {!credits.usable && <div className="usage-card-credits-hint">{agentDescriptor(usage.agent, getLocale()).usageWhere}</div>}
    </div>
  )
}

const fullDate = (at: number) => new Date(at).toLocaleString(getLocale(), { hour12: false })

// What the service announced for everyone, from a community tracker: a word that it is not official,
// and the credit the tracker asks for.
export function GlobalResetList({ resets, now }: { resets: GlobalResets; now: number }) {
  const sourceId = useId()
  const text = globalResetText(resets, now)
  const source = (url: string | null, label: string) => url && <a className="usage-card-global-source" href={url} target="_blank" rel="noreferrer">{label}</a>
  const attribution = (
    <span className="usage-card-global-attribution" title="">
      <button type="button" className="usage-card-global-info" aria-label={t('UsageBar.dataSources')} aria-describedby={sourceId}><InfoIcon /></button>
      <span id={sourceId} role="tooltip" className="usage-card-global-tooltip">
        {tr('UsageBar.basedOnAnnouncementsOnXUnofficialInformationData', { value1: <a href="https://limitreset.net" target="_blank" rel="noreferrer">LimitReset</a>, value2: <a href="https://codex-resets.com" target="_blank" rel="noreferrer">Codex Resets</a> })}
      </span>
    </span>
  )
  return (
    <div className="usage-card-global">
      <div className="usage-card-credits-title">{t('SettingsPage.serviceWideReset')}{!text.upcoming && !text.latest && !text.chance && attribution}</div>
      {resets.upcoming && text.upcoming && (
        <div className="usage-card-global-upcoming" title={fullDate(resets.upcoming.at)}>
          {text.upcoming}
          {resets.upcoming.text && <q>{resets.upcoming.text}</q>}
          {source(resets.upcoming.sourceUrl, t('UsageBar.upcomingSource'))}
          {!text.latest && !text.chance && attribution}
        </div>
      )}
      {resets.latest && text.latest && (
        <div className="usage-card-global-line" title={fullDate(resets.latest.at)}>
          {text.latest}
          {source(resets.latest.sourceUrl, t('UsageBar.latestSource'))}
          {!text.chance && attribution}
        </div>
      )}
      {text.chance && <div className="usage-card-global-line">{text.chance}{attribution}</div>}
    </div>
  )
}

// How to spend this agent's quota against its clock, most pressing first.
function AdviceList({ advice, now, alternative }: { advice: readonly QuotaAdvice[]; now: number; alternative: AgentKind | null }) {
  return (
    <div className="usage-card-advice">
      <div className="usage-card-credits-title">{t('UsageBar.advice')}</div>
      {advice.map((item) => (
        <div key={`${item.kind}-${item.window.kind}-${item.window.model}`} className="usage-card-advice-line" data-kind={item.kind}>
          {adviceText(item, now, alternative)}
        </div>
      ))}
    </div>
  )
}

// The agent's accounts, each with the window that would stop it first: picking one makes it the
// account the agent's next process starts on.
function AccountList({ accounts, active, now, accountReadings }: { accounts: readonly AgentAccount[]; active: string; now: number; accountReadings?: readonly AgentUsage[] }) {
  const readings = useCore((s) => accountReadings ?? s.accountUsage)
  const display = usePreferences((s) => s.usageDisplay)
  return (
    <div className="usage-card-accounts">
      <div className="usage-card-credits-title">{t('AgentAccounts.title')}</div>
      <div role="radiogroup" aria-label={t('AgentAccounts.title')}>
        {accounts.map((account) => {
          const usage = accountUsage(readings, account.agent, account.id)
          const general = usage?.windows.filter((window) => window.model === null) ?? []
          const tightest = tightestWindow(general.length ? general : usage?.windows ?? [])
          const spent = quotaVerdict(usage, now).state === 'exhausted'
          const chosen = account.id === active
          return (
            <button
              key={account.id}
              type="button"
              role="radio"
              aria-checked={chosen}
              className="usage-card-account"
              disabled={!account.signedIn}
              title={chosen ? undefined : t('AgentAccounts.switchTo', { value1: accountName(account) })}
              onClick={() => { if (!chosen) void activateAccount(account.agent, account.id) }}
            >
              <span className="usage-card-account-check" aria-hidden="true">{chosen && <CheckIcon />}</span>
              <span className="usage-card-account-name">{accountName(account)}</span>
              {!account.signedIn ? <span className="usage-card-account-value">{t('InstalledAgentsSettings.notSignedIn')}</span> : tightest ? (
                <>
                  <span className="usage-meter" data-level={usageLevel(tightest.usedPercent)} aria-hidden="true">
                    <span style={{ width: `${shownPercent(tightest, display)}%` }} />
                  </span>
                  <span className="usage-card-account-value" data-level={usageLevel(tightest.usedPercent)}>
                    {spent ? t('AgentAccounts.spent') : `${windowLabel(tightest)} ${percentText(tightest, display)}`}
                  </span>
                </>
              ) : <span className="usage-card-account-value">{t('AgentAccounts.noUsage')}</span>}
            </button>
          )
        })}
      </div>
      <button type="button" className="link-button usage-card-accounts-manage" onClick={() => setSettingsOpen(true, 'accounts')}>{t('AgentAccounts.manage')}</button>
    </div>
  )
}

const CARD_WIDTH = 340
// Hovering past on the way somewhere else should not flash a card.
const CARD_DELAY_MS = 300
const CARD_HIDE_DELAY_MS = 200

// Every window in full, above the segment. Rendered into <body> at a fixed position: inside the
// status bar it would be clipped, and a button may not contain it.
export function UsageCard({ usage, accounts, accountLabel, accountReadings, local = true, now, advice, alternative, showPace, anchor, id, cardRef, onEnter, onLeave, onRefresh, refreshing, spending, onSpend, onSpendingChange }: {
  usage: AgentUsage
  // The agent's accounts, where it has more than one to switch between; the shown one's name.
  accounts: readonly AgentAccount[]
  accountLabel: string | null
  accountReadings?: readonly AgentUsage[]
  local?: boolean
  now: number
  // Empty, and no pace beside the windows, while the user has quota advice off.
  advice: readonly QuotaAdvice[]
  alternative: AgentKind | null
  showPace: boolean
  anchor: DOMRect
  id: string
  cardRef: RefObject<HTMLDivElement | null>
  onEnter: () => void
  onLeave: () => void
  onRefresh: () => void
  refreshing: boolean
  spending: Spending | null
  onSpend: (requestId: string, creditId?: string) => void
  onSpendingChange: (spending: Spending | null) => void
}) {
  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - CARD_WIDTH - 8))
  const forecasts = useQuotaForecasts().filter((entry) => entry.agent === usage.agent && entry.account === usageAccount(usage))
  const bottom = window.innerHeight - anchor.top + 6
  const footer =
    usage.status === 'error'
      ? `${errorText(usage)}${usage.windows.length > 0 || usage.balances?.length ? t('UsageBar.dataAsOf', { value1: formatClock(usage.updatedAt, now) }) : ''}`
      : t('UsageBar.updatedAgo', { value1: formatDuration(now - usage.updatedAt) })
  return (
    <div
      id={id}
      ref={cardRef}
      role="dialog"
      tabIndex={-1}
      aria-label={t('UsageBar.usageQuota', { value1: agentLabel(usage.agent) })}
      className="usage-card"
      style={{ left, bottom, width: CARD_WIDTH, maxHeight: Math.max(0, anchor.top - 14) }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onFocusCapture={onEnter}
      onBlurCapture={onLeave}
    >
      <div className="usage-card-title">
        {agentLabel(usage.agent)}
        {accountLabel && <span className="muted"> · {accountLabel}</span>}
        {usage.plan && <span className="muted"> · {usage.plan}</span>}
      </div>
      {usage.windows.map((window) => {
        const used = Math.round(window.usedPercent)
        const pace = showPace ? paceText(windowPace(window, now), now) : null
        // Said only where the window runs out before it resets: that it lasts, the bar already shows.
        const runsOut = local && showPace && window.usedPercent < 100
          ? forecastRunsOut(forecasts.find((forecast) => forecast.window.kind === window.kind && forecast.window.model === window.model))
          : null
        return (
          <div key={`${window.kind}-${window.model}`} className="usage-card-row" data-level={usageLevel(window.usedPercent)}>
            <span className="usage-card-label">{windowLabel(window)}</span>
            <span className="usage-meter" aria-hidden="true">
              <span style={{ width: `${used}%` }} />
            </span>
            <span className="usage-card-value">{tr('UsageBar.usedRemaining', { used: used, value2: 100 - used, value3: pace && (
                <span className="usage-card-pace" title={pace.detail}>
                  {' · '}
                  {pace.label}
                </span>
              ) })}</span>
            {window.resetsAt !== null && <span className="usage-card-reset">{resetText(window, now)}</span>}
            {runsOut && <span className="usage-card-forecast" title={runsOut.basis}>{t('UsageBar.runsOutAt', { value1: formatClock(runsOut.at, now) })}</span>}
          </div>
        )
      })}
      {usage.balances?.map((balance) => (
        <div key={`${balance.id}-${balance.currency}`} className="usage-card-balance">
          <div className="usage-card-balance-total">
            <span>{balance.name} ({balance.currency})</span>
            <span>{t('UsageBar.balanceRemaining', { value1: formatBalance(balance.total, balance.currency) })}</span>
          </div>
          <div className="usage-card-balance-breakdown">
            <span>{t('UsageBar.balanceGranted', { value1: formatBalance(balance.granted, balance.currency) })}</span>
            <span>{t('UsageBar.balanceToppedUp', { value1: formatBalance(balance.toppedUp, balance.currency) })}</span>
          </div>
          {!balance.available && <span className="usage-card-balance-warning">{t('UsageBar.balanceUnavailable')}</span>}
        </div>
      ))}
      {advice.length > 0 && <AdviceList advice={advice} now={now} alternative={alternative} />}
      {usage.resetCredits && (usage.resetCredits.available > 0 || usage.resetCredits.blockedBy || spending) && (
        <ResetCreditList usage={usage} credits={usage.resetCredits} now={now} spending={spending} onSpend={onSpend} onChange={onSpendingChange} allowSpend={local} />
      )}
      {usage.globalResets && <GlobalResetList resets={usage.globalResets} now={now} />}
      {local && accounts.length > 1 && <AccountList accounts={accounts} active={usageAccount(usage)} now={now} accountReadings={accountReadings} />}
      <div className="usage-card-footer">
        <span>{footer}</span>
        <button type="button" className="link-button usage-card-refresh" disabled={refreshing} onClick={onRefresh}>
          {refreshing ? t('UsageBar.refreshing') : t('UsageBar.refreshNow')}
        </button>
      </div>
    </div>
  )
}

// Model-specific caps only take footer space once they are the ones about to bite,
// unless an account only reports model-grouped windows.
function inlineWindows(windows: readonly UsageWindow[]): readonly UsageWindow[] {
  const shown = windows.filter((window) => window.model === null || usageLevel(window.usedPercent) !== 'normal')
  return shown.length ? shown : windows
}

function UsageSegment({ usage, now, allUsage, accountReadings, installed, local, onRefresh }: {
  usage: AgentUsage
  now: number
  allUsage: readonly AgentUsage[]
  accountReadings: readonly AgentUsage[]
  installed: readonly AgentKind[]
  local: boolean
  onRefresh: () => Promise<void>
}) {
  const display = usePreferences((s) => s.usageDisplay)
  const adviceOn = usePreferences((s) => s.quotaAdvice)
  const requested = useCore((s) => local && s.usageCardAgent === usage.agent)
  const allAccounts = useCore((s) => local ? s.accounts : null)
  const accounts = accountsOf(allAccounts, usage.agent)
  const shownAccount = accounts.length > 1 ? accounts.find((account) => account.id === usageAccount(usage)) : undefined
  const accountLabel = shownAccount ? accountName(shownAccount) : null
  const advice = adviceOn ? agentAdvice(usage, now) : []
  const alternative = advice.length > 0 ? alternativeAgent(usage.agent, allUsage, installed, now) : null
  // Worth a mark on the status bar: quota about to go unused, or running out early.
  const nudge = advice.find((item) => item.kind === 'use-more' || item.kind === 'slow-down')
  const windows = inlineWindows(usage.windows)
  const tightest = tightestWindow(windows)
  const balance = usage.balances?.[0]
  const cardId = useId()
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [pinned, setPinned] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [spending, setSpending] = useState<Spending | null>(null)
  const cardOpen = anchor !== null
  // Asking, waiting or failed: the card stays put however the pointer wanders.
  const holding = spending !== null && spending.phase !== 'done'
  const trigger = useRef<HTMLButtonElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const close = useCallback(() => {
    clearTimeout(timer.current)
    setPinned(false)
    setAnchor(null)
  }, [])
  const show = (element: HTMLElement, delay: number) => {
    if (pinned) return
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setAnchor(element.getBoundingClientRect()), delay)
  }
  const hide = () => {
    clearTimeout(timer.current)
    if (!pinned && !holding) timer.current = setTimeout(() => setAnchor(null), CARD_HIDE_DELAY_MS)
  }
  const keepOpen = () => clearTimeout(timer.current)
  const refresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await onRefresh()
    } finally {
      setRefreshing(false)
    }
  }
  const spend = async (requestId: string, creditId?: string) => {
    setSpending({ phase: 'pending', creditId, requestId })
    try {
      setSpending({ phase: 'done', outcome: await spendResetCredit(usage.agent, requestId, creditId, usageAccount(usage)) })
    } catch (error) {
      setSpending({ phase: 'failed', creditId, requestId, error: error instanceof Error ? error.message : String(error) })
    }
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  // A closed card starts over, but one still spending reports when it is next opened.
  useEffect(() => {
    if (!anchor) setSpending((spending) => (spending?.phase === 'pending' ? spending : null))
  }, [anchor])
  useEffect(() => {
    if (!cardOpen) return
    const group = trigger.current?.parentElement
    const reposition = () => {
      if (trigger.current) setAnchor(trigger.current.getBoundingClientRect())
    }
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !trigger.current?.contains(event.target) && !card.current?.contains(event.target)) close()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close()
      trigger.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', reposition)
    group?.addEventListener('scroll', reposition)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', reposition)
      group?.removeEventListener('scroll', reposition)
    }
  }, [cardOpen, close])
  useEffect(() => {
    if (pinned) card.current?.focus({ preventScroll: true })
  }, [pinned])
  // A quota notification clicked: open this card as a click on it would.
  useEffect(() => {
    if (!requested || !trigger.current) return
    clearTimeout(timer.current)
    trigger.current.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    setAnchor(trigger.current.getBoundingClientRect())
    setPinned(true)
    openUsageCard(null)
  }, [requested])
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="usage-segment"
        data-stale={usage.status === 'error' || undefined}
        title={tightest ? `${agentLabel(usage.agent)} · ${windowLabel(tightest)} ${percentText(tightest, display)}` : undefined}
        aria-haspopup="dialog"
        aria-expanded={cardOpen}
        aria-controls={anchor ? cardId : undefined}
        onMouseEnter={(event) => show(event.currentTarget, CARD_DELAY_MS)}
        onMouseLeave={hide}
        onClick={(event) => {
          if (pinned) close()
          else {
            clearTimeout(timer.current)
            setAnchor(event.currentTarget.getBoundingClientRect())
            setPinned(true)
          }
        }}
      >
        <span className="usage-agent" role="img" aria-label={agentLabel(usage.agent)}>
          <AgentIcon agent={usage.agent} />
        </span>
        {tightest && (
          <>
            <span className="usage-window" data-level={usageLevel(tightest.usedPercent)}>
              <span className="usage-window-name">{windowLabel(tightest)} </span>{percentText(tightest, display)}
            </span>
            <span className="usage-meter" data-level={usageLevel(tightest.usedPercent)} aria-hidden="true">
              <span style={{ width: `${shownPercent(tightest, display)}%` }} />
            </span>
          </>
        )}
        {!tightest && balance && (
          <span className="usage-balance">
            {t('UsageBar.balanceRemaining', { value1: formatBalance(balance.total, balance.currency) })}
            {!balance.available && <span className="usage-stale" role="img" aria-label={t('UsageBar.balanceUnavailable')}> ⚠</span>}
          </span>
        )}
        {usage.globalResets?.upcoming
          ? <span className="usage-advice-dot" role="img" aria-label={t('UsageBar.resettingSoon')} />
          : nudge && <span className="usage-advice-dot" data-kind={nudge.kind} role="img" aria-label={t('UsageBar.quotaAdviceAvailable')} />}
        {usage.status === 'error' && (
          <span className="usage-stale" role="img" aria-label={errorText(usage)}>
            ⚠
          </span>
        )}
      </button>
      {anchor && createPortal(
        <UsageCard
          usage={usage}
          accounts={accounts}
          accountLabel={accountLabel}
          accountReadings={accountReadings}
          local={local}
          now={now}
          advice={advice}
          alternative={alternative}
          showPace={adviceOn}
          anchor={anchor}
          id={cardId}
          cardRef={card}
          onEnter={keepOpen}
          onLeave={hide}
          onRefresh={() => void refresh()}
          refreshing={refreshing}
          spending={spending}
          onSpend={(requestId, creditId) => void spend(requestId, creditId)}
          onSpendingChange={setSpending}
        />,
        document.body
      )}
    </>
  )
}

export function UsageBar() {
  const { space } = useActiveSpace()
  const visible = usePreferences((s) => s.showUsage)
  const remoteNode = useCore(s => s.nodes.find(node => node.id === space.defaultNodeId &&
    node.id !== 'local' && node.transport.kind === 'core' && node.status === 'online' &&
    (node.allowedSpaces === null || node.allowedSpaces.includes(space.id))
  ))
  const { usage, accountUsage, nodeId, refresh } = useNodeUsage(visible ? remoteNode?.id : undefined)
  const localAgents = useInstalledAgents()
  const hidden = usePreferences((s) => s.hiddenUsageAgents)
  const now = useNow(60_000)

  // An older core has no usage methods: show nothing rather than a dead segment.
  if (!visible || (usage === null && !remoteNode)) {
    return null
  }
  const known = AGENT_KINDS.map((agent) => usage?.[agent]).filter((entry) => entry !== undefined)
  const installed = remoteNode ? known.map(entry => entry.agent) : localAgents
  const selected = known.filter((entry) => !hidden.includes(entry.agent))
  if (known.length > 0 && selected.length === 0) return null
  const shown = selected.filter((entry) => entry.status !== 'signed-out')
  const hint = known.length === 0 ? t('UsageBar.loadingUsageQuota') : shown.length === 0
    ? t('UsageBar.noSignInDetectedForUsageQuotaAppears', { value1: new Intl.ListFormat(getLocale(), { type: 'disjunction' }).format(selected.map((entry) => agentLabel(entry.agent))) })
    : undefined

  return (
    <div className="statusbar-group" role="group" aria-label={t('UsageBar.agentUsageQuota')}>
      {remoteNode && <span className="usage-node-tag" title={remoteNode.label}>{remoteNode.label}</span>}
      {hint && <span className="statusbar-hint" title={hint} aria-label={hint}>{t('SettingsPage.quota')} —</span>}
      {shown.map((entry) => (
        <UsageSegment key={`${nodeId}:${entry.agent}`} usage={entry} now={now} allUsage={known} accountReadings={accountUsage}
          installed={installed} local={nodeId === 'local'} onRefresh={refresh} />
      ))}
    </div>
  )
}
