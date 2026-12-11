import { agentCliAccess } from './agent-cli-access'
import { runtimeProcessEnv } from './runtime-path'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, readdir, rm, unlink } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import {
  AGENT_KINDS, AgentAccountId, AgentKind, DEFAULT_ACCOUNT, accountsSupported, activeAccount, agentDescriptor, pickAccount, quotaVerdict, accountUsage,
  type AgentAccount, type AgentAccounts, type AgentUsage, type Terminal
} from '@conclave/protocol'
import { planLaunch, readJsonIfExists, writePrivateJson, type SessionInfo } from '@conclave/protocol/node'
import { adapterOf } from './agents'
import type { AccountSupport } from './agents/agent-adapter'
import { Rejection } from './rejection'

// What the file keeps of an account; whether it is signed in is read again at each load.
const Saved = z.object({
  id: AgentAccountId,
  agent: AgentKind,
  label: z.string().nullable(),
  email: z.string().nullable(),
  plan: z.string().nullable(),
  createdAt: z.number()
})
type Saved = z.infer<typeof Saved>
const SavedFile = z.object({
  version: z.literal(1),
  accounts: z.array(Saved),
  active: z.partialRecord(AgentKind, AgentAccountId),
  autoSwitch: z.boolean()
})

const LOGOUT_TIMEOUT_MS = 30_000
const LOGIN_EXIT_TIMEOUT_MS = 5_000

export type AccountDeps = {
  // Signs in, in a terminal the user follows.
  signIn(argv: { command: string; args: readonly string[] }, env: Record<string, string>, title: string, agent?: AgentKind): Promise<Terminal>
  waitForExit(terminalId: string): Promise<number | null>
  processes?(): Promise<readonly SessionInfo[]>
  // An account was signed in, or out, or removed: its usage is worth reading now, or no more.
  accountChanged(agent: AgentKind, id: string, removed: boolean): void
  changed(accounts: AgentAccounts): void
  newId?(): string
  // Runs the CLI's sign-out to its end, whatever it says.
  signOut?(command: string, args: readonly string[], env: Record<string, string>): Promise<void>
}

// What an agent's process starts on: the account, and the variables pointing it at its folder
// (none for the user's own).
export type AccountLaunch = { id: string; env: Record<string, string> | null }

function support(agent: AgentKind): AccountSupport {
  const accounts = adapterOf(agent).accounts
  if (!accountsSupported(agent) || !accounts) throw new Rejection('account-unsupported', `${agentDescriptor(agent).label} 不支持多账号`)
  return accounts
}

// The agents' accounts (Settings → Agent → 账号): the list in one file, each account but the user's
// own in a folder under `root`, named by its id and never moved, since Claude Code keys its sign-in
// by the folder's exact path. Changes run one at a time.
export class AgentAccountStore {
  private saved: Saved[] = []
  private active: Partial<Record<AgentKind, string>> = {}
  private autoSwitch = true
  private readonly signedIn = new Map<string, boolean>()
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly file: string,
    private readonly root: string,
    private readonly deps: AccountDeps
  ) {}

  async load(): Promise<void> {
    try {
      const raw = await readJsonIfExists(this.file)
      const parsed = raw === undefined ? null : SavedFile.safeParse(raw)
      if (parsed && !parsed.success) console.error(`[conclave-core] ${this.file} is not a list of accounts; ignoring it until one is saved`)
      if (parsed?.success) ({ accounts: this.saved, active: this.active, autoSwitch: this.autoSwitch } = parsed.data)
    } catch (error) {
      console.error(`[conclave-core] cannot read ${this.file}:`, error instanceof Error ? error.message : error)
    }
    await Promise.all(this.list().accounts.map((account) => this.check(account.agent, account.id)))
  }

  list(): AgentAccounts {
    const accounts = AGENT_KINDS.filter(accountsSupported).flatMap((agent) => {
      const own = this.saved.find((each) => each.agent === agent && each.id === DEFAULT_ACCOUNT)
      return [own ?? { id: DEFAULT_ACCOUNT, agent, label: null, email: null, plan: null, createdAt: 0 }, ...this.saved.filter((each) => each.agent === agent && each.id !== DEFAULT_ACCOUNT)]
    })
    return {
      accounts: accounts.map((account): AgentAccount => ({ ...account, signedIn: this.signedIn.get(key(account.agent, account.id)) ?? false })),
      active: Object.fromEntries(AGENT_KINDS.filter(accountsSupported).map((agent) => [agent, this.activeOf(agent)])),
      autoSwitch: this.autoSwitch
    }
  }

  autoSwitching(): boolean {
    return this.autoSwitch
  }

  activeOf(agent: AgentKind): string {
    const id = activeAccount({ active: this.active }, agent)
    return this.find(agent, id) ? id : DEFAULT_ACCOUNT
  }

  // The folder an account runs in; undefined for the user's own.
  home(agent: AgentKind, id: string): string | undefined {
    return id === DEFAULT_ACCOUNT ? undefined : path.join(this.root, agent, id)
  }

  // A selected account may have been removed while the stage prepared its other files.
  validateLaunch(agent: AgentKind, id: string): void { this.require(agent, id) }

  // Where the agent's next process runs, its folder readied; null for an agent without accounts.
  async launch(agent: AgentKind, picked?: string): Promise<AccountLaunch | null> {
    const accounts = adapterOf(agent).accounts
    if (!accountsSupported(agent) || !accounts) return null
    const id = picked ?? this.activeOf(agent)
    this.require(agent, id)
    const home = this.home(agent, id)
    if (home && await accounts.needsIdlePreparation?.(home)) {
      const release = await this.reserveCredentials(agent, true)
      try {
        this.require(agent, id)
        await accounts.prepare(home)
        return { id, env: accounts.env(home) }
      } finally { release?.() }
    }
    const launch = async () => {
      if (accounts.requiresIdleCredentials) await this.requireCredentialProcessesIdle(agent, true)
      this.require(agent, id)
      if (!home) return { id, env: null }
      await accounts.prepare(home)
      return { id, env: accounts.env(home) }
    }
    return accounts.requiresIdleCredentials ? agentCliAccess.use(agent, launch) : launch()
  }

  // Usage also reads the user's own login for agents without managed accounts.
  homes(): Array<{ agent: AgentKind; id: string; home: string | undefined }> {
    const accounts = this.list().accounts
    return AGENT_KINDS.flatMap((agent) => accountsSupported(agent)
      ? accounts.filter((account) => account.agent === agent).map((account) => ({ agent, id: account.id, home: this.home(agent, account.id) }))
      : [{ agent, id: DEFAULT_ACCOUNT, home: undefined }])
  }

  async refreshIdentity(agent: AgentKind, id: string): Promise<void> {
    // Usage also polls the user's own login of agents without accounts, which has no identity to refresh.
    if (!accountsSupported(agent)) return
    this.require(agent, id)
    await this.check(agent, id)
  }

  async add(agent: AgentKind, label: string | null): Promise<{ account: AgentAccount; terminal: Terminal }> {
    const accounts = support(agent)
    return this.serially(async () => {
      const id = this.deps.newId?.() ?? randomBytes(4).toString('hex')
      const home = this.home(agent, id)!
      const release = await this.reserveCredentials(agent)
      try {
        await accounts.prepare(home)
        await this.write([...this.saved, { id, agent, label: label || null, email: null, plan: null, createdAt: Date.now() }])
        const terminal = await this.signIn(agent, id, release)
        return { account: this.require(agent, id), terminal }
      } catch (error) {
        release?.()
        throw error
      }
    })
  }

  async login(agent: AgentKind, id: string): Promise<Terminal> {
    const accounts = support(agent)
    this.require(agent, id)
    const home = this.home(agent, id)
    const release = await this.reserveCredentials(agent, Boolean(home && await accounts.needsIdlePreparation?.(home)))
    try {
      if (home) await accounts.prepare(home)
      return await this.signIn(agent, id, release)
    } catch (error) {
      release?.()
      throw error
    }
  }

  async rename(agent: AgentKind, id: string, label: string | null): Promise<AgentAccount> {
    support(agent)
    return this.serially(async () => {
      const current = this.require(agent, id)
      await this.write(this.upsert({ ...current, label: label || null }))
      return this.require(agent, id)
    })
  }

  // Signs it out, so its keychain item goes too, then drops its folder: its links first, which
  // lead into the user's own folder.
  async remove(agent: AgentKind, id: string): Promise<void> {
    const accounts = support(agent)
    if (id === DEFAULT_ACCOUNT) throw new Rejection('account-default', '本机账号不能删除')
    return this.serially(async () => {
      this.require(agent, id)
      const home = this.home(agent, id)!
      const release = await this.reserveCredentials(agent)
      try {
        const logout = () => accounts.logoutAccount ? accounts.logoutAccount(home) : (this.deps.signOut ?? runQuietly)(agentDescriptor(agent).cli, accounts.logout, accounts.env(home))
        await (release ? logout() : agentCliAccess.use(agent, logout))
        const active = { ...this.active }
        if (active[agent] === id) delete active[agent]
        this.active = active
        await this.write(this.saved.filter((each) => !(each.agent === agent && each.id === id)))
        if (!accounts.preserveHistoryHome) {
          for (const name of await readdir(home).catch(() => [])) {
            const entry = path.join(home, name)
            if ((await lstat(entry)).isSymbolicLink()) await unlink(entry)
          }
          await rm(home, { recursive: true, force: true })
        }
        this.signedIn.delete(key(agent, id))
        this.deps.accountChanged(agent, id, true)
      } finally {
        release?.()
      }
    })
  }

  async activate(agent: AgentKind, id: string): Promise<AgentAccounts> {
    support(agent)
    this.require(agent, id)
    await this.setActive(agent, id)
    return this.list()
  }

  // Takes effect at once, for whatever starts next; the file follows.
  private setActive(agent: AgentKind, id: string): Promise<void> {
    if (this.activeOf(agent) === id) return Promise.resolve()
    this.active = { ...this.active, [agent]: id }
    return this.serially(() => this.write(this.saved)).then(() => this.deps.accountChanged(agent, id, false))
  }

  async setAutoSwitch(autoSwitch: boolean): Promise<AgentAccounts> {
    return this.serially(async () => {
      this.autoSwitch = autoSwitch
      await this.write(this.saved)
      return this.list()
    })
  }

  // An account ran out: with auto-switch on, the agent moves to the next with quota, unless it has
  // moved off that account already. The account it is on afterwards, or null where it stays.
  switchFrom(agent: AgentKind, spent: string, usage: readonly AgentUsage[], now: number): string | null {
    if (!this.autoSwitch || !accountsSupported(agent)) return null
    const current = this.activeOf(agent)
    if (current !== spent && quotaVerdict(accountUsage(usage, agent, current), now).state !== 'exhausted') return current
    const next = pickAccount(this.list().accounts, usage, agent, spent, now)
    if (!next) return null
    this.setActive(agent, next.id).catch((error: unknown) => console.error('[conclave-core] cannot save the active account', error))
    return next.id
  }

  // A reading came in: an active account found spent moves its agent on, as a limit hit would.
  observeUsage(usage: readonly AgentUsage[], now: number): void {
    if (!this.autoSwitch) return
    for (const agent of AGENT_KINDS.filter(accountsSupported)) {
      const current = this.activeOf(agent)
      if (quotaVerdict(accountUsage(usage, agent, current), now).state === 'exhausted') this.switchFrom(agent, current, usage, now)
    }
  }

  // The plan a reading names, kept for when the account is not being read.
  notePlan(agent: AgentKind, id: string, plan: string | null): void {
    const current = this.find(agent, id)
    if (!current || !plan || current.plan === plan) return
    void this.serially(() => this.write(this.upsert({ ...current, plan }))).catch(() => {})
  }

  private async signIn(agent: AgentKind, id: string, reserved?: () => void): Promise<Terminal> {
    const accounts = support(agent)
    const home = this.home(agent, id)
    const name = this.require(agent, id)
    const title = `登录 ${agentDescriptor(agent).label}${name.label ? `（${name.label}）` : ''}`
    const release = reserved ?? await this.reserveCredentials(agent)
    try {
      const signIn = async () => {
        const command = await accounts.loginCommand?.(home) ?? { command: agentDescriptor(agent).cli, args: accounts.login, env: {} }
        return this.deps.signIn(command, { ...(home ? accounts.env(home) : {}), ...command.env }, title, agent)
      }
      const terminal = await (release ? signIn() : agentCliAccess.use(agent, signIn))
      void this.deps.waitForExit(terminal.id)
        .then(() => release ? this.waitForCredentialExit(terminal) : undefined)
        .finally(release)
        .then(() => this.check(agent, id))
        .then(() => this.deps.accountChanged(agent, id, false))
        .catch((error: unknown) => console.error('[conclave-core] cannot refresh signed-in account:', error))
      return terminal
    } catch (error) {
      release?.()
      throw error
    }
  }

  private async reserveCredentials(agent: AgentKind, idlePreparation = false): Promise<(() => void) | undefined> {
    if (!support(agent).requiresIdleCredentials && !idlePreparation) return undefined
    const blocked = new Rejection('account-credentials-active', `${agentDescriptor(agent).label} 正在登录或更改账号，请完成后重试`)
    let release: (() => void) | undefined
    try {
      release = agentCliAccess.reserve(agent, blocked)
      await this.requireCredentialProcessesIdle(agent)
      return release
    } catch (error) {
      release?.()
      if (error instanceof Rejection && error.reason === 'agent-cli-active') throw new Rejection('account-credentials-active', `请先结束 ${agentDescriptor(agent).label} 的运行或登录，再更改账号`)
      throw error
    }
  }

  private async waitForCredentialExit(terminal: Terminal): Promise<void> {
    if (!this.deps.processes) return
    const deadline = Date.now() + LOGIN_EXIT_TIMEOUT_MS
    while ((await this.deps.processes()).some((session) => session.sessionId === terminal.sessionId && !session.exited)) {
      if (Date.now() >= deadline) throw new Rejection('account-credentials-active', '登录进程仍未退出，请稍后重试')
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }

  private async requireCredentialProcessesIdle(agent: AgentKind, loginOnly = false): Promise<void> {
    const processes = await this.deps.processes?.() ?? []
    const busy = processes.some((session) => !session.exited && (loginOnly
      ? session.agent === agent && session.io === 'pty'
      : session.agent === agent || (!session.agent && session.io === 'pipe')))
    if (busy) throw new Rejection('account-credentials-active', loginOnly
      ? `${agentDescriptor(agent).label} 正在登录，请完成后重试`
      : `请先结束 ${agentDescriptor(agent).label} 的运行或登录，再更改账号`)
  }

  async refresh(agent: AgentKind): Promise<void> {
    await Promise.all(this.list().accounts.filter((account) => account.agent === agent).map((account) => this.check(agent, account.id)))
  }

  // Reads again whether the account is signed in and as whom.
  private async check(agent: AgentKind, id: string): Promise<void> {
    if (agentCliAccess.blocked(agent)) return
    return agentCliAccess.use(agent, () => this.checkIdentity(agent, id))
  }

  private async checkIdentity(agent: AgentKind, id: string): Promise<void> {
    const adapter = adapterOf(agent)
    const home = this.home(agent, id)
    const signedIn = await adapter.signedIn?.(home).catch(() => false) ?? false
    const { email } = await adapter.accounts?.identity(home).catch(() => ({ email: null })) ?? { email: null }
    const current = this.find(agent, id)
    const changed = this.signedIn.get(key(agent, id)) !== signedIn
    this.signedIn.set(key(agent, id), signedIn)
    if (current && email && current.email !== email) {
      await this.serially(() => this.write(this.upsert({ ...current, email }))).catch(() => {})
    } else if (changed) {
      this.deps.changed(this.list())
    }
  }

  private find(agent: AgentKind, id: string): Saved | null {
    if (!accountsSupported(agent)) return null
    return this.saved.find((each) => each.agent === agent && each.id === id) ??
      (id === DEFAULT_ACCOUNT ? { id, agent, label: null, email: null, plan: null, createdAt: 0 } : null)
  }

  private require(agent: AgentKind, id: string): AgentAccount {
    if (!this.find(agent, id)) throw new Rejection('account-unknown', '没有这个账号')
    return this.list().accounts.find((each) => each.agent === agent && each.id === id)!
  }

  // The list with this account in, the user's own included once something is kept of it.
  private upsert(account: Saved): Saved[] {
    const known = this.saved.some((each) => each.agent === account.agent && each.id === account.id)
    return known ? this.saved.map((each) => (each.agent === account.agent && each.id === account.id ? account : each)) : [account, ...this.saved]
  }

  private serially<T>(action: () => Promise<T>): Promise<T> {
    const result = this.chain.catch(() => {}).then(action)
    this.chain = result
    return result
  }

  private async write(accounts: Saved[]): Promise<void> {
    await writePrivateJson(this.file, { version: 1, accounts, active: this.active, autoSwitch: this.autoSwitch })
    this.saved = accounts
    this.deps.changed(this.list())
  }
}

function key(agent: AgentKind, id: string): string {
  return `${agent}/${id}`
}

// The CLI's sign-out, which may find nothing to sign out of: whatever it says, the folder goes.
async function runQuietly(command: string, args: readonly string[], env: Record<string, string>): Promise<void> {
  const launchEnv = await runtimeProcessEnv(env)
  return new Promise((resolve) => {
    try {
      const launch = planLaunch(command, [...args], process.cwd(), launchEnv)
      execFile(launch.file, launch.args, { env: launch.env, timeout: LOGOUT_TIMEOUT_MS, windowsHide: true }, () => resolve())
    } catch {
      resolve()
    }
  })
}
