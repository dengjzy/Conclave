# 06 · Overview, Setup & Self-Bootstrap Verification

切换到插件模板后，从侧栏打开按状态组织的研发首页或按最近更新组织的编辑首页。共用统计视图可从首页切换。[场景界面验收](08-workbench-presentation.md)

Covers `OverviewView` KPIs & Statistics pane, `SetupGuide` / `GuideView`, and verifying that the legacy `evolution` UI/service stays removed while standard Task + Contract + Flow self-checks remain intact.

Primary sources: `packages/web/src/components/OverviewView.tsx`, `packages/web/src/components/OverviewEntry.tsx`, `packages/web/src/components/GuideView.tsx`, `packages/web/src/components/SetupGuide.tsx`, `packages/web/src/components/StatusBar.tsx`, `packages/web/src/setup-controller.ts`, `packages/web/src/components/TaskBoard.tsx`.

## Expected Behavior

1. **Overview Pane (`OverviewView` / `OverviewEntry`)**: Sidebar entry displays live attention counts (active tasks/conversations needing attention); clicking opens the overview summary dashboard showing workload counts, provider quota bars (`StatusBar` / usage), and attention filters.
2. **Setup Guide (`GuideView` / `SetupGuide`)**: Accessible via StatusBar/guide control; guides first-run agent CLI detection without crashing even when optional CLIs are absent.
3. **No Dedicated RSI Channel Tab (`TaskBoard`)**: The Agenda channel bar renders `全部`, `本地事项`, configured remote channels (`GitHub`, `GitLab`, `Jira`), and `归档与月报` — there is **no** `"自我迭代"` / `"Self-evolution"` tab, and `system.hello` features omit `'evolution'`. Self-improvement runs as regular tasks against `.conclave/project.json` + `pnpm self:smoke` + `pnpm self:tests`.

## Browser Journey Steps

- **Selectors & actions**:
  - Overview button: `.sidebar` overview entry (`OverviewEntry`), panel container `.overview-view` / `.overview`
  - Agenda channel bar: `nav.agenda-channel-bar button.agenda-channel-tab`
- **Assertions & persistence checks**:
  1. Open Overview, verify counts match seeded tasks/conversations (`tasks.list`), return cleanly to Agenda/Conversations.
  2. Switch to `"事项"` (`Agenda`) in the default space and confirm `nav.agenda-channel-bar` renders cleanly and contains NO `"自我迭代"` / `"Self-evolution"` button.
  3. Trigger `GuideView`, reload page (`F5`), and verify clean re-render with zero console/page errors.
  4. Verify `system.hello` excludes `'evolution'` and calling `evolution.status` over RPC rejects with `evolution-unavailable`.

## Gotchas

- **Overview metrics reflect active space**: Overview counts may scope to the active workbench space; test overview on the default space or match against the active space's tasks.
- **No `EvolutionDialog` or `CONCLAVE_SELF_EVOLVE`**: `EvolutionService` and `EvolutionDialog` have been removed in favor of standard `Task + Contract + Flow` execution against Conclave's own `.conclave/project.json`.
