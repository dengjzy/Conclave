# Conclave Feature Map

Index of runtime verification Feature Cards under `.agents/skills/verify-conclave/features/` and the full active feature inventory enforced by `scripts/lint-arch.mjs` (`feature-map-sync`).

## Feature Cards (Web User Journeys)

| Card | Scope | Key Web Components | Core / Protocol Touchpoints |
| --- | --- | --- | --- |
| [01-workbench-spaces.md](01-workbench-spaces.md) | Workbench space creation, switching (`Alt+1..9`), privacy badge mode, task/conversation/source isolation | `WorkbenchSwitcher.tsx`, `WorkbenchDialog.tsx`, `workbench-filter.ts`, `core-store.ts` | `workbench-store.ts` (`workbench_spaces`), `tasks.space_id`, `conversations.space_id`, `workbenches.*` |
| [02-agenda-and-omnibar.md](02-agenda-and-omnibar.md) | Agenda board/list views, TaskQuickAdd, Omnibar URL detection, Triage pool & merge, `NewTaskDialog` (`Alt+N`), task lifecycle moves & digest | `TaskBoard.tsx`, `TaskQuickAdd.tsx`, `NewTaskDialog.tsx`, `TaskDetail.tsx`, `TaskActions.tsx`, `AgendaTriagePanel.tsx`, `AgendaDigestView.tsx`, `AgendaSourceChannel.tsx`, `SidebarTasks.tsx` | `task-store.ts` (`tasks`, `task_repos`, `task_dependencies`), `tasks.*`, `sources.importUrl`, `sources.investigateUrl` |
| [03-task-contract-and-flow.md](03-task-contract-and-flow.md) | Project linking (`ProjectPicker`, `FolderBrowserModal`), `.conclave/project.json` trust gate, `TaskContractPanel` checks & metric ratchet, `FlowPanel` | `ProjectPicker.tsx`, `FolderBrowserModal.tsx`, `ProjectConfigDialog.tsx`, `ProjectTrustDialog.tsx`, `TaskContractPanel.tsx`, `FlowPanel.tsx` | `project-config.ts` (`project-trust.json`), `task-contract-store.ts` (`task_contracts`), `flow-store.ts` (`flows`), `flow-service.ts`, `outbox-store.ts` (`outbox_effects`, `domain_events`), `outbox-worker.ts`, `git-checkpoint.ts` (`chat_checkpoints`), `projects.*`, `tasks.setContract`, `tasks.check`, `flows.*` |
| [04-terminal-files-worktree.md](04-terminal-files-worktree.md) | Daemon-hosted `TerminalPanel` (`Ctrl+\``), `FilesPanel` & `FileQuickOpen` (`Ctrl+P` / `Ctrl+K`), `WorktreeManager` clean/dirty checks | `TerminalPanel.tsx`, `FilesPanel.tsx`, `FileEditor.tsx`, `FileQuickOpen.tsx`, `WorktreeManager.tsx`, `StatusBar.tsx`, `utility-panel-order.ts`, `side-panels.ts` | `terminal-service.ts` (`terminals`), `worktree-service.ts`, `protocol/src/worktree.ts` (`checkCleanWorktree`), `daemon-v3.sock`, `terminals.*`, `worktrees.*`, `projects.searchFiles` |
| [05-settings-plugins-skills.md](05-settings-plugins-skills.md) | `SettingsPage` search & tabs, `RoutinesView` recurring/queued schedules CRUD, Skills library, Plugins, and Task Sources settings | `SettingsPage.tsx`, `RoutinesView.tsx`, `RoutinesSection.tsx`, `RoutineEditor.tsx`, `SchedulesPanel.tsx`, `PluginSettings.tsx`, `SkillsSettingsSection.tsx`, `SourceSettingsSection.tsx` | `routine-service.ts` (`routines`), `schedule-service.ts` (`scheduled_runs`), `chat-settings.json`, `skills/`, `plugins/`, `sources.json`, `routines.*`, `schedules.*`, `plugins.*`, `skills.*`, `sources.*` |
| [06-evolution-and-overview.md](06-evolution-and-overview.md) | `OverviewView` KPIs & stats pane, `SetupGuide` & `GuideView`, and verification that legacy `evolution` UI stays removed | `OverviewView.tsx`, `OverviewEntry.tsx`, `GuideView.tsx`, `SetupGuide.tsx`, `StatusBar.tsx`, `setup-controller.ts`, `setup-progress.ts` | `conversations.attentionSummaries`, `tasks.list` |
| [07-workbench-capabilities.md](07-workbench-capabilities.md) | Template action, local/remote transcription, human review and recovery | `CapabilityRuns.tsx`, `TaskDetail.tsx` | `capabilities.*`, `capability_runs`, execution node |
| [08-workbench-presentation.md](08-workbench-presentation.md) | Plugin workspace home, agenda, workflows and opt-in extension composition | `App.tsx`, `TaskBoard.tsx`, `RoutinesView.tsx`, `WorkbenchDialog.tsx` | `workbenches.*`, `plugins.*`, `capabilities.*` |
| [09-workflow-runs.md](09-workflow-runs.md) | 事项、工作流、节点租约、Gate、Peer 投递与旧库迁移 | WebSocket RPC | 见下表 |

## Backend, Runtime & Verification Capabilities

| Capability | Scope | Primary Files | Verification |
| --- | --- | --- | --- |
| Hidden Git Ref Turn Checkpoints | Non-intrusive `refs/conclave/checkpoints/...` snapshot & rollback per conversation turn and Flow ratchet | `packages/core/src/git-checkpoint.ts`, `packages/core/src/checkpoint-store.ts`, `packages/protocol/src/checkpoint.ts` | `packages/core/src/git-checkpoint.test.ts`, [03-task-contract-and-flow.md](03-task-contract-and-flow.md) |
| SQLite Event + Outbox Dispatch | Single-transaction SQLite state + `domain_events` + `outbox_effects` with per-lane serial `OutboxWorker` recovery | `packages/core/src/sqlite-transaction.ts`, `packages/core/src/outbox-store.ts`, `packages/core/src/outbox-worker.ts` | `packages/core/src/outbox-worker.test.ts` |
| ACP Registry Management | Dynamic ACP server registry discovery, SHA-256 verification, isolated install/update/uninstall & `AcpDriver` launch | `packages/core/src/acp-registry.ts`, `packages/protocol/src/acp-registry.ts` | `packages/core/src/acp-registry.test.ts` |
| Provider Wire Replay Harness | Recorded real `pi --mode rpc` & `agy acp` NDJSON/JSON-RPC transcripts replayed end-to-end through `ConversationService` & `FlowService` | `packages/core/src/wire-replay.ts`, `packages/core/src/wire-replay.test.ts`, `scripts/record-wire-fixture.mjs` | `packages/core/src/wire-replay.test.ts` |
| Self-Bootstrap Gates | Headless Core RPC/contract smoke test and monotonic test policy for Task + Contract + Flow self-updates | `scripts/self-smoke.mjs`, `scripts/self-test-policy.mjs`, `docs/SELF-EVOLUTION.md` | `pnpm run self:smoke`, `pnpm run self:tests` |

## Active CORE_FEATURES Inventory

All active features advertised in `system.hello` (`CORE_FEATURES` minus legacy exclusions in `packages/core/src/rpc-handlers.ts`). Every entry below must stay synchronized with code (`scripts/lint-arch.mjs` `feature-map-sync`).

<!-- feature-map:active-features:start -->

- **Conversations & Chat**: `conversation-session-cleanup`, `chat-references`, `conversation-references`, `chat-options`, `chat-images`, `conversation-branches`, `conversation-commit-push`, `conversation-projects`, `conversation-pin`, `chat-commands`, `file-mentions`, `plan-modes`, `conversation-fork`, `conversation-configuration`, `conversation-commit-steps`, `conversation-worktrees`, `conversation-start-branch`, `deferred-conversation-start`, `conversation-archive`, `translate`, `release-idle-chats`, `durable-initial-message`, `conversation-stats`, `prompt-suggestions`, `wire-log`, `session-import`, `turn-checkpoints`
- **Tasks, Agenda, Workbenches & Flow**: `task-start`, `task-launch-options`, `task-handoff`, `handoff-model`, `handoff-mode`, `task-launch`, `task-cancel`, `task-redo-in-place`, `task-auto-run`, `task-references`, `task-conversation-summaries`, `task-contracts`, `flows`, `workbenches`, `workbench-capability-runs`, `workbench-presentation`, `workbench-extensions`, `task-archive`, `source-investigate`, `source-resolve-url`, `dashboard`
- **Git, Worktrees, Files & Terminals**: `worktrees`, `find-file`, `git-management`, `git-commit-branches`, `commit-message`, `git-commit-actions`, `file-editor`, `file-preview`, `git-update`, `git-push-target`, `git-favorites`, `project-files`, `project-star`, `project-config`, `project-config-edit`, `terminal-commands`, `agent-terminals`, `terminal-color-prompt`, `ports`, `keep-awake`
- **Agents, Models, Usage & Automation**: `environment`, `agent-cli-installation`, `agent-cli-maintenance`, `acp-registry`, `model-providers`, `agent-accounts`, `usage-limit`, `agent-stats`, `small-model-stats`, `usage-analytics`, `schedules`, `schedule-images`, `routines`
- **Plugins, Skills, Knowledge & MCP**: `plugins`, `plugin-recommendations`, `git-plugins`, `skills-library`, `skills-search`, `skills-activation`, `mcp-servers`, `knowledge-base`, `knowledge-base-kind`
- **Workflows & Nodes**: `workflow-runs-v2`
<!-- feature-map:active-features:end -->

## Source Path ↔ Feature Card Mapping

| Source Path | Feature Card |
| --- | --- |
| `packages/web/src/components/WorkbenchSwitcher.tsx` | [01-workbench-spaces.md](01-workbench-spaces.md) |
| `packages/web/src/components/WorkbenchDialog.tsx` | [01-workbench-spaces.md](01-workbench-spaces.md) |
| `packages/web/src/workbench-filter.ts` | [01-workbench-spaces.md](01-workbench-spaces.md) |
| `packages/web/src/components/TaskBoard.tsx` | [02-agenda-and-omnibar.md](02-agenda-and-omnibar.md) |
| `packages/web/src/components/TaskQuickAdd.tsx` | [02-agenda-and-omnibar.md](02-agenda-and-omnibar.md) |
| `packages/web/src/components/NewTaskDialog.tsx` | [02-agenda-and-omnibar.md](02-agenda-and-omnibar.md) |
| `packages/web/src/components/TaskDetail.tsx` | [02-agenda-and-omnibar.md](02-agenda-and-omnibar.md) |
| `packages/web/src/components/TaskActions.tsx` | [02-agenda-and-omnibar.md](02-agenda-and-omnibar.md) |
| `packages/web/src/components/AgendaTriagePanel.tsx` | [02-agenda-and-omnibar.md](02-agenda-and-omnibar.md) |
| `packages/web/src/components/AgendaDigestView.tsx` | [02-agenda-and-omnibar.md](02-agenda-and-omnibar.md) |
| `packages/web/src/components/AgendaSourceChannel.tsx` | [02-agenda-and-omnibar.md](02-agenda-and-omnibar.md) |
| `packages/web/src/components/SidebarTasks.tsx` | [02-agenda-and-omnibar.md](02-agenda-and-omnibar.md) |
| `packages/web/src/components/ProjectPicker.tsx` | [03-task-contract-and-flow.md](03-task-contract-and-flow.md) |
| `packages/web/src/components/FolderBrowserModal.tsx` | [03-task-contract-and-flow.md](03-task-contract-and-flow.md) |
| `packages/web/src/components/ProjectConfigDialog.tsx` | [03-task-contract-and-flow.md](03-task-contract-and-flow.md) |
| `packages/web/src/components/ProjectTrustDialog.tsx` | [03-task-contract-and-flow.md](03-task-contract-and-flow.md) |
| `packages/web/src/components/TaskContractPanel.tsx` | [03-task-contract-and-flow.md](03-task-contract-and-flow.md) |
| `packages/web/src/components/FlowPanel.tsx` | [03-task-contract-and-flow.md](03-task-contract-and-flow.md) |
| `packages/core/src/outbox-store.ts` | [03-task-contract-and-flow.md](03-task-contract-and-flow.md) |
| `packages/core/src/outbox-worker.ts` | [03-task-contract-and-flow.md](03-task-contract-and-flow.md) |
| `packages/core/src/git-checkpoint.ts` | [03-task-contract-and-flow.md](03-task-contract-and-flow.md) |
| `packages/web/src/components/TerminalPanel.tsx` | [04-terminal-files-worktree.md](04-terminal-files-worktree.md) |
| `packages/web/src/components/FilesPanel.tsx` | [04-terminal-files-worktree.md](04-terminal-files-worktree.md) |
| `packages/web/src/components/FileEditor.tsx` | [04-terminal-files-worktree.md](04-terminal-files-worktree.md) |
| `packages/web/src/components/FileQuickOpen.tsx` | [04-terminal-files-worktree.md](04-terminal-files-worktree.md) |
| `packages/web/src/components/WorktreeManager.tsx` | [04-terminal-files-worktree.md](04-terminal-files-worktree.md) |
| `packages/web/src/components/StatusBar.tsx` | [04-terminal-files-worktree.md](04-terminal-files-worktree.md) |
| `packages/web/src/components/SettingsPage.tsx` | [05-settings-plugins-skills.md](05-settings-plugins-skills.md) |
| `packages/web/src/components/RoutinesView.tsx` | [05-settings-plugins-skills.md](05-settings-plugins-skills.md) |
| `packages/web/src/components/RoutinesSection.tsx` | [05-settings-plugins-skills.md](05-settings-plugins-skills.md) |
| `packages/web/src/components/RoutineEditor.tsx` | [05-settings-plugins-skills.md](05-settings-plugins-skills.md) |
| `packages/web/src/components/SchedulesPanel.tsx` | [05-settings-plugins-skills.md](05-settings-plugins-skills.md) |
| `packages/web/src/components/PluginSettings.tsx` | [05-settings-plugins-skills.md](05-settings-plugins-skills.md) |
| `packages/web/src/components/SkillsSettingsSection.tsx` | [05-settings-plugins-skills.md](05-settings-plugins-skills.md) |
| `packages/web/src/components/SourceSettingsSection.tsx` | [05-settings-plugins-skills.md](05-settings-plugins-skills.md) |
| `packages/web/src/components/OverviewView.tsx` | [06-evolution-and-overview.md](06-evolution-and-overview.md) |
| `packages/web/src/components/OverviewEntry.tsx` | [06-evolution-and-overview.md](06-evolution-and-overview.md) |
| `packages/web/src/components/GuideView.tsx` | [06-evolution-and-overview.md](06-evolution-and-overview.md) |
| `packages/web/src/components/SetupGuide.tsx` | [06-evolution-and-overview.md](06-evolution-and-overview.md) |
| `packages/web/src/App.tsx` | Shared keyboard shortcuts (`Alt+N`, `Ctrl+K`, `Ctrl+P`, `` Ctrl+` ``, `Ctrl+,`, `Esc`), layout, modals |
| `packages/protocol/src/capability-run.ts` | [07-workbench-capabilities.md](07-workbench-capabilities.md) |
| `packages/web/src/components/CapabilityRuns.tsx` | [07-workbench-capabilities.md](07-workbench-capabilities.md) |
| `packages/web/src/components/WorkbenchHome.tsx`, `packages/web/src/components/WorkbenchWorkflows.tsx` | [08-workbench-presentation.md](08-workbench-presentation.md) |
| `packages/web/src/workbench-presentation.ts` | [08-workbench-presentation.md](08-workbench-presentation.md) |
| `packages/core/src/run-engine.ts`, `packages/core/src/node-mesh.ts`, `packages/core/src/peer-bus.ts`, `packages/core/src/workflow-history.ts` | [09-workflow-runs.md](09-workflow-runs.md) |
