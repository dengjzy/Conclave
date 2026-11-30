# 05 · Settings, Routines, Plugins & Skills

「设置 → 插件」可安装、停用或卸载空间能力插件。每个空间的齿轮决定是否使用它的工作流与事项动作。[场景界面验收](08-workbench-presentation.md)

Covers `SettingsPage` navigation/search/settings persistence, `RoutinesView` recurring rules & queued schedule CRUD, `SkillsSettingsSection`, `PluginSettings`, and `SourceSettingsSection`.

Primary sources: `packages/web/src/components/SettingsPage.tsx`, `packages/web/src/components/RoutinesView.tsx`, `packages/web/src/components/RoutinesSection.tsx`, `packages/web/src/components/RoutineEditor.tsx`, `packages/web/src/components/SchedulesPanel.tsx`, `packages/web/src/components/PluginSettings.tsx`, `packages/web/src/components/SkillsSettingsSection.tsx`, `packages/web/src/components/SourceSettingsSection.tsx`, `packages/core/src/routine-service.ts`, `packages/core/src/schedule-service.ts`.

## Sub-features

1. **Settings Page (`SettingsPage`)**: Searchable category sidebar (`外观`, `用量额度`, `通知`, `外部智能体`, `账号`, `服务商`, `运行`, `权限`, `会话`, `聊天命令`, `管理外部会话`, `技能`, `MCP`, `项目`, `插件`, `GitHub`/`GitLab`/`Jira`, `知识库`, `调试`, `支持与反馈`, `关于`). Toggles client preferences (`localStorage` `conclave.preferences`) and core settings (`chat-settings.json`, `awake.json`, `sources.json`).
2. **Automations (`RoutinesView` → `RoutinesSection` & `SchedulesPanel`)**:
   - **Recurring Rules (`周期规则`)**: Create, edit, pause/enable, run now, expand run history, and delete `Routine` entries (`daily`, `weekdays`, `weekly`, `hourly`, `manual`), plus built-in `ROUTINE_TEMPLATES` cards.
   - **Queue & History (`队列与记录`)**: One-shot `scheduled_runs` queue (reorder up/down, reschedule, run now, cancel, clear history).
3. **Skills Library (`SkillsSettingsSection`)**: Tabs for `已安装`, `推荐`, `搜索技能市场` (`skills.search`), and `从其他仓库安装` (`skills.install` HTTPS git URL), plus per-repo filtering & activation scope dialog (`SkillActivationDialog`).
4. **Plugins (`PluginSettings`)**: Built-in sources redirect, recommended external plugins (`plugins.installRecommended`), installed plugins toggle/reload/update/rollback/uninstall, and custom local/git/GitHub release install with trust checkbox (`plugins.install`).
5. **Task Sources (`SourceSettingsSection`)**: Dynamic per-provider configuration form (`GitHub`, `GitLab`, `Jira`, or plugin sources), credential status, sign-in (`sources.startLogin`), sign-out (`sources.disconnect`), and sync-to-inbox toggle (`sources.saveSettings`).

## How to get to it (user POV)

1. **Settings**: Click the gear icon in `StatusBar` (`button.statusbar-settings`, `aria-label="设置"` / `"Settings"`) or press `Ctrl+,` (`⌘,`). Use the left category list (`aside.settings-nav`) or search input (`"搜索设置"`) to switch tabs. Click `"返回"` (`button.settings-back`) or press `Esc` to close.
2. **Automations / Routines**: Click `"自动化"` (`"Automations"`) in the left sidebar (`button.sidebar-routines`). Switch between `"周期规则"` (`tabRecurring`) and `"队列与记录"` (`tabQueue`) in `nav.agents-tabs`. Click `"新建自动化"` (`"New automation"`) to open `RoutineEditor`.

## Driving it with Playwright + Sandbox

- **Selectors**:
  - StatusBar Settings button: `page.locator("button.statusbar-settings")` (`aria-label="设置"`)
  - Settings nav & search: `page.locator("aside.settings-nav[aria-label='设置分类']")`, `page.get_by_label("搜索设置")`, tab button `page.locator("aside.settings-nav button.settings-nav-item", has_text=section_title)`, active content `page.locator(".settings-inner[data-section]")`, close `page.locator("button.settings-back")`
  - Sidebar Automations entry: `page.locator("button.sidebar-routines")`
  - Routines top tabs: `page.locator("nav.agents-tabs button", has_text="周期规则")` / `has_text="队列与记录"`
  - New Routine button & dialog: `page.get_by_role("button", name="新建自动化")` -> `page.locator("dialog.routine-editor")`
    - Title: `page.locator("dialog.routine-editor input.modal-input")`
    - Prompt textarea: `page.locator("dialog.routine-editor textarea.routine-editor-prompt")`
    - Schedule kind segmented buttons (`每天`/`工作日`/`每周`/`每小时`/`手动`): inside `dialog.routine-editor`
    - Submit: `page.locator("dialog.routine-editor button.modal-submit")` (`"创建"` / `"保存"`)
  - Routine list & deletion: `page.locator("ul.routine-list li.routine-row")`, menu `aria-label="更多操作"` -> `"删除"` -> inline `"确认删除"`
  - Skills tabs: `page.locator(".skills-library .settings-skill-tabs")` (`"已安装"`, `"推荐"`, `"搜索技能市场"`, `"从其他仓库安装"`)
  - Plugins section: `page.locator(".settings-inner[data-section='plugins'] .plugin-settings")`
  - Source section (e.g. GitHub): `page.locator("aside.settings-nav button.settings-nav-item", has_text="GitHub")` -> `form.settings-form`
- **Verification flow & evidence**:
  1. Open Settings (`Ctrl+,`), search `"技能"` / `"插件"` / `"外观"` (note searching `"插件"` matches both `"技能"` and `"插件"`, keeping `"技能"` selected until clicking `"插件"` in `aside.settings-nav`), toggle a setting (e.g., theme or chat prompt suggestions in `"会话"`), navigate across `"技能"`, `"插件"`, `"GitHub"`, `"关于"` (verify `PROTOCOL_VERSION` and `connected` status).
  2. Navigate to `"自动化"`, click `"新建自动化"`, create a daily routine `"Daily Sandbox Audit"` with prompt `"Summarize repo changes"`, confirm it appears in `"我的 · 1"` (`ul.routine-list`), pause/resume it via `"更多操作"`, reload (`F5`), and verify it survives reload.
  3. Delete the routine via `"更多操作"` -> `"删除"` -> `"确认删除"` (or keep a test routine to assert in snapshot) and verify `database.tables.routines.rows` in `db-and-git-snapshot.json` and `<CONCLAVE_HOME>/chat-settings.json` / `awake.json` / `sources.json` / `plugins/active.json` changes (read JSON files under `<CONCLAVE_HOME>` before `sandbox.mjs stop` deletes `<scratchDir>`).

## Gotchas

- **Empty routines defaults to `"模板"` sub-tab**: `RoutinesSection.tsx:181` initializes `tab` to `'templates'` when `routines.length === 0`. Creating the first routine appends it to `"我的 · 1"`, so click `"我的 · 1"` if you want to inspect the rule list immediately after creating from `"新建自动化"` when starting empty.
- **Two-step inline delete for routines**: Clicking `"删除"` inside a routine's `"更多操作"` menu swaps the row's action buttons to an inline `"确认删除"` / `"取消"` confirmation (`RoutinesSection.tsx:102`) rather than opening `ConfirmDialog`.
- **Feature-gated Settings sections**: `SettingsPage` only includes `skills`, `plugins`, `mcp`, `accounts`, `model-providers`, `chat-commands`, `session-import`, `knowledge`, `debug`, `run`, and `permissions` when core advertises the corresponding feature/settings in `system.hello` / initial state.
- **Real network for external installs**: Installing skills/plugins from GitHub or running `skills.search` hits remote GitHub/skills.sh endpoints; use local directory/git fixtures or assert form validation + list/settings rendering in offline sandboxes.
