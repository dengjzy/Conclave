export type SelfReloadInput = {
  runningCommit: string | undefined
  diskCommit: string | undefined
  // systemd sets INVOCATION_ID for a unit; a supervisor can opt in with CONCLAVE_SELF_RELOAD=1.
  supervised: boolean
  activeSessions: number
  activeTerminals: number
}

export type SelfReloadDecision = {
  pendingRestart: boolean
  exit: boolean
}

const DEFAULT_INTERVAL_MS = 5 * 60_000
let pendingRestart = false

// An idle process may hand over to the new build; one holding an agent or a PTY never does.
export function decideSelfReload(input: SelfReloadInput): SelfReloadDecision {
  const pending = Boolean(input.diskCommit && input.diskCommit !== input.runningCommit)
  const idle = input.activeSessions === 0 && input.activeTerminals === 0
  return { pendingRestart: pending, exit: pending && input.supervised && idle }
}

export function selfReloadSupervised(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.INVOCATION_ID) || env.CONCLAVE_SELF_RELOAD === '1'
}

export function selfReloadInterval(env: NodeJS.ProcessEnv = process.env): number {
  const configured = Number(env.CONCLAVE_SELF_RELOAD_MS)
  return Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_INTERVAL_MS
}

export function markPendingRestart(): void {
  pendingRestart = true
}

export function isPendingRestart(): boolean {
  return pendingRestart
}

export function resetPendingRestart(): void {
  pendingRestart = false
}
