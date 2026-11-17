# Conclave Feature Map

Index of runtime verification Feature Cards under `.agents/skills/verify-conclave/features/`. Every selector, i18n label (`zh-CN` default / `en`), RPC method, SQLite table, and gotcha is derived directly from the source components in `packages/web/src` and handlers/stores in `packages/core/src` and `packages/protocol/src`.

## Feature Cards

| Card | Scope | Key Web Components | Core / Protocol Touchpoints |
| --- | --- | --- | --- |
| [01-workbench-spaces.md](01-workbench-spaces.md) | Workbench space creation, switching (`Alt+1..9`), privacy badge mode, task/conversation/source isolation | `WorkbenchSwitcher.tsx`, `WorkbenchDialog.tsx`, `workbench-filter.ts`, `core-store.ts` | `workbench-store.ts` (`workbench_spaces`), `tasks.space_id`, `conversations.space_id`, `workbenches.*` |
| [02-agenda-and-omnibar.md](02-agenda-and-omnibar.md) | Agenda board/list views, TaskQuickAdd, Omnibar URL detection, Triage pool & merge, `NewTaskDialog` (`Alt+N`), task lifecycle moves & digest | `TaskBoard.tsx`, `TaskQuickAdd.tsx`, `NewTaskDialog.tsx`, `TaskDetail.tsx`, `TaskActions.tsx`, `AgendaTriagePanel.tsx`, `AgendaDigestView.tsx`, `AgendaSourceChannel.tsx`, `SidebarTasks.tsx` | `task-store.ts` (`tasks`, `task_repos`, `task_dependencies`), `tasks.*`, `sources.importUrl`, `sources.investigateUrl` |
| [03-task-contract-and-flow.md](03-task-contract-and-flow.md) | Project linking (`ProjectPicker`, `FolderBrowserModal`), `.conclave/project.json` trust gate, `TaskContractPanel` checks & metric ratchet, `FlowPanel` | `ProjectPicker.tsx`, `FolderBrowserModal.tsx`, `ProjectConfigDialog.tsx`, `ProjectTrustDialog.tsx`, `TaskContractPanel.tsx`, `FlowPanel.tsx` | `project-config.ts` (`project-trust.json`), `task-contract-store.ts` (`task_contracts`), `flow-store.ts` (`flows`), `flow-service.ts`, `projects.*`, `tasks.setContract`, `tasks.check`, `flows.*` |
| [04-terminal-files-worktree.md](04-terminal-files-worktree.md) | Daemon-hosted `TerminalPanel` (`Ctrl+\``), `FilesPanel` & `FileQuickOpen` (`Ctrl+P` / `Ctrl+K`), `WorktreeManager` clean/dirty checks | `TerminalPanel.tsx`, `FilesPanel.tsx`, `FileEditor.tsx`, `FileQuickOpen.tsx`, `WorktreeManager.tsx`, `StatusBar.tsx`, `utility-panel-order.ts`, `side-panels.ts` | `terminal-service.ts` (`terminals`), `worktree-service.ts`, `protocol/src/worktree.ts` (`checkCleanWorktree`), `daemon-v3.sock`, `terminals.*`, `worktrees.*`, `projects.searchFiles` |
| [05-settings-plugins-skills.md](05-settings-plugins-skills.md) | `SettingsPage` search & tabs, `RoutinesView` recurring/queued schedules CRUD, Skills library, Plugins, and Task Sources settings | `SettingsPage.tsx`, `RoutinesView.tsx`, `RoutinesSection.tsx`, `RoutineEditor.tsx`, `SchedulesPanel.tsx`, `PluginSettings.tsx`, `SkillsSettingsSection.tsx`, `SourceSettingsSection.tsx` | `routine-service.ts` (`routines`), `schedule-service.ts` (`scheduled_runs`), `chat-settings.json`, `skills/`, `plugins/`, `sources.json`, `routines.*`, `schedules.*`, `plugins.*`, `skills.*`, `sources.*` |
| [06-evolution-and-overview.md](06-evolution-and-overview.md) | Self-evolution friction CRUD (`EvolutionPanel` / `EvolutionDialog`), `OverviewView` KPIs & stats pane, `SetupGuide` & `GuideView` | `EvolutionDialog.tsx`, `OverviewView.tsx`, `OverviewEntry.tsx`, `GuideView.tsx`, `SetupGuide.tsx`, `StatusBar.tsx`, `setup-controller.ts`, `setup-progress.ts` | `evolution-service.ts` (`self/friction.json`, `self/active.json`, `self/generations/`), `CONCLAVE_SELF_EVOLVE=1`, `evolution.*`, `conversations.attentionSummaries` |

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
| `packages/web/src/components/EvolutionDialog.tsx` | [06-evolution-and-overview.md](06-evolution-and-overview.md) |
| `packages/web/src/components/OverviewView.tsx` | [06-evolution-and-overview.md](06-evolution-and-overview.md) |
| `packages/web/src/components/OverviewEntry.tsx` | [06-evolution-and-overview.md](06-evolution-and-overview.md) |
| `packages/web/src/components/GuideView.tsx` | [06-evolution-and-overview.md](06-evolution-and-overview.md) |
| `packages/web/src/components/SetupGuide.tsx` | [06-evolution-and-overview.md](06-evolution-and-overview.md) |
| `packages/web/src/App.tsx` | Shared keyboard shortcuts (`Alt+N`, `Ctrl+K`, `Ctrl+P`, `` Ctrl+` ``, `Ctrl+,`, `Esc`), layout, modals |
