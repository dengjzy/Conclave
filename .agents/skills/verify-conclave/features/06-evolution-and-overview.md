# 06 · Self-Evolution & Overview

Covers Self-Evolution friction backlog management (`EvolutionPanel` / `EvolutionDialog`), `OverviewView` KPIs & Statistics pane, and `SetupGuide` / `GuideView`.

Primary sources: `packages/web/src/components/EvolutionDialog.tsx`, `packages/web/src/components/OverviewView.tsx`, `packages/web/src/components/OverviewEntry.tsx`, `packages/web/src/components/GuideView.tsx`, `packages/web/src/components/SetupGuide.tsx`, `packages/web/src/components/StatusBar.tsx`, `packages/web/src/setup-controller.ts`, `packages/core/src/evolution-service.ts`.

## Sub-features

1. **Self-Evolution Workbench (`EvolutionPanel` / `EvolutionDialog`)**: Lists staging branch (`self/evolve`) and base commit, active generation banner, backlog of `FrictionItem`s (`evolution.addFriction`, `evolution.updateFriction` between `open`/`done`/`dropped`, `evolution.removeFriction`), recent generations history, and generation trigger (`evolution.trigger`).
2. **Overview (`OverviewView`)**: Default workspace landing screen with `现在` (`now`) and `统计` (`stats` → `DashboardPanel`) panes, 4 interactive KPI filter cards (`等我`, `在跑`, `接下来`, `未读`), left/right action & progress panels (`needsMe`, `unread`, `inProgress`, `upNext` timeline), and empty-state `ResumablePanel`.
3. **First-Run Setup Guide (`SetupGuide`) & User Guide (`GuideView`)**: Step-by-step onboarding banner (`waiting` → `agent` → `sessions` → `sources` → `done`) with pause/resume from StatusBar Help menu (`帮助 → 检查使用环境`), plus bundled Markdown user guide (`GuideView`) with `回到总览`.

## How to get to it (user POV)

1. **OverviewView**: Opens by default on launch (`overviewOpen: true`), or click `"总览"` (`"Overview"`) at the top of the left sidebar (`button.overview-entry`). Toggle `"现在"` / `"统计"` in the header segmented control.
2. **SetupGuide**: Auto-appears at the bottom on first launch (`setup.status === 'new'`) when no tasks or conversations exist; dismiss via `"退出引导"` or `×`, and reopen anytime via StatusBar `"帮助"` (`button.statusbar-help`) → `"检查使用环境"`.
3. **Self-Evolution (`EvolutionPanel`)**: Switch to `"事项"` (`Agenda`) in the sidebar (keeping the default `"通用工作台"` space active), then click the `"自我迭代"` (`"Self-evolution"`) channel tab in `nav.agenda-channel-bar`.

## Driving it with Playwright + Sandbox

- **Selectors**:
  - Overview sidebar entry: `page.locator("button.overview-entry")`
  - Overview page: `page.locator("section.overview-page")`
  - Overview pane toggle (`现在` / `统计`): `page.locator("section.overview-page [role='radiogroup'] button")` (or `"现在"` / `"统计"`)
  - Overview KPIs: `page.locator("div.overview-kpis button.overview-kpi")` (`"等我"`, `"在跑"`, `"接下来"`, `"未读"`)
  - SetupGuide banner: `page.locator("aside.setup-guide")` -> dismiss `page.locator("aside.setup-guide button.setup-guide-dismiss")` or `"退出引导"`
  - StatusBar Help menu: `page.locator("button.statusbar-help")` -> menuitem `"使用指南"` / `"检查使用环境"` / `"支持与反馈"`
  - GuideView: `page.locator("section.guide-page")` -> `page.get_by_role("button", name="回到总览")`
  - Agenda Evolution tab: `page.locator("nav.agenda-channel-bar button.agenda-channel-tab", has_text="自我迭代")`
  - Evolution workbench: `page.locator(".evolution-workbench")`
    - Toggle form button: `page.get_by_role("button", name="记录改进项")`
    - Form fields (inside `form.evolution-form`): `page.get_by_label("问题简述")`, `page.get_by_label("复现步骤或命令")`, `page.get_by_label("验收预期")`, `page.get_by_label("涉及路径（可选，逗号分隔）")`
    - Save friction submit: `page.get_by_role("button", name="保存改进项")`
    - Item actions (inside `li.evolution-item`): `"标为完成"`, `"忽略"`, `"重新打开"`, `"删除"`
- **Verification flow & evidence**:
  1. On initial load, verify `section.overview-page` renders `"总览"`, KPI cards (`等我`/`在跑`/`接下来`/`未读`), and `SetupGuide` (dismiss and re-open via `"帮助" → "检查使用环境"`, verify `"统计"` pane loads `DashboardPanel`).
  2. Navigate to `"事项"` → `"自我迭代"` tab, click `"记录改进项"`, submit a friction item (`summary`, `repro`, `expect`, `paths`), verify `li.evolution-item[data-status='open']` renders.
  3. Toggle status `"标为完成"` -> `"重新打开"` -> `"忽略"`, reload (`F5`) and return to `"自我迭代"` -> confirm status persists in `<CONCLAVE_HOME>/self/friction.json`! Then test `"删除"` on a second item so CRUD is fully verified.

## Gotchas

- **Requires `CONCLAVE_SELF_EVOLVE=1` & default space**: `core` only registers `EvolutionService` (and includes `'evolution'` in `system.hello` features) when `CONCLAVE_SELF_EVOLVE === '1'` (`sandbox.mjs` sets this automatically). In the UI, `TaskBoard` only renders the `"自我迭代"` tab when active space is `'default'`.
- **Do NOT click `"触发迭代"` (`evolution.trigger`) casually**: `EvolutionService.trigger()` checks `git status --porcelain` on `process.cwd()` (`evolution-service.ts:214`), creates a `self:` task + `self/evolve` branch, and starts an autonomous flow on the repository checkout. Verify friction CRUD (`addFriction` / `updateFriction` / `removeFriction`), which writes only to `<CONCLAVE_HOME>/self/friction.json`.
- **Friction IDs derive from summary slug**: `addFriction` deduplicates by slugified `summary` (`evolution-service.ts:111`) and rejects duplicate open/doing summaries with `friction-already-exists`. Use distinct summaries across test items.
- **`EvolutionDialog` vs inline `EvolutionPanel`**: `EvolutionPanel` is directly embedded inside the `"自我迭代"` tab on `TaskBoard`; `EvolutionDialog` wraps the same `EvolutionPanel` in a modal when `evolutionOpen` store state is set.
- **`SetupGuide` overlaps bottom controls**: Dismiss `aside.setup-guide` early so it does not intercept clicks near the bottom `StatusBar`.
