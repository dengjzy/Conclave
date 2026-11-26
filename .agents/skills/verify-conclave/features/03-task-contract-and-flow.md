# 03 · Task Contract & Flow

Covers linking a git project (`ProjectPicker` / `FolderBrowserModal`), `.conclave/project.json` configuration and trust gate (`ProjectTrustDialog`), `TaskContractPanel` verification checks and metric ratchet, and `FlowPanel` autonomous execution trajectory.

Primary sources: `packages/web/src/components/ProjectPicker.tsx`, `packages/web/src/components/FolderBrowserModal.tsx`, `packages/web/src/components/ProjectConfigDialog.tsx`, `packages/web/src/components/ProjectTrustDialog.tsx`, `packages/web/src/components/TaskContractPanel.tsx`, `packages/web/src/components/FlowPanel.tsx`, `packages/core/src/project-config.ts`, `packages/core/src/task-contract-store.ts`, `packages/core/src/flow-store.ts`, `packages/core/src/flow-service.ts`, `packages/core/src/outbox-store.ts`, `packages/core/src/outbox-worker.ts`, `packages/core/src/git-checkpoint.ts`, `packages/core/src/checkpoint-store.ts`.

## Sub-features

1. **Project Linking (`ProjectPicker` & `FolderBrowserModal`)**: Attach up to `MAX_TASK_REPOS` projects to a space, `NewTaskDialog`, or `TaskDetail` via recent list, direct absolute path form (`PathForm`), or web directory tree browser (`FolderBrowserModal`, `fs.listDirectories`), plus right-click to promote primary project.
2. **Project Configuration & Trust Gate (`ProjectConfigDialog` & `ProjectTrustDialog`)**: Reads/writes `<repo>/.conclave/project.json` (`copy`, `setup`, `check`), supports auto-suggestion (`projects.suggestConfig`), and hashes `{ setup, check }` via SHA-256 into `<CONCLAVE_HOME>/project-trust.json`, prompting `ProjectTrustDialog` whenever an untrusted or modified command is about to execute.
3. **Task Contract (`TaskContractPanel`)**: Enables `TaskContract` (`tasks.setContract`), auto-detects checks from `.conclave/project.json` or `projects.suggestConfig`, configures multiple check commands, `maxAttempts`, `risk` (`low`/`medium`/`high`), `autonomy` (`auto`/`confirm`/`human-only`), optional `ratchet` (`METRIC_SCORE` `maximize`/`minimize` + optional target), and human checklist items; runs checks on demand (`tasks.check`) when a task conversation exists.
4. **Autonomous Flow (`FlowPanel`)**: Starts `flows.start`, tracks trajectory nodes (`plan` → `implement` → `verify` → `gate`), displays `bestScore`, attempts list with `metricScore` & `failureKind`, worktree diff summary (`FlowWorktree`), replan/report disclosures, `waiting_environment` supply card (`flows.supplyEnvironment`), and `resume` / `cancel` (`flows.control`).

## How to get to it (user POV)

1. Open `NewTaskDialog` (`Alt+N`) or an existing task's `TaskDetail`.
2. Under **项目** (`ProjectPicker`), click `"＋ 添加项目"` / `"未选项目"` (`button.chip-add-button`), enter `<sampleRepo>` in the `"项目路径"` (`"Project path"`) input, and click `"添加"` (`"Add"`), or open `"📁 浏览文件夹目录树 (网页弹窗)"` to browse directories.
3. In `TaskDetail`, scroll to **自测与验收门禁** (`section.contract-panel`):
   - Click `"启用自测门禁"` (`"Enable self-test gate"`) to load/create the contract (if `<sampleRepo>/.conclave/project.json` has `check`, it auto-detects `node -e "console.log('METRIC_SCORE=100')"`).
   - Expand `"高级验收选项（风险 / 指标棘轮 / 人工核对）"` to configure risk, autonomy, `指标棘轮 (METRIC_SCORE)`, and human checklist items.
   - Click `"保存门禁"` (`tasks.setContract`), or click `"保存并启动自动开发 + 自测修复"` (`flows.start`).
4. If `.conclave/project.json` is not yet trusted, `ProjectTrustDialog` pops up showing `setup` / `check` commands — click `"允许并继续"` (`"Allow and continue"`).
5. Once started, `FlowPanel` (`section.flow-panel`) appears inline inside `TaskDetail` showing node states, attempts, and controls.

## Driving it with Playwright + Sandbox

- **Selectors**:
  - `ProjectPicker` add chip: `page.get_by_role("button", name="＋ 添加项目")` (or `"无项目"` in compact mode; note `TaskDetail` has multiple `button.chip-add-button` chips including `"＋ 添加依赖"` and `"＋ 添加图片"`, so always scope by button text)
  - `ProjectPicker` manual path form (in popover): `page.get_by_label("项目路径")` (EN: `"Project path"`), submit `page.get_by_role("button", name="添加")`
  - `FolderBrowserModal`: `page.locator("dialog.folder-browser-modal")` -> `"选择当前目录"`
  - `ProjectTrustDialog`: `page.locator("dialog.project-trust-dialog")` -> `page.get_by_role("button", name="允许并继续")`
  - `TaskContractPanel`: `page.locator("section.contract-panel")`
    - Enable button: `page.get_by_role("button", name="启用自测门禁")`
    - Goal input: `page.get_by_placeholder("一句话交付定义（留空则沿用任务标题与说明）")`
    - Check repo select: `page.get_by_test_id("contract-check-repo")`
    - Check command input: `page.get_by_placeholder("例如：pnpm typecheck && pnpm test")`
    - Add check button: `page.get_by_role("button", name="＋ 添加测试命令")`
    - Auto-detect link: `page.get_by_role("button", name="自动识别项目测试命令")`
    - Advanced toggle: `page.locator("section.contract-panel details.contract-advanced summary")`
    - Ratchet switch: `page.locator("section.contract-panel details.contract-advanced input[role='switch']")`
    - Ratchet direction select: `page.get_by_test_id("contract-ratchet-direction")`
    - Ratchet target input: `page.get_by_placeholder("目标阈值（可选，留空跑满轮数取最优）")`
    - Save button: `page.get_by_role("button", name="保存门禁")`
    - Save & Start Flow button: `page.get_by_role("button", name="保存并启动自动开发 + 自测修复")`
  - `FlowPanel`: `page.locator("section.flow-panel")`, trajectory `page.locator("ol.flow-trajectory")`, stop button `page.get_by_role("button", name="停止")`
- **Verification flow & evidence**:
  1. Create a task linked to `sandbox["sampleRepo"]` (with `autoRun` off so we inspect the contract editor first; note `NewTaskDialog` pre-fills `.new-task-verify-row input` from `.conclave/project.json` and auto-saves a `TaskContract` unless cleared).
  2. Click `"启用自测门禁"` (or inspect the pre-filled contract if `.conclave/project.json` auto-saved one) -> verify `.conclave/project.json`'s `check` command (`node -e "console.log('METRIC_SCORE=100')"`) auto-populates and saves, or customize goal + enable `ratchet` (`maximize`, target `100`) and click `"保存门禁"`.
  3. Reload (`F5`) on the task detail URL/state or re-open the task -> verify `TaskContractPanel` still shows the saved goal, check command, and ratchet settings.
  4. Verify `database.tables.task_contracts.rows` (and `database.tables.task_repos.rows` + `database.tables.flows.rows` if flow was started) in `db-and-git-snapshot.json`.

## Gotchas

- **`"立即运行自测"` (`Run checks now`) visibility**: `TaskContractPanel.tsx:343` renders `"立即运行自测"` ONLY when `task.conversationId` is truthy (i.e., after the task has started/opened a conversation). Before starting, only `"保存门禁"` and `"保存并启动自动开发 + 自测修复"` appear.
- **Avoid native OS folder picker in Playwright**: Inside `ProjectPicker`'s popover, clicking `"🖥️ 打开本地文件夹 (系统窗口)"` invokes `system.pickFolder` (`zenity`/`osascript`) which blocks headless runs; always use `"项目路径"` (`PathForm`) or `"📁 浏览文件夹目录树 (网页弹窗)"` (`FolderBrowserModal`).
- **Trust hash invalidation**: Trust is keyed by `sha256(JSON.stringify({ setup: config.setup ?? null, check: config.check ?? null }))` in `<CONCLAVE_HOME>/project-trust.json`. Editing `.conclave/project.json` triggers `ProjectTrustDialog` on the next `flows.start` / `tasks.check` / worktree setup.
- **Flow execution requires an agent CLI**: `flows.start` provisions a worktree and launches the task's agent CLI. If testing full flow execution rather than contract persistence alone, start the sandbox with `--fake-agents` (or ensure a ready agent CLI exists).
