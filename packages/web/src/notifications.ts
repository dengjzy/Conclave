import { attentionCount, noticesBetween } from './attention'
import { openUsageCard, selectConversation, useCore } from './core-store'
import { canNotify, notify, onNotificationClick, setBadge } from './desktop-bridge'
import { currentInstalledAgents } from './installed-agents'
import { usePreferences } from './preferences'
import { quotaNoticesBetween } from './quota-notices'
import { scheduleNoticesBetween } from './schedules'

// Reads the store outside React so each change produces one notification.
export function startNotifications(): void {
  if (!canNotify()) return
  let prev = useCore.getState()
  let badge = -1
  useCore.subscribe((next) => {
    if (next.conversations !== prev.conversations || next.unseen !== prev.unseen) {
      const count = attentionCount(next)
      if (count !== badge) {
        badge = count
        setBadge(count)
      }
    }
    const away = usePreferences.getState().notifications && !document.hasFocus()
    if (next.conversations !== prev.conversations && away) {
      noticesBetween(prev, next).forEach(notify)
    }
    if (next.schedules !== prev.schedules && away) {
      scheduleNoticesBetween(prev.schedules, next.schedules).forEach(notify)
    }
    // Advice seen while the window is in front counts as told: the usage bar shows it there.
    if (next.usage !== prev.usage && usePreferences.getState().quotaAdvice) {
      const notices = quotaNoticesBetween(prev.usage, next.usage, Date.now(), sentAdvice, currentInstalledAgents())
      saveSentAdvice()
      if (away) notices.forEach(notify)
    }
    prev = next
  })
  onNotificationClick((target) => {
    if (target.kind === 'conversation') selectConversation(target.id)
    else openUsageCard(target.agent)
  })
}

// The quota advice already told of, kept across restarts so a relaunch does not tell it again.
// Only a convenience: without storage it is told again once per launch.
const SENT_ADVICE_KEY = 'conclave.quotaAdviceSent'
const SENT_ADVICE_MAX = 200
const sentAdvice = loadSentAdvice()

function loadSentAdvice(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SENT_ADVICE_KEY) ?? '[]')
    return new Set(Array.isArray(saved) ? saved.filter((key) => typeof key === 'string') : [])
  } catch {
    return new Set()
  }
}

function saveSentAdvice(): void {
  try {
    localStorage.setItem(SENT_ADVICE_KEY, JSON.stringify([...sentAdvice].slice(-SENT_ADVICE_MAX)))
  } catch {
    // Storage is blocked or full; the set in memory still holds for this launch.
  }
}
