# Follow-up Task: Workbench Plugin System Optimization

Status: **Deferred / Planned** (do not modify workbench plugin runtime code in this pass; pick up as a standalone `Task + Acceptance Contract + Flow`).

## Background

Conclave's workbench plugin system already validates manifests and templates across [`packages/protocol/src/workbench.ts`](../packages/protocol/src/workbench.ts), [`packages/core/src/plugin-package.ts`](../packages/core/src/plugin-package.ts), [`packages/core/src/workbench-store.ts`](../packages/core/src/workbench-store.ts), [`packages/core/src/source-service.ts`](../packages/core/src/source-service.ts), and [`packages/web/src/components/TaskDetail.tsx`](../packages/web/src/components/TaskDetail.tsx), while storing `publications` in [`packages/core/src/task-store.ts`](../packages/core/src/task-store.ts) and reading them in [`packages/core/src/monthly-digest.ts`](../packages/core/src/monthly-digest.ts). However, five closed-loop capabilities are currently incomplete or unoptimized.

## Scope & Optimization Items

1. **Inject `contributes.workbench.skillPaths` into agent prompts / skills runtime**
   - Currently `plugin-package.ts` validates `manifest.contributes.workbench?.skillPaths`, and `workbench.ts` carries `skillPaths`, but active tasks inside that space/template do not automatically mount or inject those skill files into Agent runs.
   - Expected: When launching a task/conversation in a workbench space whose template defines `skillPaths`, resolve paths within the plugin directory boundary and inject/register them for the Agent run.

2. **Add `publishers` / `publications` UI in `TaskDetail.tsx`**
   - `task-store.ts` persists `tasks.publications` and `monthly-digest.ts` aggregates `task.publications`, while `WorkbenchTemplate` defines `publishers`.
   - Expected: In `TaskDetail.tsx`, allow viewing, adding, editing, and removing `publications` entries constrained by the active space template's `publishers` (URL, status, metrics/notes), persisted over existing `tasks.update` RPC and reflected in monthly digest output.

3. **Decouple custom `urlMatchers` resolution from source plugin `entry`**
   - Currently pure `contributes.workbench` plugins (without a source-provider `entry` worker) can contribute `urlMatchers` read by `source-service.ts`, `TaskQuickAdd.tsx`, and `AgendaSourceChannel.tsx`, but cannot perform custom metadata extraction/fetch on matched URLs.
   - Expected: Allow declarative HTTP/JSON or optional lightweight extractor hooks on workbench templates (or clean fallback fetch rules) without requiring a full source-provider `entry` process.

4. **Pool or reuse long-lived `PluginProcess` instances**
   - Currently `packages/core/src/plugin-process.ts` spawns a short-lived child process per operation.
   - Expected: Keep per-call timeout/cancellation and failure isolation while reusing warm worker processes across frequent inbox polls or URL resolution calls, with clean shutdown on plugin reload/exit.

5. **Enhance `workflows` presets & MCP tool / skill alignment**
   - Currently `template.workflows` in `TaskDetail.tsx` only inserts static prompt strings.
   - Expected: Support optional structured workflow metadata (e.g., suggested `skillPaths`, preferred MCP servers / contract check templates) while keeping static prompt presets backward-compatible.

## Acceptance Checks (when picked up)

- `pnpm check` (`lint:arch`, `typecheck`, full `vitest run`)
- `pnpm build`
- `pnpm self:smoke`
- New unit + integration tests covering `skillPaths` boundary & prompt injection, `publications` persistence & digest round-trip, `urlMatchers` resolution without source `entry`, and `PluginProcess` reuse + crash recovery
- `verify-conclave` Playwright end-to-end verification in two workbench spaces (`default` + custom space)
