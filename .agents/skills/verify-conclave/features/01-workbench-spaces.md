# 01 · Workbench Spaces

空间的主模板与能力插件可独立配置。`extensionIds` 随空间保存，切换空间时重新组合可用动作。[场景界面验收](08-workbench-presentation.md)

The [capability run journey](07-workbench-capabilities.md) exercises two plugin templates and checks that only the authorized space can select its remote node.

Covers multi-workbench space creation, editing, switching, privacy badge focus mode, and per-space isolation of tasks, conversations, sources, and MCP servers.

Primary sources: `packages/web/src/components/WorkbenchSwitcher.tsx`, `packages/web/src/components/WorkbenchDialog.tsx`, `packages/web/src/workbench-filter.ts`, `packages/core/src/workbench-store.ts`.

## Sub-features

1. **Space switcher & keyboard shortcuts**: Lists all persisted `WorkbenchSpace` records, shows active checkmark, running/attention numeric pills for other spaces, and supports `Alt+1` through `Alt+9` hotkeys.
2. **Create / Edit / Delete space (`WorkbenchDialog`)**: Configure `name`, `templateId` (`general` built-in or plugin templates), `defaultAgent`, `modelProvider`, per-agent `agentAccounts`, default `projectPaths` (`ProjectPicker`), `sourceBindings` (`all` / `custom` / `none`), `mcpServers` (`all` / `custom` + custom server draft input), and `privacyBadgeOnly`. Delete non-default spaces with confirmation (`ConfirmDialog`).
3. **Cross-space focus privacy mode (`privacyBadgeOnly`)**: Shows lock icon (`<LockIcon />` in `.workbench-privacy-icon`) in the switcher menu and suppresses `sampleTitles` in `computeSpaceBadges`, leaving only numeric running/attention badges.
4. **Space isolation**: Tasks, triage items, archived tasks, conversations, and source channels/inboxes filter strictly by `spaceIdOf(...)` (`tasks.space_id`, `conversations.space_id`).

## How to get to it (user POV)

1. At the top of the left sidebar (`Sidebar`), locate the workbench switcher region (`aria-label="切换工作台"` / `"Switch workbench"`).
2. Click the switcher trigger button (`button.workbench-switcher-trigger`) to open the space menu (`role="menu"`), or click the gear icon button (`button.workbench-config-btn`, `aria-label="配置工作台"` / `"Configure workbench"`) to edit the current space directly.
3. In the switcher menu:
   - Click `"＋ 新建工作台"` (`"+ New workbench"`) to open `WorkbenchDialog` in create mode.
   - Click any space row (`role="menuitemradio"`) or press `Alt+1`..`Alt+9` to switch spaces.
   - Click `"配置工作台"` (`"Configure workbench"`) to edit or delete the active space.

## Driving it with Playwright + Sandbox

- **Selectors**:
  - Switcher trigger: `page.get_by_role("button", name="切换工作台")` (or `.workbench-switcher-trigger`)
  - Gear edit button: `page.locator(".workbench-config-btn")` (`aria-label="配置工作台"` / `"Configure workbench"`)
  - Menu items: `page.get_by_role("menuitem", name="＋ 新建工作台")` / `page.get_by_role("menuitemradio", name=space_name)`
  - Dialog: `page.locator("dialog.workbench-dialog")`
  - Space name input: `page.get_by_label("工作台名称")` (EN: `"Workbench name"`)
  - Template select: `page.get_by_label("模具")` (EN: `"Template"`)
  - Default agent select: `page.get_by_label("默认执行 Agent")` (EN: `"Default agent"`)
  - Source bindings pills: `page.get_by_role("radiogroup", name="关联事项渠道")` -> `"跟随全局渠道"` / `"仅启用指定渠道"` / `"不接入外部研发渠道"`
  - MCP pills: `page.get_by_role("radiogroup", name="默认挂载 MCP 工具服务")` -> `"跟随全局已启用 MCP"` / `"指定本工作台专属 MCP"`
  - Privacy checkbox: `page.locator("dialog.workbench-dialog label.workbench-privacy-check input[type='checkbox']")`
  - Submit button: `page.locator("dialog.workbench-dialog footer button.primary")` (or `get_by_role("button", name="创建工作台")` / `"保存工作台"`)
  - Delete button (non-default space only): `page.locator("dialog.workbench-dialog button.danger-text")` -> confirms via `ConfirmDialog` (`"删除"` / `"Delete"`)
- **Verification flow & evidence**:
  1. Open switcher menu -> click `"＋ 新建工作台"`, create space `"QA Space"` with `privacyBadgeOnly` checked -> verify `WorkbenchSwitcher` trigger text updates to `"QA Space"` and `.workbench-privacy-icon` appears in menu.
  2. Navigate to Agenda (`nav[aria-label="事项"] button.inbox-entry`), create a task in `"QA Space"`, switch back to `"通用工作台"` (`Alt+1` or menu item) -> confirm the task does NOT appear in `"通用工作台"`, and `"QA Space"` still shows only in its own board.
  3. Reload (`F5`): confirm `"QA Space"` persists and remains active (or re-selectable) with zero console errors.
  4. In `db-and-git-snapshot.json` (after `stop`): verify `database.tables.workbench_spaces.rows` contains `"QA Space"` (JSON `data` has `"privacyBadgeOnly":true`), and `database.tables.tasks.rows` records `space_id` matching the new space's ID.

## Gotchas

- **Active space is client-local**: `activeSpaceId` is stored in browser `localStorage` (`conclave.preferences`), NOT in SQLite. Clearing browser storage resets the active space back to `'default'`, while the spaces themselves persist in SQLite `workbench_spaces`.
- **Default space protection**: `DEFAULT_SPACE_ID` (`'default'`, `"通用工作台"`) cannot be deleted; `WorkbenchDialog` hides the delete button when `existing.id === 'default'`.
- **Template vs built-in heading**: When a space uses a custom (non-built-in) template, `WorkbenchSwitcher` displays `.workbench-switcher-template` subtext; for `'general'` (`builtin: true`), `TaskBoard` header shows `"事项"` / `"Agenda"` (`TaskBoard.runs`) whereas custom-template spaces show `space.name`.
