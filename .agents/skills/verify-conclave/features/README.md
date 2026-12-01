# Conclave Feature Map

| Journey | Source paths | Acceptance |
| --- | --- | --- |
| [01 · Workbench spaces](01-workbench-spaces.md) | `packages/web/src/components/WorkbenchSwitcher.tsx`, `packages/web/src/components/WorkbenchDialog.tsx`, `packages/web/src/core-store.ts` | Create from presets, switch spaces, isolate conversations and restore the active space after F5. |
| [02 · Matters and Gate approval](02-matter-board.md) | `packages/web/src/components/MatterBoard.tsx`, `packages/web/src/components/MatterDetail.tsx`, `packages/core/src/workflow-catalog.ts` | Create, select and edit matters, launch a workflow and inspect steps and artifacts. |
| [04 · Files, Git and terminal](04-terminal-files-worktree.md) | `packages/web/src/components/TerminalPanel.tsx`, `packages/web/src/components/FilesPanel.tsx`, `packages/web/src/components/GitInspector.tsx`, `packages/web/src/components/UtilityPanelDock.tsx` | Open project files, inspect diffs, attach to daemon-owned terminal sessions. |
| [05 · Settings, usage and automation](05-settings-plugins-skills.md) | `packages/web/src/components/SettingsPage.tsx`, `packages/web/src/components/UsageSettings.tsx`, `packages/web/src/components/WorkflowSettings.tsx`, `packages/web/src/components/SchedulesPanel.tsx` | Configure space resources, nodes, workflows, triggers and quota forecasts. |
| [09 · Workflow execution and recovery](09-workflow-runs.md) | `packages/core/src/run-engine.ts`, `packages/core/src/node-mesh.ts`, `packages/core/src/peer-bus.ts`, `packages/core/src/workflow-history.ts`, `packages/core/src/core-database.ts` | Gate digests, leases, delivery, reconciliation and archived data. |

## Active CORE_FEATURES inventory

<!-- feature-map:active-features:start -->

- **Conversations & Chat**: `conversation-session-cleanup`, `chat-references`, `conversation-references`, `chat-options`, `chat-images`, `conversation-branches`, `conversation-commit-push`, `conversation-projects`, `conversation-pin`, `handoff-model`, `handoff-mode`, `chat-commands`, `file-mentions`, `plan-modes`, `conversation-fork`, `conversation-configuration`, `conversation-commit-steps`, `conversation-worktrees`, `conversation-start-branch`, `deferred-conversation-start`, `conversation-archive`, `translate`, `release-idle-chats`, `durable-initial-message`, `conversation-stats`, `prompt-suggestions`, `wire-log`, `session-import`, `turn-checkpoints`
- **Git, Worktrees, Files & Terminals**: `worktrees`, `find-file`, `git-management`, `git-commit-branches`, `commit-message`, `git-commit-actions`, `file-editor`, `file-preview`, `git-update`, `git-push-target`, `git-favorites`, `project-files`, `project-config`, `project-config-edit`, `terminal-commands`, `agent-terminals`, `terminal-color-prompt`, `ports`, `keep-awake`
- **Agents, Models, Usage & Automation**: `environment`, `agent-cli-installation`, `agent-cli-maintenance`, `acp-registry`, `model-providers`, `agent-accounts`, `usage-limit`, `agent-stats`, `small-model-stats`, `usage-analytics`, `schedules`, `schedule-images`
- **Plugins, Skills & MCP**: `plugins`, `plugin-recommendations`, `git-plugins`, `skills-library`, `skills-search`, `skills-activation`, `mcp-servers`
- **Workflows & Nodes**: `workflow-runs-v2`
<!-- feature-map:active-features:end -->
