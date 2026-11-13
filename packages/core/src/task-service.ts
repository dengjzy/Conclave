import { execFileSync } from 'node:child_process'
import { stat } from 'node:fs/promises'
import {
  checkCancel,
  checkAutoRun,
  checkChatResume,
  checkChangePrimary,
  checkDependencies,
  checkEditReference,
  checkEditProjects,
  checkEditStart,
  checkMove,
  checkRedo,
  checkReopen,
  checkSavePlan,
  checkScheduleTask,
  checkStart,
  checkStartMode,
  checkSubmit,
  checkTaskHandoff,
  imageLabel,
  isStartRef,
  MAX_CHAT_IMAGES,
  MAX_TASK_IMAGES,
  newCheckFailures,
  reopenStatus,
  shortTaskId,
  spaceIdOf,
  startKind,
  TaskContractFields,
  type AgentKind,
  type CheckResult,
  type Conversation,
  type FileDiff,
  type HiddenTestPlan,
  type MonthlyDigestResult,
  type ProjectHead,
  type RepoChanges,
  type RepoStartOptions,
  type RpcParsedParams,
  type SourceSnapshot,
  type Task,
  type TaskContract,
  type TaskLaunchOptions,
  type TaskImage,
  type TaskRepo,
  type TaskSource,
  type ScheduleTaskBlocker,
  type TaskStatus,
  type UnattendedMode
} from '@conclave/protocol'
import { chatPlanPrompt, chatStartPrompt, type PreviousAttempt, type PromptImages } from './agent-prompt'
import type { AgentRunStore } from './agent-run-store'
import type { AttachmentStore } from './attachment-store'
import { checkTrust } from './contract-trust'
import type { ConversationService, HandoffChoice } from './conversation-service'
import type { ProjectRegistry } from './project-registry'
import { needsSlug } from './branch-slug'
import { Rejection } from './rejection'
import { buildMonthlyDigest } from './monthly-digest'
import { fileDiff, repoChanges } from './task-changes'
import { captureTaskDeliverables } from './task-deliverables'
import type { TaskPatch, TaskStore } from './task-store'
import type { TaskContractStore } from './task-contract-store'
import type { TrustedSetup } from './project-config'
import type { WorkbenchStore } from './workbench-store'
import type { WorktreeSetup } from './worktree-setup'
import { normalizeRepoPath, prepareRefineWorkspace, prepareWorkspace, projectHead, removePlanningCheckouts, restartBranches, startOptions, withKnownWorktrees } from './workspace'

export type TaskEvent = { type: 'changed'; task: Task } | { type: 'deleted'; id: string }

// English words for a title's branch, from the task's agent; null when it gave none.
// modelProvider: the one the task's agent runs on, which names the branch too.
export type BranchNamer = (agent: AgentKind, title: string, modelProvider: string | null) => Promise<string | null>

// How long a start that makes a branch waits for a slug still on its way, before naming it without.
const SLUG_WAIT_MS = 10_000

// What a task needs of its chat.
export type TaskConversations = Pick<ConversationService, 'startForTask' | 'send' | 'markUnattended' | 'savePlan' | 'stopForTask' | 'deleteForTask' | 'get' | 'attachToTask' | 'runUsage' | 'capacityAvailable' | 'validateStartOptions'>

export type TaskCheckRunner = {
  run(
    task: Task,
    conversationId: string,
    contract: TaskContract | null,
    hiddenTests?: HiddenTestPlan | null,
    extraEnv?: Readonly<Record<string, string>>
  ): Promise<CheckResult[] | null>
}

export class TaskService {
  private readonly launching = new Set<string>()
  private gitGuard: ((dirs: readonly string[]) => Promise<void>) | null = null
  setGitGuard(guard: (dirs: readonly string[]) => Promise<void>): void { this.gitGuard = guard }
  private setup: Pick<WorktreeSetup, 'requireTrusted' | 'setUp' | 'check' | 'checkDetailed'> | null = null
  private contracts: Pick<TaskContractStore, 'get' | 'save' | 'delete'> | null = null
  private checkRunner: TaskCheckRunner | null = null
  private readonly checking = new Set<string>()
  // Tasks whose agent is up but waits on setup: not yet waiting on the user.
  private readonly settingUp = new Set<string>()
  setWorktreeSetup(setup: Pick<WorktreeSetup, 'requireTrusted' | 'setUp' | 'check' | 'checkDetailed'>): void { this.setup = setup }
  setTaskContracts(contracts: Pick<TaskContractStore, 'get' | 'save' | 'delete'>): void { this.contracts = contracts }
  setCheckRunner(runner: TaskCheckRunner): void { this.checkRunner = runner }
  private namer: BranchNamer | null = null
  private readonly naming = new Map<string, Promise<void>>()
  setBranchNamer(namer: BranchNamer): void { this.namer = namer }
  private workbenches: Pick<WorkbenchStore, 'defaultsFor' | 'getSpace'> | null = null
  setWorkbenches(workbenches: Pick<WorkbenchStore, 'defaultsFor' | 'getSpace'>): void { this.workbenches = workbenches }
  isLaunching(id: string): boolean { return this.launching.has(id) }

  constructor(
    private readonly store: TaskStore,
    private readonly projects: ProjectRegistry,
    private readonly worktreesRoot: string,
    private readonly emit: (event: TaskEvent) => void,
    private readonly attachments: AttachmentStore,
    // Where a task's agent runs; null when core has no chat to offer.
    private readonly chats: TaskConversations | null = null,
    // Where each run and the user's verdict on it are kept; null keeps none.
    private readonly runs: AgentRunStore | null = null
  ) {}

  list(status?: TaskStatus): Task[] {
    return this.store.list(status)
  }

  // Accepts a full id or a short prefix of one.
  get(idOrPrefix: string): Task {
    const exact = this.store.get(idOrPrefix)
    if (exact) {
      return exact
    }
    const matches = this.store.findByPrefix(idOrPrefix)
    if (matches.length > 1) {
      throw new Rejection('task-id-ambiguous', `task id "${idOrPrefix}" matches several tasks`)
    }
    const [match] = matches
    if (!match) {
      throw new Rejection('task-not-found', `no task "${idOrPrefix}"`)
    }
    return match
  }

  // The worktree is where this task's agent works; the picked folder is shared with everything else.
  // A reference project is only read, so the task has no branch of its own there.
  branches(id: string): Promise<ProjectHead[]> {
    return Promise.all(this.get(id).repos.filter((repo) => !repo.reference).map(async (repo) => repo.worktreePath
      ? { path: repo.path, ...await projectHead(repo.worktreePath) }
      : { path: repo.path, branch: null, detached: false }))
  }

  changes(id: string): Promise<RepoChanges[]> {
    return Promise.all(this.get(id).repos.map(repoChanges))
  }

  async diff(id: string, repoPath: string, file: string): Promise<FileDiff> {
    const repo = this.get(id).repos.find((each) => each.path === repoPath)
    if (!repo) throw new Rejection('repo-not-found', `${repoPath} is not one of the task's repos`)
    return fileDiff(repo, file)
  }

  create({ title, details, repos, dependsOn, agent, squadId, spaceId, triage, customFields, resolutionSummary, publications }: RpcParsedParams<'tasks.create'>): Task {
    // Validate before the row exists, so a bad repo path or id leaves nothing behind.
    const repoPaths = repos && [...new Set(repos.map(normalizeRepoPath))]
    // Nothing depends on a task that does not exist yet, so no loop is possible.
    const dependencyIds = dependsOn && this.resolveIds(dependsOn)
    const spaceDefaults = spaceId ? this.workbenches?.defaultsFor(spaceId, agent) : null
    const resolvedAgent = agent !== undefined ? agent : (spaceDefaults?.defaultAgent ?? undefined)
    const task = this.store.create(title)
    if (repoPaths) {
      this.projects.remember(repoPaths)
    }
    const patch: TaskPatch = {
      details,
      squadId,
      agent: resolvedAgent,
      spaceId: spaceDefaults?.spaceId ?? spaceId,
      triage,
      customFields,
      resolutionSummary,
      publications,
      repos: repoPaths && withKnownWorktrees([], repoPaths),
      dependsOn: dependencyIds
    }
    const hasFields = Object.values(patch).some((value) => value !== undefined)
    return this.named(this.changed(hasFields ? this.store.update(task.id, patch) : task))
  }

  // A task made from an issue: the issue's text stays in its snapshot and the details start empty,
  // for the user (or a refining agent) to write the plan in. No repos yet: issues rarely say which.
  importTask({
    title,
    agent,
    source,
    snapshot,
    spaceId,
    triage,
    repos,
    customFields
  }: {
    title: string
    agent: AgentKind | null
    source: TaskSource
    snapshot: SourceSnapshot
    spaceId?: string
    triage?: boolean
    repos?: readonly string[]
    customFields?: Record<string, string>
  }): Task {
    const repoPaths = repos && repos.length > 0 ? [...new Set(repos.map(normalizeRepoPath))] : undefined
    const spaceDefaults = spaceId ? this.workbenches?.defaultsFor(spaceId, agent) : null
    const resolvedAgent = agent ?? spaceDefaults?.defaultAgent ?? null
    const task = this.store.create(title)
    if (repoPaths) this.projects.remember(repoPaths)
    return this.named(
      this.changed(
        this.store.update(task.id, {
          agent: resolvedAgent,
          source,
          sourceSnapshot: snapshot,
          spaceId: spaceDefaults?.spaceId ?? spaceId,
          triage: triage ?? false,
          repos: repoPaths && withKnownWorktrees([], repoPaths),
          customFields
        })
      )
    )
  }

  // Keys of the issues tasks were imported from, abandoned ones included: a redo keeps its source.
  importedKeys(provider: string, instance: string): Set<string> {
    return new Set(
      this.store
        .list()
        .flatMap((task) => (task.source?.provider === provider && task.source.instance === instance ? [task.source.key] : []))
    )
  }

  // Images are checked before the task exists, so a bad one leaves nothing behind.
  async createTask({ images, ...fields }: RpcParsedParams<'tasks.create'>): Promise<Task> {
    const resolved = await this.resolveImages(images ?? [])
    const task = this.create(fields)
    return resolved.length ? this.changed(this.store.update(task.id, { images: resolved })) : task
  }

  // Appended here rather than sent as a whole list, so images uploaded together all land.
  async addImages(id: string, refs: readonly { id: string; name: string }[]): Promise<Task> {
    const task = this.get(id)
    const added = await this.resolveImages(refs)
    // Read again: another add may have landed while this one checked the files.
    const images = [...this.get(task.id).images]
    for (const image of added) {
      if (!images.some((existing) => existing.id === image.id)) {
        images.push(image)
      }
    }
    if (images.length > MAX_TASK_IMAGES) {
      throw new Rejection('too-many-images', `a task holds at most ${MAX_TASK_IMAGES} images`)
    }
    return this.changed(this.store.update(task.id, { images }))
  }

  private async resolveImages(refs: readonly { id: string; name: string }[]): Promise<TaskImage[]> {
    const images: TaskImage[] = []
    for (const ref of refs) {
      const info = await this.attachments.info(ref.id)
      if (!info) {
        throw new Rejection('attachment-not-found', `no image ${ref.id}`)
      }
      if (!images.some((image) => image.id === ref.id)) {
        images.push({ id: ref.id, name: ref.name.trim(), width: info.width, height: info.height })
      }
    }
    if (images.length > MAX_TASK_IMAGES) {
      throw new Rejection('too-many-images', `a task holds at most ${MAX_TASK_IMAGES} images`)
    }
    return images
  }

  updateImage(id: string, attachmentId: string, name: string): Task {
    const task = this.get(id)
    const images = task.images.map((image) => (image.id === attachmentId ? { ...image, name: name.trim() } : image))
    return this.changed(this.store.update(task.id, { images }))
  }

  removeImage(id: string, attachmentId: string): Task {
    const task = this.get(id)
    // The file stays: other tasks may show the same image, and nothing is deleted automatically yet.
    return this.changed(this.store.update(task.id, { images: task.images.filter((image) => image.id !== attachmentId) }))
  }

  setSnapshot(id: string, snapshot: SourceSnapshot): Task {
    const task = this.get(id)
    return this.changed(this.store.update(task.id, { sourceSnapshot: snapshot }))
  }

  update({
    id,
    title,
    details,
    repos,
    dependsOn,
    agent,
    squadId,
    spaceId,
    triage,
    customFields,
    resolutionSummary,
    publications,
    starts,
    references,
    launch,
    autoRun
  }: RpcParsedParams<'tasks.update'>): Task {
    const task = this.get(id)
    if ((autoRun !== undefined || dependsOn !== undefined) && this.isLaunching(task.id)) throw new Rejection('run-in-progress')
    const patch: TaskPatch = {
      title,
      details,
      agent,
      launch,
      squadId,
      spaceId,
      triage,
      customFields,
      resolutionSummary,
      publications,
      autoRun
    }
    // Words for an old title would name the branch after what the task no longer is.
    if (title !== undefined && title !== task.title) patch.slug = null
    // Another agent has models and modes of its own, so what was picked for the last one goes.
    if (agent !== undefined && agent !== task.agent && launch === undefined) patch.launch = {}
    // Once the task has a conversation, its provider is the conversation's, whatever a launch says.
    if (patch.launch && task.conversationId) patch.launch = { ...patch.launch, modelProvider: this.requireChats().get(task.conversationId).modelProvider ?? null }
    if (repos !== undefined) {
      const blocker = checkEditProjects(task, this.isLaunching(task.id))
      if (blocker) throw new Rejection(blocker)
      patch.repos = withKnownWorktrees(task.repos, repos.map(normalizeRepoPath))
      if (patch.repos[0]?.path !== task.repos[0]?.path) {
        const fixed = checkChangePrimary(task)
        if (fixed) throw new Rejection(fixed)
      }
      const current = new Set(task.repos.map((repo) => repo.path))
      this.projects.remember(patch.repos.map((repo) => repo.path).filter((repoPath) => !current.has(repoPath)))
    }
    // References first: a project taken off them may be given a start in the same update.
    if (references !== undefined) {
      patch.repos = this.withReferences(task, patch.repos ?? task.repos, references)
    }
    if (starts !== undefined) {
      patch.repos = this.withStarts(task, patch.repos ?? task.repos, starts)
    }
    if (dependsOn !== undefined) {
      const ids = this.resolveIds(dependsOn)
      const blocker = checkDependencies((other) => this.store.dependsOn(other), task.id, ids)
      if (blocker) {
        throw new Rejection(blocker, 'a task cannot depend on itself, directly or through others')
      }
      patch.dependsOn = ids
    }
    const blocker = checkAutoRun({
      ...task,
      repos: patch.repos ?? task.repos,
      dependsOn: patch.dependsOn ?? task.dependsOn,
      agent: patch.agent === undefined ? task.agent : patch.agent,
      squadId: patch.squadId === undefined ? task.squadId : patch.squadId
    })
    if (autoRun && blocker) throw new Rejection(blocker)
    if (blocker) patch.autoRun = false
    return this.named(this.changed(this.store.update(task.id, patch)))
  }

  // Asks the task's agent for English words for its branch, ahead of the start that makes it, so the
  // start rarely waits. A failure is tried again at that start.
  private named(task: Task): Task {
    void this.nameBranch(task)
    return task
  }

  private nameBranch(task: Task): Promise<void> {
    const { id, title, slug, agent } = task
    if (!this.namer || !agent || slug !== null || !needsSlug(title)) return Promise.resolve()
    const modelProvider = (task.conversationId ? this.chats?.get(task.conversationId).modelProvider : task.launch.modelProvider) ?? null
    const key = `${id}\n${agent}\n${title}\n${modelProvider ?? ''}`
    const known = this.naming.get(key)
    if (known) return known
    const work = this.namer(agent, title, modelProvider)
      .then((words) => {
        const current = this.store.get(id)
        // The title may have changed meanwhile, and its own words are on their way.
        if (words && current?.title === title && current.slug === null) this.changed(this.store.update(id, { slug: words }))
      })
      .catch((error: unknown) => console.error(`[conclave-core] naming the branch of task ${id} failed:`, error instanceof Error ? error.message : error))
      .finally(() => this.naming.delete(key))
    this.naming.set(key, work)
    return work
  }

  // The task as a start lays its worktrees out: a branch is named once, when first made, so only then
  // are the words worth a short wait.
  private async withSlug(task: Task): Promise<Task> {
    if (task.repos.every((repo) => repo.branch !== null || repo.reference)) return task
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([this.nameBranch(task), new Promise<void>((resolve) => { timer = setTimeout(resolve, SLUG_WAIT_MS) })])
    clearTimeout(timer)
    return this.get(task.id)
  }

  // Only a ref of the form a start takes is kept: whether the repo has it is known when the branch
  // is made, and the picker only offers what it has.
  private withStarts(task: Task, repos: readonly TaskRepo[], starts: NonNullable<RpcParsedParams<'tasks.update'>['starts']>): TaskRepo[] {
    const picked = new Map(starts.map(({ path: repoPath, ref }) => [normalizeRepoPath(repoPath), ref]))
    for (const [repoPath, ref] of picked) {
      const repo = repos.find((each) => each.path === repoPath)
      if (!repo) throw new Rejection('repo-not-found', `${repoPath} is not one of the task's repos`)
      const blocker = checkEditStart(task, repo, this.isLaunching(task.id))
      if (blocker) throw new Rejection(blocker)
      if (ref !== null && !isStartRef(ref)) throw new Rejection('invalid-start', `${ref} is not a branch to start from`)
      if (ref !== null && repo.reference) throw new Rejection('repo-reference', `${repoPath} is only read, where it is`)
    }
    return repos.map((repo) => {
      const ref = picked.get(repo.path)
      return ref === undefined ? repo : { ...repo, startRef: ref }
    })
  }

  // A reference project is read where it is, so it has no start to pick.
  private withReferences(task: Task, repos: readonly TaskRepo[], wanted: NonNullable<RpcParsedParams<'tasks.update'>['references']>): TaskRepo[] {
    const picked = new Map(wanted.map(({ path: repoPath, reference }) => [normalizeRepoPath(repoPath), reference]))
    for (const [repoPath, reference] of picked) {
      const repo = repos.find((each) => each.path === repoPath)
      if (!repo) throw new Rejection('repo-not-found', `${repoPath} is not one of the task's repos`)
      if (reference === Boolean(repo.reference)) continue
      const blocker = checkEditReference({ ...task, repos: [...repos] }, repo, this.isLaunching(task.id))
      if (blocker) throw new Rejection(blocker)
    }
    return repos.map((repo) => {
      const reference = picked.get(repo.path)
      return reference === undefined || reference === Boolean(repo.reference) ? repo : { ...repo, reference, startRef: null }
    })
  }

  // Tasks whose agent is at work in their worktrees.
  async inUse(): Promise<ReadonlySet<string>> {
    return new Set(this.store.list().flatMap((task) =>
      this.isLaunching(task.id) || (task.conversationId !== null && this.chatTurn(task.conversationId) === 'running') ? [task.id] : []))
  }

  private chatTurn(conversationId: string): string | null {
    try {
      return this.chats?.get(conversationId).chat?.turn ?? null
    } catch {
      return null
    }
  }

  // A worktree is about to go: the task's chat agent, idle in it, is stopped first. One at work, or
  // a task still starting, keeps it.
  async releaseAgent(id: string): Promise<void> {
    const task = this.get(id)
    if (this.isLaunching(task.id)) throw new Rejection('run-in-progress')
    if (!task.conversationId || !this.chats) return
    if (this.chats.get(task.conversationId).chat?.turn === 'running') throw new Rejection('worktree-in-use')
    await this.chats.stopForTask(task.id)
  }

  // The worktree was cleaned: running the task again lays it out anew from its branch.
  forgetWorktree(id: string, worktreePath: string): void {
    const task = this.store.get(id)
    if (!task?.repos.some((repo) => repo.worktreePath === worktreePath)) return
    this.changed(this.store.update(task.id, { repos: task.repos.map((repo) => (repo.worktreePath === worktreePath ? { ...repo, worktreePath: null } : repo)) }))
  }

  startOptions(id: string): Promise<RepoStartOptions[]> {
    const task = this.get(id)
    return startOptions(task, this.dependenciesOf(task))
  }

  // Full ids or short prefixes, deduplicated.
  private resolveIds(refs: readonly string[]): string[] {
    return [...new Set(refs.map((ref) => this.get(ref).id))]
  }

  move(id: string, status: TaskStatus): Task {
    const task = this.get(id)
    if (this.isLaunching(task.id)) throw new Rejection('run-in-progress')
    const blocker = checkMove(task, status)
    if (blocker) {
      throw new Rejection(blocker, `cannot move task from ${task.status} to ${status}`)
    }
    return this.changed(this.save(task.id, { status }))
  }

  // For "wrong approach, start over", in place: the agent stops, the work so far goes on a branch of
  // its own (see restartBranches), and the task is pending again, its plan with the attempt. Its
  // chat stays, and the next start begins there afresh, told why and where the last go is.
  async redo(id: string, reason: string | undefined): Promise<Task> {
    const task = this.get(id)
    const blocker = checkRedo(task)
    if (blocker) {
      throw new Rejection(blocker)
    }
    return this.launchChat(task, async () => {
      await this.chats?.stopForTask(task.id)
      const attempt = task.attempts.length + 1
      const { repos, kept } = await restartBranches(task, this.dependenciesOf(task), attempt)
      const attempts = [...task.attempts, { reason: reason || null, branches: kept, at: Date.now() }]
      return this.changed(this.save(task.id, { status: 'pending', repos, attempts, plan: null, awaitingInput: false }))
    })
  }

  // Gives a task up: its agent stops, its chat and worktrees stay, and it can be reopened.
  async cancel(id: string, reason: string | undefined): Promise<Task> {
    const task = this.get(id)
    const blocker = checkCancel(task)
    if (blocker) {
      throw new Rejection(blocker)
    }
    if (this.isLaunching(task.id)) throw new Rejection('run-in-progress')
    await this.chats?.stopForTask(task.id)
    // A planning checkout only ever served a start, which will not come.
    await removePlanningCheckouts(task.id, this.worktreesRoot)
    return this.changed(this.save(task.id, { status: 'abandoned', abandonReason: reason || null, awaitingInput: false }))
  }

  // A cancelled task comes back where its work stands: under review with a worktree, else pending.
  reopen(id: string): Task {
    const task = this.get(id)
    const redoneAs = this.store.list().find((each) => each.derivedFrom === task.id) ?? null
    const blocker = checkReopen(task, redoneAs)
    if (blocker) {
      throw new Rejection(blocker)
    }
    return this.changed(this.save(task.id, { status: reopenStatus(task), abandonReason: null }))
  }

  // Planning is the default; direct execution uses the chosen permission mode. Before dependencies
  // are accepted, the task can only plan read-only. Resolves once the first message is on its way.
  // unattended: a scheduled run, which carries the task out in that mode without planning first.
  // What `options` leaves out comes from the task's launch, which a start by hand then keeps.
  async start(id: string, allowBypass?: boolean, unattended?: UnattendedMode, options: TaskLaunchOptions = {}): Promise<Task> {
    const chats = this.requireChats()
    const task = this.get(id)
    const dependencies = this.dependenciesOf(task)
    const blocker = unattended ? checkScheduleTask(task, dependencies) : checkStart(task, dependencies)
    if (blocker) {
      throw new Rejection(blocker)
    }
    const { agent } = task
    if (!agent) {
      throw new Rejection('invalid-task')
    }
    if (!chats.capacityAvailable(agent, task.conversationId)) throw new Rejection('agent-capacity')
    return this.launchChat(task, async () => {
      const launch = { ...task.launch, ...options }
      const permissionMode = unattended ?? launch.permissionMode ?? 'plan'
      const modeBlocker = checkStartMode(dependencies, permissionMode)
      if (modeBlocker) throw new Rejection(modeBlocker)
      if (permissionMode === 'bypass' && !allowBypass && unattended !== 'bypass') throw new Rejection('chat-option-invalid', '全部放行需要先在设置中开启')
      await chats.validateStartOptions(agent, { ...launch, permissionMode }, this.providerOf(task, launch))
      if (!unattended) this.changed(this.store.update(task.id, { launch: { ...launch, permissionMode }, ...(task.triage ? { triage: false } : {}) }))
      else if (task.triage) this.changed(this.store.update(task.id, { triage: false }))
      const images = await this.images(task)
      const imageIds = this.chatImageIds(task, images.prompt)
      const taskRef = { id: task.id, title: task.title, agent, spaceId: spaceIdOf(task) }
      if (startKind(dependencies) === 'plan') {
        const workspace = await prepareRefineWorkspace(task, dependencies, this.worktreesRoot)
        const conversation = await chats.startForTask(taskRef, {
          cwd: workspace.cwd, extraDirs: workspace.dirs.filter((dir) => dir !== workspace.cwd && !workspace.references.has(dir)), referenceDirs: [...workspace.references], planOnly: true, session: 'new',
          readable: images.readable, allowBypass, ...launch, permissionMode
        })
        await chats.send(conversation.id, chatPlanPrompt(task, workspace, dependencies, this.previousAttempt(task), images.prompt), imageIds)
        return this.changed(this.get(task.id))
      }
      const setups = await this.trustedSetups(task)
      const checkDependenciesNow = () => {
        if (!unattended) return
        const current = this.get(task.id)
        const blocker = checkScheduleTask(current, this.dependenciesOf(current))
        if (blocker) throw new Rejection(blocker)
      }
      checkDependenciesNow()
      // The worktrees are kept before the agent starts, so a failed start is retried in the same trees.
      const workspace = await prepareWorkspace(await this.withSlug(task), dependencies, this.worktreesRoot)
      checkDependenciesNow()
      this.store.update(task.id, { repos: workspace.repos })
      const conversation = await chats.startForTask(taskRef, {
        cwd: workspace.cwd, extraDirs: workspace.extraDirs, referenceDirs: workspace.referenceDirs, planOnly: false, session: 'new', readable: images.readable,
        allowBypass: unattended === 'bypass' || allowBypass, ...launch, permissionMode
      })
      if (unattended) chats.markUnattended(conversation.id, unattended)
      // The planning agent stopped for the new stage, so nothing reads there any more.
      await removePlanningCheckouts(task.id, this.worktreesRoot)
      // The agent waits for setup, so its first message finds the worktrees ready; the task shows
      // as running meanwhile.
      this.settingUp.add(task.id)
      let failures: string[]
      try {
        this.changed(this.save(task.id, { status: 'running', awaitingInput: false }))
        failures = await this.setUp(conversation.id, workspace, setups)
      } finally {
        this.settingUp.delete(task.id)
      }
      const prompt = chatStartPrompt(task, workspace, dependencies, this.previousAttempt(task), images.prompt, task.plan, unattended !== undefined, permissionMode)
      await chats.send(conversation.id, [prompt, projectNote(setups, failures)].filter(Boolean).join('\n\n'), imageIds)
      return this.changed(this.get(task.id))
    })
  }

  // Whether the task could be carried out unattended as it stands (see checkScheduleTask).
  scheduleBlocker(id: string): ScheduleTaskBlocker | null {
    const task = this.get(id)
    return checkScheduleTask(task, this.dependenciesOf(task))
  }

  // Readies a chat task's agent before a message goes to it: planning goes on read-only, work goes on
  // in the worktrees (laid out again, so one the user removed comes back), on the same session. A
  // finished task goes back to running, as continuing it does.
  async resumeChat(id: string, allowBypass?: boolean): Promise<Task> {
    const task = this.get(id)
    const dependencies = this.dependenciesOf(task)
    const blocker = checkChatResume(task, dependencies)
    if (blocker) {
      throw new Rejection(blocker)
    }
    if (!task.agent) {
      throw new Rejection('invalid-task')
    }
    return this.goOnChatting(task, dependencies, task.agent, allowBypass)
  }

  // Gives a chat task to another agent, which goes on at once from a handoff of what was said.
  async handoff(id: string, agent: AgentKind, note: string, allowBypass?: boolean, choice: HandoffChoice = {}): Promise<Task> {
    const chats = this.requireChats()
    const task = this.get(id)
    if (agent === task.agent) throw new Rejection('conversation-same-agent')
    const turn = task.conversationId ? (chats.get(task.conversationId).chat?.turn ?? null) : null
    const dependencies = this.dependenciesOf(task)
    const blocker = checkTaskHandoff(task, dependencies, turn)
    if (blocker) throw new Rejection(blocker)
    // A task still being planned only plans, whoever takes it over.
    if (task.status === 'pending' && choice.permissionMode && choice.permissionMode !== 'plan') throw new Rejection('chat-option-invalid', 'a task being planned may only plan')
    await chats.validateStartOptions(agent, choice, this.providerOf(task, {}))
    return this.goOnChatting(task, dependencies, agent, allowBypass, note, choice)
  }

  // The provider the task's agent runs on: its conversation's once it has one, else as launched.
  private providerOf(task: Task, launch: TaskLaunchOptions): string | undefined {
    const fixed = task.conversationId ? this.requireChats().get(task.conversationId).modelProvider : launch.modelProvider
    return fixed ?? undefined
  }

  // The agent is the task's from here on once it has started.
  private async goOnChatting(task: Task, dependencies: readonly Task[], agent: AgentKind, allowBypass?: boolean, handoffNote?: string, choice: HandoffChoice = {}): Promise<Task> {
    const chats = this.requireChats()
    if (!chats.capacityAvailable(agent, task.conversationId)) throw new Rejection('agent-capacity')
    return this.launchChat(task, async () => {
      const images = await this.images(task)
      const kept = () => agent === task.agent ? this.get(task.id) : this.changed(this.store.update(task.id, { agent }))
      const taskRef = { id: task.id, title: task.title, agent, spaceId: spaceIdOf(task) }
      if (task.status === 'pending') {
        const workspace = await prepareRefineWorkspace(task, dependencies, this.worktreesRoot, { refresh: false })
        await chats.startForTask(taskRef, {
          cwd: workspace.cwd, extraDirs: workspace.dirs.filter((dir) => dir !== workspace.cwd && !workspace.references.has(dir)), referenceDirs: [...workspace.references], planOnly: true, session: 'resume',
          readable: images.readable, allowBypass, handoffNote, ...choice
        })
        return kept()
      }
      const setups = await this.trustedSetups(task)
      const workspace = await prepareWorkspace(await this.withSlug(task), dependencies, this.worktreesRoot)
      this.store.update(task.id, { repos: workspace.repos })
      const conversation = await chats.startForTask(taskRef, {
        cwd: workspace.cwd, extraDirs: workspace.extraDirs, referenceDirs: workspace.referenceDirs, planOnly: false, session: 'resume', readable: images.readable, allowBypass, handoffNote, ...choice
      })
      // A worktree the user removed comes back without what setup put there; a failure shows in its tab.
      await this.setUp(conversation.id, workspace, setups)
      return task.status === 'running' ? kept() : this.changed(this.save(task.id, { agent, status: 'running', awaitingInput: false }))
    })
  }

  // A flow that starts from an existing chat reuses that chat instead of opening a task chat.
  attachConversation(id: string, conversationId: string): Task {
    const task = this.get(id)
    if (task.status !== 'pending') throw new Rejection('task-not-pending')
    if (!this.chats) throw new Rejection('task-chat-unavailable')
    this.chats.attachToTask(conversationId, id)
    return this.changed(this.save(id, { status: 'running', awaitingInput: false }))
  }

  // The scheduler chose an implementer before a flow starts. A pending task may name none.
  assignAgent(id: string, agent: AgentKind): Task {
    const task = this.get(id)
    if (task.status !== 'pending') throw new Rejection('task-not-pending')
    return this.changed(this.save(id, { agent }))
  }

  contract(id: string): TaskContract | null {
    this.get(id)
    return this.contracts?.get(id) ?? null
  }

  setContract(id: string, fields: TaskContractFields): TaskContract {
    this.get(id)
    if (!this.contracts) throw new Rejection('task-contracts-unavailable')
    // Hash the copy the verifier will run in: the task worktree once it exists, the repo before.
    const parsed = TaskContractFields.parse(fields)
    const { checks } = parsed.verification
    const roots = new Map(this.get(id).repos.map((repo) => [repo.path, repo.worktreePath ?? repo.path]))
    const trustedHash = checks.length > 0
      ? checkTrust(checks, (repo) => ({ root: roots.get(repo) ?? repo, repo })).hash
      : undefined
    return this.contracts.save(id, { ...parsed, verification: { ...parsed.verification, trustedHash } })
  }

  // Runs the task's checks without handing it in, for a scheduler or a UI that wants the result
  // before deciding. Null when no project has a check, or the task has no chat to run it in.
  async check(
    id: string,
    hiddenTests: HiddenTestPlan | null = null,
    extraEnv?: Readonly<Record<string, string>>
  ): Promise<CheckResult[] | null> {
    const task = this.get(id)
    if (!task.conversationId) return null
    return this.runChecks(task, task.conversationId, hiddenTests, extraEnv)
  }

  private async runChecks(
    task: Task,
    conversationId = task.conversationId,
    hiddenTests: HiddenTestPlan | null = null,
    extraEnv?: Readonly<Record<string, string>>
  ): Promise<CheckResult[] | null> {
    if (!conversationId) return null
    const contract = this.contracts?.get(task.id) ?? null
    if (this.checkRunner) return this.checkRunner.run(task, conversationId, contract, hiddenTests, extraEnv)
    if (!this.setup) return null
    return this.setup.checkDetailed(conversationId, task.repos.map((repo) => ({ path: repo.path, dir: repo.worktreePath ?? repo.path })))
  }

  // Commits a verified metric improvement inside the task's isolated git worktree so a subsequent
  // regression can reset back to this commit without ever touching the user's primary checkout.
  checkpointWorktree(id: string, message: string): string | null {
    const task = this.get(id)
    const repo = task.repos.find((entry) => !entry.reference && entry.worktreePath && entry.worktreePath !== entry.path)
    if (!repo?.worktreePath) return null
    try {
      const dirty = execFileSync('git', ['-C', repo.worktreePath, 'status', '--porcelain'], { encoding: 'utf8' }).trim()
      if (dirty) {
        execFileSync('git', ['-C', repo.worktreePath, 'add', '-A'], { encoding: 'utf8' })
        execFileSync('git', ['-C', repo.worktreePath, 'commit', '-m', message], { encoding: 'utf8' })
      }
      return execFileSync('git', ['-C', repo.worktreePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() || null
    } catch {
      return null
    }
  }

  restoreWorktreeCheckpoint(id: string, commit: string): boolean {
    const task = this.get(id)
    const repo = task.repos.find((entry) => !entry.reference && entry.worktreePath && entry.worktreePath !== entry.path)
    if (!repo?.worktreePath || !/^[0-9a-f]{7,40}$/i.test(commit)) return false
    try {
      execFileSync('git', ['-C', repo.worktreePath, 'reset', '--hard', commit], { encoding: 'utf8' })
      execFileSync('git', ['-C', repo.worktreePath, 'clean', '-fd'], { encoding: 'utf8' })
      return true
    } catch {
      return false
    }
  }

  // Handed in by the user, the task goes for review only once each project's check passes; a check
  // that fails goes back to the agent to fix, and the task keeps running.
  async submitChecked(id: string): Promise<Task> {
    const task = this.get(id)
    const blocker = checkSubmit(task, this.turnOf(task))
    if (blocker) throw new Rejection(blocker)
    const { conversationId } = task
    if (!conversationId || (!this.setup && !this.checkRunner)) return this.submit(id)
    if (this.checking.has(task.id)) throw new Rejection('check-running')
    this.checking.add(task.id)
    try {
      const results = await this.runChecks(task, conversationId)
      const baseline = this.contracts?.get(task.id)?.verification.baseline ?? []
      const failures = results === null ? null : newCheckFailures(results, baseline)
      // The user may have gone on with the agent while it ran.
      const now = this.get(id)
      const after = checkSubmit(now, this.turnOf(now))
      if (after) throw new Rejection(after)
      if (failures?.length) {
        await this.requireChats().send(conversationId, checkFailedPrompt(failures))
        throw new Rejection('check-failed')
      }
    } finally {
      this.checking.delete(task.id)
    }
    return this.submit(id)
  }

  private turnOf(task: Task) {
    return task.conversationId ? (this.requireChats().get(task.conversationId).chat?.turn ?? null) : null
  }

  // The config of each project whose worktree this start lays out, refused before anything is laid
  // out when the user has yet to trust its commands; going on in worktrees already there asks nothing.
  private async trustedSetups(task: Task): Promise<TrustedSetup[]> {
    if (!this.setup) return []
    // A reference project is only read, where it is, so setup never runs there.
    const laidOut = await Promise.all(task.repos.map(async (repo) => repo.reference || (repo.worktreePath !== null && (await stat(repo.worktreePath).catch(() => null))?.isDirectory() === true)))
    return this.setup.requireTrusted(task.repos.filter((_, index) => !laidOut[index]).map((repo) => repo.path))
  }

  private async setUp(conversationId: string, workspace: { entries: readonly { topLevel: string | null; dir: string; created: boolean }[] }, setups: readonly TrustedSetup[]): Promise<string[]> {
    if (!this.setup || setups.length === 0) return []
    const made = workspace.entries.flatMap(({ topLevel, dir, created }) => (created && topLevel ? [{ topLevel, dir }] : []))
    return made.length ? this.setup.setUp(conversationId, made, setups) : []
  }

  // A chat task is handed in for review by the user: its agent does not end with the work.
  submit(id: string): Task {
    const task = this.get(id)
    const turn = task.conversationId ? (this.requireChats().get(task.conversationId).chat?.turn ?? null) : null
    const blocker = checkSubmit(task, turn)
    if (blocker) {
      throw new Rejection(blocker)
    }
    return this.changed(this.save(task.id, { status: 'review', awaitingInput: false }))
  }

  // Keeps the plan a task's read-only chat proposed, for when the task can run.
  async savePlan(id: string, stageId: string, requestId: string): Promise<Task> {
    const task = this.get(id)
    const blocker = checkSavePlan(task)
    if (blocker) {
      throw new Rejection(blocker)
    }
    if (!task.conversationId) {
      throw new Rejection('no-chat')
    }
    const kept = await this.requireChats().savePlan(task.conversationId, stageId, requestId)
    return this.changed(this.store.update(task.id, { plan: { ...kept, approved: false, stageId, requestId, createdAt: Date.now() } }))
  }

  // A plan approved in the task's chat is the one it carries out.
  recordPlan(taskId: string, plan: { markdown: string; agent: AgentKind; stageId: string; requestId: string }): void {
    if (this.store.get(taskId)) {
      this.changed(this.store.update(taskId, { plan: { ...plan, approved: true, createdAt: Date.now() } }))
    }
  }

  // Flags a task whose agent waits on the user: a running task whose agent is not working (it may
  // be gone), a planning one whose agent is up and not working.
  chatChanged(conversation: Conversation): void {
    const task = conversation.taskId ? this.store.get(conversation.taskId) : null
    if (!task) {
      return
    }
    const turn = conversation.chat?.turn ?? null
    const waiting = this.settingUp.has(task.id) ? false : task.status === 'running' ? turn !== 'running' : task.status === 'pending' && (turn === 'idle' || turn === 'awaiting')
    if (task.awaitingInput !== waiting) {
      this.changed(this.store.update(task.id, { awaitingInput: waiting }))
    }
  }

  private requireChats(): TaskConversations {
    if (!this.chats) {
      throw new Rejection('chat-unavailable', 'this core runs no chat-mode agents')
    }
    return this.chats
  }

  // One start at a time per task.
  private async launchChat<T>(task: Task, run: () => Promise<T>): Promise<T> {
    if (this.launching.has(task.id)) {
      throw new Rejection('run-in-progress')
    }
    this.launching.add(task.id)
    try {
      await this.gitGuard?.(task.repos.flatMap((repo) => [repo.path, ...(repo.worktreePath ? [repo.worktreePath] : [])]))
      return await run()
    } finally {
      this.launching.delete(task.id)
    }
  }

  // The user's images still on this machine go with the first message; the prompt lists them too.
  private chatImageIds(task: Task, images: PromptImages): string[] {
    return task.images.filter((_, index) => images.attached[index]?.path).slice(0, MAX_CHAT_IMAGES).map((image) => image.id)
  }

  async delete(id: string): Promise<void> {
    const task = this.get(id)
    if (this.isLaunching(task.id)) throw new Rejection('run-in-progress')
    const dependents = this.store.dependents(task.id)
    await this.chats?.deleteForTask(task.id)
    // Worktrees are left on disk: they may hold the only copy of the agent's work. Planning
    // checkouts hold none, so they go, unless one holds changes after all.
    await removePlanningCheckouts(task.id, this.worktreesRoot)
    this.store.delete(task.id)
    this.contracts?.delete(task.id)
    this.emit({ type: 'deleted', id: task.id })
    // Their dependency edges went with the task.
    dependents.forEach((dependent) => {
      const updated = this.store.get(dependent.id)
      if (updated) {
        this.changed(updated.autoRun ? this.store.update(updated.id, { autoRun: false }) : updated)
      }
    })
  }

  archive(ids: readonly string[], archived: boolean): Task[] {
    const resolved = this.resolveIds(ids)
    const tasks = resolved.map((id) => this.get(id))
    for (const task of tasks) {
      if (archived && (task.status === 'running' || this.isLaunching(task.id))) {
        throw new Rejection('task-running', 'cannot archive a running task')
      }
    }
    const at = archived ? Date.now() : null
    return tasks.map((task) => this.changed(this.store.update(task.id, { archivedAt: at }, false)))
  }

  archiveCompleted(spaceId?: string): { archived: number } {
    const candidates = this.store.list().filter((task) => {
      if (spaceId && spaceIdOf(task) !== spaceId) return false
      if (task.archivedAt != null) return false
      return task.status === 'done' || task.status === 'abandoned'
    })
    const at = Date.now()
    for (const task of candidates) {
      this.changed(this.store.update(task.id, { archivedAt: at }, false))
    }
    return { archived: candidates.length }
  }

  promoteTriage(ids: readonly string[], mergeTitle?: string): Task {
    const resolved = this.resolveIds(ids)
    const items = resolved.map((id) => this.get(id))
    if (items.length === 0) throw new Rejection('task-not-found')
    const [first] = items
    if (!first) throw new Rejection('task-not-found')
    if (items.length === 1 && !mergeTitle) {
      return this.changed(this.store.update(first.id, { triage: false, archivedAt: null }))
    }
    const spaceId = spaceIdOf(first)
    const title = mergeTitle?.trim() || first.title
    const repoPaths = [...new Set(items.flatMap((item) => item.repos.map((r) => r.path)))].slice(0, 10)
    const mergedFields: Record<string, string> = {}
    for (const item of items) {
      for (const [k, v] of Object.entries(item.customFields ?? {})) {
        if (v && !mergedFields[k]) mergedFields[k] = v
      }
    }
    const sections = items.map((item, index) => {
      const lines = [`### ${index + 1}. ${item.title}`]
      if (item.source) lines.push(`- 来源：[${item.source.name} ${item.source.key}](${item.source.url})`)
      if (item.details.trim()) lines.push(item.details.trim())
      if (item.sourceSnapshot?.markdown.trim()) {
        const snippet = item.sourceSnapshot.markdown.trim().slice(0, 1500)
        lines.push(snippet)
      }
      return lines.join('\n')
    })
    const agent = items.find((item) => item.agent !== null)?.agent ?? this.workbenches?.defaultsFor(spaceId).defaultAgent ?? null
    const created = this.create({
      title,
      details: sections.join('\n\n'),
      repos: repoPaths.length > 0 ? repoPaths : undefined,
      agent,
      spaceId,
      triage: false,
      customFields: mergedFields
    })
    const withSource = first.source && first.sourceSnapshot
      ? this.changed(this.store.update(created.id, { source: first.source, sourceSnapshot: first.sourceSnapshot }))
      : created
    const now = Date.now()
    for (const item of items) {
      this.changed(
        this.store.update(item.id, {
          status: 'done',
          triage: false,
          completedAt: now,
          archivedAt: now,
          resolutionSummary: `已合并立项至 #${shortTaskId(withSource.id)}（${withSource.title}）`
        })
      )
    }
    return withSource
  }

  monthlyDigest(spaceId?: string | null, month?: string): MonthlyDigestResult {
    const spaceName = spaceId ? (this.workbenches?.getSpace(spaceId)?.name ?? spaceId) : '全部工作台'
    return buildMonthlyDigest(this.store.list(), { spaceId, spaceName, month })
  }

  // The task's images as files on this machine: for the prompt, and for what the agent may read.
  private async images(task: Task): Promise<{ prompt: PromptImages; readable: string[] }> {
    const attached = await Promise.all(
      task.images.map(async (image, index) => ({ label: imageLabel(image, index), path: await this.attachments.pathOf(image.id) }))
    )
    const source = await Promise.all(
      (task.sourceSnapshot?.images ?? []).map(async (image) => ({ name: image.name, path: await this.attachments.pathOf(image.id) }))
    )
    const present = (list: readonly { path: string | null }[]) => list.flatMap((image) => (image.path ? [image.path] : []))
    return { prompt: { attached, source }, readable: [...present(attached), ...present(source)] }
  }

  private previousAttempt(task: Task): PreviousAttempt | null {
    const last = task.attempts.at(-1)
    if (last) return { reason: last.reason, branches: last.branches.map((kept) => kept.branch), redoneFrom: null }
    const predecessor = task.derivedFrom ? this.store.get(task.derivedFrom) : null
    if (!predecessor) return null
    const branches = predecessor.repos.flatMap((repo) => (repo.branch ? [repo.branch] : []))
    return { reason: predecessor.abandonReason, branches, redoneFrom: predecessor }
  }

  private dependenciesOf(task: Task): Task[] {
    return task.dependsOn.map((id) => this.store.get(id)).filter((dependency) => dependency !== null)
  }

  private changed(task: Task): Task {
    this.emit({ type: 'changed', task })
    return task
  }

  // Every status change goes through here, so a run is counted however the task moved. Keeping
  // the record is secondary: failing to never fails the move itself.
  private save(id: string, patch: TaskPatch): Task {
    const before = this.store.get(id)
    const enriched: TaskPatch = patch.status && patch.status !== 'pending' ? { ...patch, autoRun: false } : { ...patch }
    if (enriched.status === 'done' && before?.status !== 'done') {
      const now = Date.now()
      if (enriched.completedAt === undefined) enriched.completedAt = now
      if (enriched.triage === undefined && before?.triage) enriched.triage = false
      if (enriched.deliverables === undefined && before) {
        enriched.deliverables = captureTaskDeliverables(before, now)
      }
    } else if (enriched.status && enriched.status !== 'done' && before?.status === 'done') {
      if (enriched.completedAt === undefined) enriched.completedAt = null
    }
    const after = this.store.update(id, enriched)
    if (this.runs && before) {
      try {
        this.runs.transition(before, after, (run, endedAt) =>
          after.conversationId && this.chats ? this.chats.runUsage(after.conversationId, run.startedAt, endedAt) : null)
      } catch (error) {
        console.error('[conclave-core] recording the run failed:', error instanceof Error ? error.message : error)
      }
    }
    return after
  }
}

// What the agent's first message says of the projects' own commands: that check runs before review,
// and any setup that failed.
function projectNote(setups: readonly TrustedSetup[], failures: readonly string[]): string {
  const checks = [...new Set(setups.flatMap((setup) => (setup.config.check ? [setup.config.check] : [])))]
  return [
    checks.length ? `提交验收时 Conclave 会运行项目配置的检查：${checks.map((check) => `\`${check}\``).join('、')}，没通过就退回给你修复。交付前先自己运行一遍。` : null,
    ...failures.map((failure) => `工作区准备（项目配置的 setup）没有成功，需要的话先处理：${failure}`)
  ].filter(Boolean).join('\n\n')
}

function checkFailedPrompt(failures: readonly string[]): string {
  return `提交验收前运行项目配置的检查，没有通过，任务没有提交：\n\n${failures.join('\n\n')}\n\n请修复后告诉我，我会再提交。`
}
