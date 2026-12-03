---
name: verify-conclave
description: End-to-end runtime verification of Conclave using an isolated daemon + core sandbox, headless Playwright Chromium, F5 persistence checks, and SQLite/Git/Daemon readback.
---

# Verify Conclave

End-to-end runtime verification skill for Conclave (`daemon` + `core` + built `web` UI). Every run operates inside an isolated `/tmp/conclave-sandbox-<uuid>` scratch environment with its own `CONCLAVE_HOME`, `127.0.0.1` port, git `sample-repo`, and evidence directory so real user state (`~/.conclave`) and parallel verifiers never collide.

Read [features/README.md](features/README.md) and the specific Feature Map card(s) under `features/` before writing Playwright selectors or assertions.

## Launch

Precondition: `packages/web/dist/index.html` and `packages/dsh-runtime/dist/runtime.tgz` must already exist (`pnpm build` once before running verifiers; `sandbox.mjs` intentionally refuses to run `pnpm build` so parallel verifiers never race).

The sandbox uses the runtime daemon resolver. Set `CONCLAVE_REQUIRE_RUST=1` to require the Rust build, or `CONCLAVE_DAEMON_BACKEND=typescript CONCLAVE_IO_BACKEND=typescript` to exercise the source fallbacks.

Start an isolated sandbox (add `--fake-agents` when the scenario needs a deterministic `claude` CLI on `PATH` and an isolated `CLAUDE_CONFIG_DIR`):

```bash
node .agents/skills/verify-conclave/scripts/sandbox.mjs start --out /tmp/conclave-evidence-run
```

`start` creates:
- `<evidence-dir>/daemon.log` and `<evidence-dir>/core.log`
- `<evidence-dir>/sandbox.json` with the isolated home, listener endpoints, process IDs, `daemonBackend` and `nativeIo`
- `<scratchDir>/home` (`CONCLAVE_HOME`) and `<scratchDir>/sample-repo` (initialized git repo on `main` with `README.md`, `index.js`, and `.conclave/project.json` running `node -e "console.log('METRIC_SCORE=100')"`)

## Doctor

Immediately verify sandbox health before driving the browser:

```bash
node .agents/skills/verify-conclave/scripts/sandbox.mjs doctor --sandbox /tmp/conclave-evidence-run/sandbox.json
```

`doctor` verifies:
1. `daemonPid` and `corePid` are alive (`kill -0`).
2. The daemon endpoint answers `info` with the expected process ID. The doctor records the actual daemon features.
3. `GET http://127.0.0.1:<port>/conclave` returns HTTP `200` containing `#root`.
4. WebSocket `system.hello` matches `PROTOCOL_VERSION` (`packages/protocol/src/rpc.ts`), includes the required baseline features and advertises `rust-daemon` and `native-io` according to the sandbox backend selection.

Exit code `0` means healthy; non-zero fails fast with diagnostic JSON.

## Drive

Run the browser journeys with local Playwright Chromium. Each starts and stops its own sandbox and records browser errors from before initial navigation. The workflow journey exercises both spaces, context forms, Peer Bus, Gate approvals and SQLite/Git/daemon readback. The shell journey checks desktop and mobile navigation, split chats and the node run queue. The saved-workbench journey checks configurable renderers, channel plans, MCP coauthoring and the waiting workspace across desktop, mobile and reload.

```bash
/usr/bin/python3 .agents/skills/verify-conclave/scripts/workflow-web.py --out /tmp/conclave-web-evidence
/usr/bin/python3 .agents/skills/verify-conclave/scripts/workspace-shell.py --out /tmp/conclave-shell-evidence
/usr/bin/python3 .agents/skills/verify-conclave/scripts/saved-workbench-web.py --out /tmp/conclave-saved-views
```

The Wave W3 journey covers workspace panes, peer routing, passing checks, external tools and delivery receipts, followed by assembly navigation and retention. It records RPC errors in addition to browser errors.

```bash
CONCLAVE_REQUIRE_RUST=1 /usr/bin/python3 .agents/skills/verify-conclave/scripts/wave-w3.py --out /tmp/conclave-w3-acceptance
```

On a new profile the global Overview opens in the default space. The locale follows the browser and the saved language preference.

## Core federation

Run the [two-node journey](features/10-core-node-federation.md) against the same build. Each command creates a primary and a secondary sandbox with separate Core, daemon, profile and database directories. The fake Pi CLI reaches a local OpenAI-compatible fixture and the browser pairs the nodes through the built client.

```bash
node --import tsx .agents/skills/verify-conclave/scripts/federation-rpc.mjs /tmp/conclave-federation-rpc
node --import tsx .agents/skills/verify-conclave/scripts/federation-web.mjs /tmp/conclave-federation-web /usr/bin/python3
```

The RPC driver kills each sandbox Core in turn and restarts it with the sandbox descriptor. `resume-core --sandbox <evidence-dir>/sandbox.json` expects an existing daemon and a Core port that refuses connections. Both journeys clean up the two sandboxes and keep their evidence. The browser records only the primary WebSocket port and rejects frames that return the pairing token.

## Evidence

Every verification run must collect and validate all 4 evidence layers in `<evidence-dir>`:
1. **UI assertions & screenshots**: Visible DOM state after driving the feature, saved as `<evidence-dir>/*.png`.
2. **Console = 0**: Zero `console.error`, zero uncaught `pageerror`, and zero failed HTTP/static requests during initial load, interaction, and reload.
3. **F5 reload persistence**: `page.reload()` confirms state written to SQLite (`conclave.db`), JSON stores (`project-trust.json`), or browser `localStorage` (`conclave.preferences`) survives a full reload.
4. **SQLite / Git / Daemon readback**: Inspect `<evidence-dir>/db-and-git-snapshot.json` (generated by `stop`), `<evidence-dir>/core.log`, and `<evidence-dir>/daemon.log` to verify backend persistence (e.g., rows in `workbench_spaces_v2`, `matters`, `work_runs`, `step_runs`, `artifacts`, `conversations`, `gitWorktrees.list`, `daemonSessions.sessions`).

## Cleanup

Always stop the sandbox cleanly when done:

```bash
node .agents/skills/verify-conclave/scripts/sandbox.mjs stop --sandbox /tmp/conclave-evidence-run/sandbox.json
```

`stop` does three things in safe order:
1. Queries `daemon-v3.sock` `list` for live daemon sessions, stops ONLY `corePid` then `daemonPid` (`SIGTERM`, then `SIGKILL` after 3s — never `killall`/`pkill`), letting SQLite WAL flush cleanly.
2. Snapshots all SQLite tables from `<home>/conclave.db` and `git -C <sampleRepo> worktree list` into `<evidence-dir>/db-and-git-snapshot.json`.
3. Deletes `<scratchDir>` (`/tmp/conclave-sandbox-<uuid>`) while preserving `<evidence-dir>` intact (logs, `sandbox.json`, `db-and-git-snapshot.json`, screenshots).

After inspecting evidence, remove temporary `<evidence-dir>` under `/tmp` if no longer needed and ensure `git status --short` in the repository shows zero untracked temp artifacts.

## Helpers

- **`--fake-agents` mode**: Pass `--fake-agents` to `sandbox.mjs start` to prepend `<scratchDir>/bin` (containing a fake `claude` CLI responding to `--version` and NDJSON `stream-json` turns) to `PATH` and isolate `CLAUDE_CONFIG_DIR` inside `<scratchDir>/claude-config`.
- **Quota fixture**: With `--fixture-quota --fake-agents`, the sandbox core loads deterministic external quota and reset-announcement responses. The browser exercises the usual RPC, usage service and forecast computation.
- **Direct RPC checks alongside Playwright**: `sandbox.json` exposes `wsUrl` (`ws://127.0.0.1:<port>/?token=<token>`) and `sampleRepo` so test drivers can seed or cross-check state over JSON-RPC 2.0 (`system.hello`, `matters.list`, `runs.steps`, `workbenchesV2.list`, `worktrees.list`).
- **Forcing English UI in Playwright**: Add `page.add_init_script("localStorage.setItem('conclave.preferences', JSON.stringify({ language: 'en' }))")` before `page.goto(sandbox["url"])` when verifying English copy instead of the default `zh-CN` copy.
- **Feature Map Index**: See [features/README.md](features/README.md) for the full source-to-card mapping and exact per-feature selectors and gotchas.
