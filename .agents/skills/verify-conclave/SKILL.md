---
name: verify-conclave
description: End-to-end runtime verification of Conclave using an isolated daemon + core sandbox, headless Playwright Chromium, F5 persistence checks, and SQLite/Git/Daemon readback.
---

# Verify Conclave

End-to-end runtime verification skill for Conclave (`daemon` + `core` + built `web` UI). Every run operates inside an isolated `/tmp/conclave-sandbox-<uuid>` scratch environment with its own `CONCLAVE_HOME`, `127.0.0.1` port, git `sample-repo`, and evidence directory so real user state (`~/.conclave`) and parallel verifiers never collide.

Read [features/README.md](features/README.md) and the specific Feature Map card(s) under `features/` before writing Playwright selectors or assertions.

## Launch

Precondition: `packages/web/dist/index.html` and `packages/dsh-runtime/dist/runtime.tgz` must already exist (`pnpm build` once before running verifiers; `sandbox.mjs` intentionally refuses to run `pnpm build` so parallel verifiers never race).

Start an isolated sandbox (add `--fake-agents` when the scenario needs a deterministic `claude` CLI on `PATH` and an isolated `CLAUDE_CONFIG_DIR`):

```bash
node .agents/skills/verify-conclave/scripts/sandbox.mjs start --out /tmp/conclave-evidence-run
```

`start` creates:
- `<evidence-dir>/daemon.log` and `<evidence-dir>/core.log`
- `<evidence-dir>/sandbox.json` with `{ scratchDir, home, sampleRepo, port, token, url, wsUrl, daemonSocket, daemonPid, corePid, fakeAgents, repoRoot, startedAt }`
- `<scratchDir>/home` (`CONCLAVE_HOME`) and `<scratchDir>/sample-repo` (initialized git repo on `main` with `README.md`, `index.js`, and `.conclave/project.json` running `node -e "console.log('METRIC_SCORE=100')"`)

## Doctor

Immediately verify sandbox health before driving the browser:

```bash
node .agents/skills/verify-conclave/scripts/sandbox.mjs doctor --sandbox /tmp/conclave-evidence-run/sandbox.json
```

`doctor` verifies:
1. `daemonPid` and `corePid` are alive (`kill -0`).
2. `daemon-v3.sock` accepts connections and responds to DaemonProtocol `info`.
3. `GET http://127.0.0.1:<port>/conclave` returns HTTP `200` containing `#root`.
4. WebSocket `system.hello` matches `PROTOCOL_VERSION` (`packages/protocol/src/rpc.ts`) and includes required features `flows`, `task-contracts`, and `evolution`.

Exit code `0` means healthy; non-zero fails fast with diagnostic JSON.

## Drive

Drive the built Web UI with `python3` and `playwright.sync_api` headless Chromium. Always attach console/pageerror listeners before navigating, and dismiss the first-run `SetupGuide` banner if testing lower-viewport controls.

Default UI locale on a fresh `localStorage` is `zh-CN` (`packages/web/src/preferences.ts`). To test in English (`en`), seed `localStorage` via `page.add_init_script(...)` or switch language in Settings → Appearance. Default landing view is `OverviewView` (`overviewOpen: true` in `packages/web/src/core-store.ts`).

Skeleton Playwright driver:

```python
import json, pathlib, sys
from playwright.sync_api import sync_playwright

evidence_dir = pathlib.Path(sys.argv[1])
sandbox = json.loads((evidence_dir / "sandbox.json").read_text())

console_errors = []
page_errors = []
failed_requests = []

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    page = context.new_page()

    page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
    page.on("pageerror", lambda err: page_errors.append(str(err)))
    page.on("requestfailed", lambda req: failed_requests.append(f"{req.method} {req.url}: {req.failure}"))

    page.goto(sandbox["url"], wait_until="networkidle")
    page.locator(".app").wait_for(state="visible", timeout=15000)

    # Dismiss first-run SetupGuide if present
    dismiss = page.locator("aside.setup-guide button.setup-guide-dismiss")
    if dismiss.count() > 0 and dismiss.first.is_visible():
        dismiss.first.click()

    # ... Feature-specific interactions & assertions ...

    # F5 reload persistence check
    page.reload(wait_until="networkidle")
    page.locator(".app").wait_for(state="visible", timeout=15000)
    # ... Re-assert persisted UI state ...

    page.screenshot(path=str(evidence_dir / "final.png"), full_page=True)
    browser.close()

assert not console_errors, f"Console errors: {console_errors}"
assert not page_errors, f"Page errors: {page_errors}"
assert not failed_requests, f"Failed requests: {failed_requests}"
```

## Evidence

Every verification run must collect and validate all 4 evidence layers in `<evidence-dir>`:
1. **UI assertions & screenshots**: Visible DOM state after driving the feature, saved as `<evidence-dir>/*.png`.
2. **Console = 0**: Zero `console.error`, zero uncaught `pageerror`, and zero failed HTTP/static requests during initial load, interaction, and reload.
3. **F5 reload persistence**: `page.reload()` confirms state written to SQLite (`conclave.db`), JSON stores (`self/friction.json`, `project-trust.json`), or browser `localStorage` (`conclave.preferences`) survives a full reload.
4. **SQLite / Git / Daemon readback**: Inspect `<evidence-dir>/db-and-git-snapshot.json` (generated by `stop`), `<evidence-dir>/core.log`, and `<evidence-dir>/daemon.log` to verify backend persistence (e.g., rows in `workbench_spaces`, `tasks`, `task_contracts`, `flows`, `terminals`, `routines`, `gitWorktrees.list`, `daemonSessions.sessions`).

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
- **Direct RPC checks alongside Playwright**: `sandbox.json` exposes `wsUrl` (`ws://127.0.0.1:<port>/?token=<token>`) and `sampleRepo` so test drivers can seed or cross-check state over JSON-RPC 2.0 (`system.hello`, `tasks.list`, `tasks.contract`, `flows.list`, `workbenches.list`, `worktrees.list`, `evolution.status`).
- **Forcing English UI in Playwright**: Add `page.add_init_script("localStorage.setItem('conclave.preferences', JSON.stringify({ language: 'en' }))")` before `page.goto(sandbox["url"])` when verifying English copy instead of the default `zh-CN` copy.
- **Feature Map Index**: See [features/README.md](features/README.md) for the full source-to-card mapping and exact per-feature selectors and gotchas.
