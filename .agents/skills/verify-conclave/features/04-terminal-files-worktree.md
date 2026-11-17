# 04 · Terminal, Files & Worktree Manager

Covers the daemon-hosted built-in `TerminalPanel` (xterm.js PTY), `FilesPanel` + `FileQuickOpen` (`Ctrl+P` / `Ctrl+K`), and `WorktreeManager` clean/dirty/inUse/alone safety checks.

Primary sources: `packages/web/src/components/TerminalPanel.tsx`, `packages/web/src/components/FilesPanel.tsx`, `packages/web/src/components/FileEditor.tsx`, `packages/web/src/components/FileQuickOpen.tsx`, `packages/web/src/components/WorktreeManager.tsx`, `packages/web/src/components/StatusBar.tsx`, `packages/web/src/utility-panel-order.ts`, `packages/web/src/side-panels.ts`, `packages/protocol/src/worktree.ts`, `packages/core/src/terminal-service.ts`, `packages/core/src/worktree-service.ts`.

## Sub-features

1. **Built-in Terminal (`TerminalPanel`)**: Spawns persistent shell PTYs in `daemon` (`daemon-v3.sock`), streams output/resize via `sessions.attach`/`sessions.write`, supports multiple tabs, new tab (`+`), close tab (kills PTY), hide panel (keeps PTY alive in daemon across UI reloads), maximize/restore, and quote selection into chat (`QuoteSelection`).
2. **Files Panel & Quick Open (`FilesPanel`, `FileEditor`, `FileQuickOpen`)**: Scopes to active conversation/task project roots or a recently registered project (`projects.recent`), displays file tree + CodeMirror editor, and provides fuzzy `FileQuickOpen` (`Ctrl+P` / `Ctrl+K` / search button) via `projects.searchFiles` + `files.read`.
3. **Worktree Manager (`WorktreeManager`)**: Lists all Conclave-managed git worktrees under `<CONCLAVE_HOME>/worktrees/`, grouped into `cleanable`, `orphaned`, `attention`, and `active`. Enforces `checkCleanWorktree` (`task-active`, `conversation-open`, `worktree-in-use`, `worktree-locked`, `worktree-unreadable`, `worktree-dirty`, `worktree-alone`), selects cleanable rows by default, and deletes selected worktrees only after `ConfirmDialog` (`worktrees.clean` without force).

## How to get to it (user POV)

1. **TerminalPanel**: Click the terminal icon button in the bottom `StatusBar` (`button.statusbar-terminal`, `aria-label="终端"` / `"Terminal"`) OR press `` Ctrl+` `` anywhere (`App.tsx:155`).
2. **FilesPanel & FileQuickOpen**:
   - Click the folder icon button in `StatusBar` (`button.statusbar-files`, `aria-label="文件"` / `"Files"`) OR press `Ctrl+Shift+E` (`⌘⇧E`).
   - Open Quick Open via `Ctrl+K`, `Ctrl+P` (when focus is outside `.xterm`), or clicking the search icon (`aria-label="转到文件"` / `"Go to file"`) inside `FilesPanel`.
3. **WorktreeManager**: Once at least one Conclave worktree exists on disk, click the worktree button in `StatusBar` (`button.statusbar-worktrees`, showing count, disk bytes, and cleanable count) to open `section.worktrees-page`.

## Driving it with Playwright + Sandbox

- **Selectors**:
  - StatusBar Terminal button: `page.locator("button.statusbar-terminal")` (`aria-label="终端"`)
  - Terminal Panel: `page.locator("aside.terminal-panel[aria-label='终端']")`
  - Terminal tabs & new/hide buttons: `page.locator(".terminal-tabs [role='tab']")`, `page.get_by_label("新建终端")`, `page.get_by_label("隐藏终端")`
  - xterm input: `page.locator(".terminal-panel .xterm-helper-textarea")` -> type command (e.g., `"echo SANDBOX_PTY_OK\n"`), assert output via `.xterm-rows` text or `daemonSessions`
  - StatusBar Files button: `page.locator("button.statusbar-files")` (`aria-label="文件"`)
  - Files Panel: `page.locator("aside.files-panel[aria-label='文件']")`
  - File Quick Open dialog: `page.locator("dialog.file-quick-open")`, input `page.locator("dialog.file-quick-open input[aria-label='转到文件']")`, listbox `page.locator("#file-quick-open-list [role='option']")`
  - StatusBar Worktree button: `page.locator("button.statusbar-worktrees")`
  - Worktree Manager: `page.locator("section.worktrees-page[aria-label='Worktree']")`, groups `section.worktree-group`, clean button `page.locator("section.worktrees-page header button.button.primary")` (`"清理所选（{count} 个）"`, e.g. `"清理所选（1 个）"`), confirm modal `"删除"` / `"Delete"`
- **Verification flow & evidence**:
  1. Press `` Ctrl+` `` (or click `button.statusbar-terminal`) -> verify `aside.terminal-panel` opens and 1 terminal tab appears; focus `.xterm-helper-textarea`, run `echo CONCLAVE_PTY_TEST`, verify output renders; click `"隐藏终端"`, then `F5` reload, re-open terminal -> verify the existing terminal tab and PTY session survived core/browser reload!
  2. Link `sampleRepo` to a task (or pick it in `FilesPanel`), open `FilesPanel`, press `Ctrl+K` (or click `"转到文件"`), type `index.js`, press `Enter` -> verify `index.js` opens in `.file-editor-content[data-file-path$='index.js']`.
  3. After creating/completing a worktree task (e.g., via `--fake-agents` or `tasks.start`), verify `button.statusbar-worktrees` appears, open `WorktreeManager`, verify cleanable vs dirty/active grouping (`data-warn` states), clean a cleanable worktree, and check `gitWorktrees` + `database.tables.terminals` + `daemonSessions` in `db-and-git-snapshot.json`.

## Gotchas

- **Worktree StatusBar button hides when empty**: `StatusBar.tsx:189` returns `null` when `worktrees.list` is empty (`list.length === 0`). You cannot open `WorktreeManager` from the UI until at least one Conclave worktree exists under `<CONCLAVE_HOME>/worktrees/`.
- **`Ctrl+P` inside xterm goes to the shell**: `App.tsx:121` explicitly skips `FileQuickOpen` when `!inTerminal(event)` is false so `Ctrl+P` still reaches bash/zsh history. Click outside `.xterm` or use `Ctrl+K` instead.
- **`MAX_UTILITY_PANELS = 2` & inspector exclusion**: Opening a 3rd utility panel evicts the oldest open utility panel (`utility-panel-order.ts`), and opening any utility panel closes `inspectorOpen` / `conversationInspectorOpen` (`side-panels.ts`).
- **Hiding vs closing TerminalPanel**: Clicking `"隐藏终端"` (`toggleTerminalPanel`) or `` Ctrl+` `` hides the drawer while keeping PTYs alive in the daemon (`terminals` table intact); clicking `×` on an individual tab (`closeTerminal`) kills that PTY and removes the row.
- **Zero-data-loss worktree safety**: Any worktree with `changes > 0` (dirty), `alone: true` (unique commit not on any ref), `inUse: true`, `conversationId` open, or active non-done/non-abandoned task has NO selection checkbox and cannot be cleaned (`checkCleanWorktree`).
