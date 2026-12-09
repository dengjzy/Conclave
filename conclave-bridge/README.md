# Conclave Bridge

A standalone, zero-dependency Node.js process for managing a personal task board, getting external work into Conclave, and delivering completed Lines. The Bridge keeps its own SQLite ledger and imports nothing from Conclave Core.

> **Bridge boundary.** Conclave Core owns only the thin Entry, Context, and Exit interfaces and schemas. External connectors, relays, publishing workflows, and delivery ledgers belong in this process or a user bridge.

## Quickstart

Use Node.js 22.13 or newer (`node:sqlite` may emit an experimental warning). No install or build is required. From this directory, create a `bridge.json` using the example below, point it at an existing workspace, and run:

```sh
# Set CONCLAVE_BRIDGE_TOKEN and CONCLAVE_TOKEN in your environment first.
node bin/conclave-bridge.mjs start --config bridge.json
curl -fsS http://127.0.0.1:43600/health
curl -fsS http://127.0.0.1:43600/hooks/intake/webhook \
  -H "Authorization: Bearer $CONCLAVE_BRIDGE_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"externalId":"demo:42","title":"Review reconnect behavior","body":"Check the logs after reconnecting."}'
```

The Bridge writes `.conclave/inbox/<slug>-<digest>.md` under the connector's workspace and calls `POST /api/lines`. The configured Conclave instance must implement the Entry contract (`docs/CONCLAVE-BRIDGE-SPEC.md` §2.1 in the parent repo). The mock HTTP server in the tests implements it if developing against a Core version that does not yet expose this endpoint. The Bridge and Core must see the same workspace and relative entry paths.

```sh
node bin/conclave-bridge.mjs intake --dir /path/to/workspace --title 'Review reconnect' \
  --external-id local:reconnect --body 'Check the worker logs.'
node bin/conclave-bridge.mjs receipts
node bin/conclave-bridge.mjs help
npm test
```

`intake` submits directly to Core, not to the Bridge HTTP server. It uses `--conclave-url`, `CONCLAVE_URL`, or `http://127.0.0.1:43551`, in that order, and reads `CONCLAVE_TOKEN` from the environment. All stateful commands default to `./.conclave-bridge/state.sqlite`; use `--state FILE` or `CONCLAVE_BRIDGE_STATE` to share the same ledger when running from different directories. Keep the state file private: it contains Exit payloads and command stdout.

## Personal task board

Open [the local board](http://127.0.0.1:43600/) and enter the Bridge token. The browser keeps it for the tab's session. Add the project's absolute directory to `workspaceRoots` before creating a task, and use `派活` to send it to Conclave. Dispatch writes `.conclave/inbox/task-<id>.md` under the project and binds the new Line ID to the card. Repeating dispatch returns the same Line ID.

Configure a Conclave Exit action below. Its callback moves the card to `In Review` and records the destination commit and Line index. From `待我处理`, approve the result or send a note to the same Line. Sending feedback requires the local `conclave` executable on `PATH` and uses the `conclaveHome` directory in `bridge.json`, which defaults to `~/.conclave`.

The CLI uses the same config and state files as the server:

```sh
node bin/conclave-bridge.mjs new-task --title 'Review reconnect' --dir /path/to/workspace --agent codex --node local --config bridge.json
node bin/conclave-bridge.mjs tasks --status backlog
node bin/conclave-bridge.mjs dispatch TASK_ID --config bridge.json
```

For catalog discovery, the Bridge queries the local Core's read-only `system.environment`. Tasks remain usable when discovery is unavailable. To customize the Line links, put the HTTP(S) `uiUrl` in `conclave.json` under `conclaveHome`. The Bridge uses `conclaveUrl` as the fallback.

If Core's inbox scanner imports an unsent draft before dispatch reaches the Entry endpoint, the card reports that draft's Line ID. Check the draft's routing and permissions in Conclave, send its first message, then retry dispatch to bind the existing Line.

The browser verification driver uses a running Conclave sandbox started with `--fake-agents` by the parent repository's `verify-conclave` skill. Start a Bridge using that sandbox's home, Core URL, and sample repository, and make the local `conclave` executable available on the Bridge's `PATH`. With Python Playwright and Chromium available, run the browser journey from this directory:

```sh
python test/board-web.py --sandbox /tmp/board-evidence/sandbox.json \
  --bridge-url http://127.0.0.1:43600 --out /tmp/board-evidence/browser
```

The driver uses `CONCLAVE_BRIDGE_TOKEN`, dispatches to the sandbox Agent, posts the Exit webhook, and records the reload, feedback, and approval results with screenshots.

## Configuration

Example `bridge.json` (replace the paths and endpoints, and set the named environment variables):

```json
{
  "tokenEnv": "CONCLAVE_BRIDGE_TOKEN",
  "conclaveUrl": "http://127.0.0.1:43551",
  "conclaveTokenEnv": "CONCLAVE_TOKEN",
  "conclaveHome": "/path/to/conclave/home",
  "connectors": {
    "webhook": {
      "kind": "webhook",
      "dir": "/path/to/workspace",
      "nodeId": "local",
      "agent": "codex"
    },
    "github": {
      "kind": "github",
      "tokenEnv": "GITHUB_INTAKE_TOKEN",
      "dir": "/path/to/workspace",
      "autoStart": false
    }
  },
  "workspaceRoots": ["/path/to/workspace"],
  "autopilots": [
    {
      "id": "daily-review",
      "cron": "0 9 * * *",
      "title": "Daily review",
      "prompt": "Review the previous day's changes and summarize follow-up work.",
      "projectDir": "/path/to/workspace",
      "nodeId": "local",
      "agent": "codex",
      "enabled": true
    }
  ],
  "exitTargets": [
    { "id": "notify", "kind": "webhook", "url": "https://notify.example.com/conclave" },
    { "id": "report", "kind": "command", "argv": ["node", "/path/to/report.mjs"] },
    { "id": "archive", "kind": "archive", "root": "/path/to/private/archive" }
  ]
}
```

- `start` listens on `127.0.0.1:43600`. Use `--port` to change the port. `/health` and the static board assets are public on loopback. All data endpoints require a bearer token. Connectors inherit the Bridge token unless they have their own. Exit and inspection use the Bridge token only. Use environment variables for tokens. For `start`, `CONCLAVE_BRIDGE_TOKEN`, `CONCLAVE_URL` and `CONCLAVE_TOKEN` are also fallbacks when the corresponding settings are omitted.
- `/hooks/intake/:source` accepts `{ "title": "…", "body": "…", "externalId": "…", "url": "…" }` or, with a GitHub connector, a bare Issue API object or an `issues` webhook envelope. Routing (`dir`, `nodeId`, `agent`, `autoStart`) comes from local config, never the HTTP body. Default `autoStart` is `false`; review untrusted Markdown before starting a Line. For native GitHub webhooks, use a trusted relay that verifies the GitHub webhook signature and sends the Bridge bearer token; GitHub does not send this custom bearer token directly.
- RSS/Atom pollers can import `parseFeedItems` from `src/entry.mjs` and POST each item to a generic connector. It extracts RSS GUIDs, Atom IDs and absolute HTTP(S) links, falling back to a link or a content fingerprint if the ID is missing. It does not fetch feeds or schedule polling. Explicit IDs are globally unique within a Bridge ledger; namespace local ticket numbers or feed IDs before submitting them. GitHub issues are keyed by repository and issue number when available.
- Set `taskStatus` to `backlog` or `todo` on a webhook or GitHub connector to file events as board tasks for later dispatch. For an `rss` connector, send `{ "xml": "…" }` with the RSS or Atom document. Its default `taskStatus` is `backlog`. Repeated items resolve to the same task.
- Each enabled Autopilot creates and dispatches a task when its five-field cron expression matches the Bridge process's local time. The fields are minute, hour, day of month, month, and day of week. They support `*`, steps, lists, and ranges. The task's scheduled minute is stored in SQLite so the same job runs once per minute across restarts. Set `enabled` to `false` to skip the schedule.
- `/hooks/conclave/exit` dispatches to all configured `exitTargets`. Each target ID must be stable across restarts. A webhook gets the original JSON and `Idempotency-Key`; a successful `Location` header is the receipt link, or the target URL if there is none. An outbound webhook can set its own `tokenEnv`. A command runs exactly the configured argv, inherits the Bridge environment, and receives the JSON on stdin; up to 64 KiB of stdout and the exit code are stored. Configure only trusted scripts. Outbound HTTP and commands have a 15-second timeout.
- Archive roots and workspace roots must be absolute. An archive only reads relative artifact paths under an allowed workspace, rejects traversal, symlinks and special files, and publishes `line-index.md` and/or `outputs/` under `<archive root>/<idempotency key>/`. The local archive and workspace paths must not be concurrently changed by untrusted users. Use a private archive root outside the output trees.
- `GET /api/intake` and `GET /api/receipts` list the most recent 100 rows. Intake returns `201` for a created Line and `200` for a completed duplicate. Either hook can return `202` when a matching attempt is pending, or `502` for a failed attempt. Exit receipts record each target separately, with `result_json` for details.

The ledger reserves an intake ID or Exit key **before** doing external work, so concurrent arrivals and restarts cannot automatically repeat side effects. Exit keys use the destination commit when present or the event's stable timestamp otherwise. Preserve that timestamp on retransmission. If a process stops mid-attempt, its row can remain `pending`. Failed or pending attempts are not replayed automatically: reconcile the ledger against Core or the destination before attempting delivery again.

## Wiring Conclave Exit actions

For a Conclave version that implements `~/.conclave/exits.json` (§4.2 of the spec), configure a command action using the Bridge's stdin relay. Set `CONCLAVE_BRIDGE_TOKEN` in the environment of the process launching the action, to the same value the Bridge uses:

```json
{
  "actions": [
    {
      "id": "deliver-via-bridge",
      "label": "Deliver via Bridge",
      "kind": "command",
      "command": ["node", "/path/to/conclave-bridge/bin/conclave-bridge.mjs", "exit"]
    }
  ]
}
```

The relay POSTs to `http://127.0.0.1:43600/hooks/conclave/exit` by default. Add `"--bridge-url", "http://127.0.0.1:43601"` to the argv to change the base URL. If your Core can attach an `Authorization: Bearer …` header to a webhook action, it can POST directly to the same endpoint instead. The payload must use `line.completed` or `line.exit`, with a `lineId` and either `location.commits.to` or a stable `timestamp`.

## Split into a separate repository

Once the directory is committed, run from the Conclave repository root:

```sh
git subtree split --prefix=conclave-bridge -b conclave-bridge-standalone
git push <new-repo-remote> conclave-bridge-standalone:main
```

The split branch has its own package manifest, license, executable, documentation and tests at the root. It does not depend on the Conclave workspace, lockfile or build.
