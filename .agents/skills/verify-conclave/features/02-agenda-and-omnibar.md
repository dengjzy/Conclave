# 02 · Agenda, Omnibar & Triage

主模板决定事项名称、默认列表或看板和领域字段。用户可按空间保存视图、排序和取消事项的可见性。[场景界面验收](08-workbench-presentation.md)

Opening a task from an agenda with capability actions also opens its run form and history. See [workbench capabilities](07-workbench-capabilities.md) for execution, review and recovery.

Covers the unified Agenda board/list views, inline `TaskQuickAdd`, Omnibar URL detection/import, Triage pool capture/merge/promote, `NewTaskDialog` (`Alt+N`), task lifecycle moves, and Archive & Monthly Digest.

Primary sources: `packages/web/src/components/TaskBoard.tsx`, `packages/web/src/components/TaskQuickAdd.tsx`, `packages/web/src/components/NewTaskDialog.tsx`, `packages/web/src/components/TaskDetail.tsx`, `packages/web/src/components/TaskActions.tsx`, `packages/web/src/components/AgendaTriagePanel.tsx`, `packages/web/src/components/AgendaDigestView.tsx`, `packages/web/src/components/SidebarTasks.tsx`.

## Sub-features

1. **Agenda Board & List Views (`TaskBoard`)**: Columns (`pending`, `running`, `review`, `done`, plus optional `abandoned`), channel tabs (`全部`, `本地事项`, `点子池`, configured source channels, `自我迭代`, `归档与月报`), view switch (`看板` / `列表`), sort (`recent`/`created`/`title`), project & agent filters, and `＋ 接入更多渠道` modal (`AgendaChannelModal`).
2. **Quick-Add (`TaskQuickAdd`)**: Inline creation at top of `pending` column (or list top), with project pick, agent pick, and `"先记入点子池"` triage toggle. `Enter` creates immediately; `Shift+Enter` promotes draft into `NewTaskDialog`; `Esc` collapses.
3. **Omnibar URL Detection**: Pasting `http(s)://...` into the board search box (`input.task-board-search`) or `TaskQuickAdd` textarea reveals `.omnibar-url-bar` with `"拉取并分析"` (`sources.investigateUrl`), `"拉取立项"` (`sources.importUrl`), and `"存入点子池"` (`sources.importUrl` with `triage: true`).
4. **Triage Pool (`AgendaTriagePanel`)**: Quick capture input, per-item `"立项推进"` (`tasks.promoteTriage`), delete, and multi-select checkbox batch merge (`"合并立项 ({count})"` -> `"确认合并立项"`).
5. **New Task Dialog (`NewTaskDialog`, `Alt+N`)**: Title, Markdown specification, template custom fields, verify command preview, `ProjectPicker`, assignee `ChatPicker`, dependencies (`MoreIcon` popover), image attachments, `triage` switch, `autoRun` switch, and `createMore` batch switch.
6. **Task Lifecycle & Archive (`TaskDetail`, `TaskActions`, `AgendaDigestView`)**: Open `TaskDetail`, edit title/specification on blur, manually mark `done` / accept `review` via `TaskStatusMenu`, cancel (`tasks.cancel` -> `abandoned`) / reopen (`tasks.reopen`) / delete (`tasks.delete`) via `MoreMenu`, archive completed tasks, and view monthly digest KPIs & Markdown ledger.

## How to get to it (user POV)

1. From the default landing `OverviewView`, click `"事项"` (`"Agenda"`) in the left sidebar (`nav[aria-label="事项"] button.inbox-entry`), or click the sidebar `+` button (`aria-label="新建事项"`), or press `Alt+N` (`Ctrl+N` / `⌘N`).
2. On `TaskBoard`:
   - Click `"＋ 写下一个事项"` (or press `N` outside inputs) for inline `TaskQuickAdd`.
   - Click `"新建事项"` (or `Alt+N`) for `NewTaskDialog`.
   - Paste an `http://` / `https://` URL into the search input to trigger `.omnibar-url-bar`.
   - Click channel tabs (`全部`, `本地事项`, `点子池`, `归档与月报`) in `nav.agenda-channel-bar`.
   - Click any `article.task-card` to open `TaskDetail` (press `Esc` outside inputs to return to board).

## Driving it with Playwright + Sandbox

- **Selectors**:
  - Sidebar Agenda entry: `page.locator("nav.sidebar-tasks button.inbox-entry")`
  - Sidebar quick `+` button: `page.locator("button.sidebar-tasks-add")`
  - Board section: `page.locator("section.task-board")`
  - Board search / Omnibar input: `page.locator("input.task-board-search")` (`aria-label="搜索任务"`)
  - Omnibar action bar: `page.locator(".omnibar-url-bar")` (`role="region"`) -> buttons `"拉取并分析"`, `"拉取立项"`, `"存入点子池"`
  - View mode switch: `page.locator(".agenda-view-switch")` -> buttons `"看板"` / `"列表"`
  - Cancelled column toggle: `page.get_by_role("button", name="已取消")`
  - Quick-Add button & textarea: `page.locator("button.task-quick-add-row")` -> `page.locator("textarea.task-quick-add-title")` (`aria-label="新事项标题"`), triage toggle `page.locator("button.omnibar-triage-toggle")`
  - New Task Dialog: `page.locator("dialog.new-task-dialog")`, title `page.locator("input.new-task-title")`, submit `page.locator("dialog.new-task-dialog button.modal-submit")`
  - Triage panel: `page.locator(".agenda-channel-tab", has_text="点子池")` -> `page.locator(".agenda-triage-input")`, submit `"记入池中"`, row checkboxes `.agenda-triage-row input[type="checkbox"]`, `"合并立项 ({count})"` (e.g. `"合并立项 (2)"`) / `"确认合并立项"`, `"立项推进"`
  - Board columns & cards: `page.locator("section.task-board-column[data-status='pending']")`, `page.locator("article.task-card", has_text=title)`
  - TaskDetail lifecycle: `page.locator("section.task-detail")`, `page.locator("button.task-prop")` (opens status popover with `"标记完成"` / `"接受"`), `page.locator("section.task-detail header.detail-header button[aria-label='更多操作']")` (popover with `"取消任务"`, `"重新打开"`, `"删除任务"`)
  - Archive & Digest tab: `page.locator(".agenda-channel-tab", has_text="归档与月报")` -> `.agenda-digest-view`
- **Verification flow & evidence**:
  1. Switch to Agenda, create a task via `TaskQuickAdd` (`Enter`) and a second via `NewTaskDialog` (`Alt+N` without project -> `"记入待办"`).
  2. Switch to `"点子池"`, capture 2 items, select both checkboxes, merge into 1 task (`"合并立项 (2)"`), and verify it lands on the board (note: merging `N` triage items marks those `N` source triage items `done` + `archivedAt`, so `"归档与月报"` KPI totals reflect them).
  3. Open a task card -> mark done via `TaskStatusMenu` (`"标记完成"`), verify card moves to `data-status="done"` column after `Esc`, then archive via `"归档已完成"` (`Archive.archiveCompleted`) and check `"归档与月报"`.
  4. Reload (`F5`), verify tasks remain persisted, and inspect `database.tables.tasks.rows` in `db-and-git-snapshot.json`.

## Gotchas

- **App starts on `OverviewView`**: `core-store.ts` initializes `overviewOpen: true`, so `TaskBoard` is NOT mounted on initial page load until clicking Sidebar `"事项"` or pressing `Alt+N` (closing `NewTaskDialog` after creating selects the task in `TaskDetail`, then `Esc` opens the board).
- **`autoRun` & `"创建并自主执行"`**: `NewTaskDialog` defaults `autoRun` to `true`, so linking a project changes the submit button label from `"记入待办"` / `"创建事项"` to `"创建并自主执行"` and calls `flows.start` on submit unless the `"创建后自主执行"` switch is toggled off.
- **Cancelled tasks hidden by default**: `tasks.cancel` sets status to `'abandoned'`, which does not render on `TaskBoard` until the `"已取消"` chip in `.task-board-header` is pressed (`showAbandonedTasks`).
- **Triage vs Board**: Tasks created with `triage: true` are excluded from `activeBoardTasks` and appear ONLY in the `"点子池"` tab until promoted (`tasks.promoteTriage`).
- **Omnibar URL check requires whitespace-free `http(s)://...`**: `detectOmnibarUrl` rejects strings with internal spaces or non-HTTP schemes. Note also that `sources.importUrl` / `sources.investigateUrl` with an external URL will hit the network unless testing a reachable URL or verifying error handling/rejection behavior.
