# Conclave Bridge

A standalone, zero-dependency Node.js process for managing a personal task board, getting external work into Conclave, and delivering completed Lines. The Bridge keeps its own SQLite ledger and imports nothing from Conclave Core.

> **Bridge boundary.** Conclave Core owns only the thin Entry, Context, and Exit interfaces and schemas. External connectors, relays, publishing workflows, and delivery ledgers belong in this process or a user bridge.

## Quickstart

Use Node.js 22.13 or newer. From a source checkout, build the browser client once. The server uses Node built-ins at runtime. Set a Bridge bearer token, configure a workspace root in `bridge.json`, and start the server. Installed packages expose both `conclave-bridge` and `ccb`.

```sh
pnpm --dir web-app install --frozen-lockfile
pnpm --dir web-app build
# Set CONCLAVE_BRIDGE_TOKEN. Set CONCLAVE_TOKEN when using an explicit Core URL.
node bin/conclave-bridge.mjs start --config bridge.json
curl -fsS http://127.0.0.1:43600/health
curl -fsS http://127.0.0.1:43600/hooks/intake/webhook \
  -H "Authorization: Bearer $CONCLAVE_BRIDGE_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"externalId":"demo:42","title":"Review reconnect behavior","body":"Check the logs after reconnecting."}'
```

The Bridge writes `.conclave/inbox/<slug>-<digest>.md` under the connector's workspace and calls `POST /api/lines`. The configured Conclave instance must implement the Entry contract (`docs/CONCLAVE-BRIDGE-SPEC.md` §2.1 in the parent repo). The Bridge and Core must see the same workspace and relative entry paths.

```sh
node bin/conclave-bridge.mjs intake --dir /path/to/workspace --title 'Review reconnect' \
  --external-id local:reconnect --body 'Check the worker logs.'
node bin/conclave-bridge.mjs receipts
node bin/conclave-bridge.mjs help
npm test
```

`intake` submits directly to Core, not to the Bridge HTTP server. It uses `--conclave-url`, `CONCLAVE_URL`, or `http://127.0.0.1:43551`, in that order, and reads `CONCLAVE_TOKEN` from the environment. All stateful commands default to `./.conclave-bridge/state.sqlite`; use `--state FILE` or `CONCLAVE_BRIDGE_STATE` to share the same ledger when running from different directories. Keep the state file private: it contains Exit payloads and command stdout.

## Personal task board

Open [the local board](http://127.0.0.1:43600/) and sign in with the Bridge token. Its session is scoped to the browser tab. `C` opens manual or Agent-assisted task creation. Use the board or list to filter tasks, edit routing and inspect Run history. Dispatch can select a model, effort, starting branch and isolated worktree.

The Bridge follows Core over WebSocket. A completed implementation turn moves the card into review and records the Line index, Git range and reported usage. Inbox can answer a pending request, start a separate review Line or send corrections to the implementation Line. Use J/K to select an event, E to archive, H to snooze, U to toggle read state and Z to undo within ten seconds. SSE carries updates to open tabs. The existing Exit hook also accepts explicit deliveries.

The CLI uses the same config and state files as the server:

```sh
node bin/conclave-bridge.mjs new-task --title 'Review reconnect' --dir /path/to/workspace --agent codex --node local --config bridge.json
node bin/conclave-bridge.mjs tasks --status backlog
node bin/conclave-bridge.mjs dispatch TASK_ID --config bridge.json
```

For catalog discovery, the Bridge queries the local Core's read-only `system.environment`. Tasks remain usable when discovery is unavailable. To customize the Line links, put the HTTP(S) `uiUrl` in `conclave.json` under `conclaveHome`. The Bridge uses `conclaveUrl` as the fallback.

If Core's inbox scanner imports an unsent draft before dispatch reaches the Entry endpoint, the card reports that draft's Line ID. Check the draft's routing and permissions in Conclave, send its first message, then retry dispatch to bind the existing Line.

## Verification from the parent checkout

```sh
pnpm build
pnpm --dir conclave-bridge/web-app build
node --test conclave-bridge/test/*.test.mjs
node --import tsx .agents/skills/verify-conclave/scripts/bridge-workbench.mjs /tmp/bridge-evidence /path/to/playwright-python
```

The journey creates an isolated Core, daemon, SQLite ledger and project Vault. Screenshots, the browser error ledger, SQLite/Git readbacks and individual journey results stay in the evidence directory.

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
      "webhookSecretEnv": "GITHUB_WEBHOOK_SECRET",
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

- `start` listens on `127.0.0.1:43600`. Use `--port` to change the port. `/health` and the static board assets are public on loopback. The workbench API requires the Bridge bearer token. Intake connectors use their configured credentials or inherit the Bridge token. Channel callbacks use provider verification. Exit and inspection use the Bridge token only. Use environment variables for tokens. For `start`, `CONCLAVE_BRIDGE_TOKEN`, `CONCLAVE_URL` and `CONCLAVE_TOKEN` are also fallbacks when the corresponding settings are omitted.
- `/hooks/intake/:source` accepts `{ "title": "…", "body": "…", "externalId": "…", "url": "…" }` or, with a GitHub connector, a bare Issue API object or an `issues` webhook envelope. Routing (`dir`, `nodeId`, `agent`, `autoStart`) comes from local config, never the HTTP body. Default `autoStart` is `false`; review untrusted Markdown before starting a Line. For GitHub deliveries, set the connector’s `webhookSecretEnv` to the environment variable holding the webhook secret. Bridge verifies `X-Hub-Signature-256` against the raw request body.
- RSS/Atom pollers can import `parseFeedItems` from `src/entry.mjs` and POST each item to a generic connector. It extracts RSS GUIDs, Atom IDs and absolute HTTP(S) links, falling back to a link or a content fingerprint if the ID is missing. It does not fetch feeds or schedule polling. Explicit IDs are globally unique within a Bridge ledger; namespace local ticket numbers or feed IDs before submitting them. GitHub issues are keyed by repository and issue number when available.
- Set `taskStatus` to `backlog` or `todo` on a webhook or GitHub connector to file events as board tasks for later dispatch. For an `rss` connector, send `{ "xml": "…" }` with the RSS or Atom document. Its default `taskStatus` is `backlog`. Repeated items resolve to the same task.
- Each enabled Autopilot runs in its selected mode when its five-field cron expression matches the Bridge process's local time. The fields are minute, hour, day of month, month, and day of week. They support `*`, steps, lists, and ranges. The task's scheduled minute is stored in SQLite so the same job runs once per minute across restarts. Set `enabled` to `false` to skip the schedule.
- `/hooks/conclave/exit` dispatches to all configured `exitTargets`. Each target ID must be stable across restarts. A webhook gets the original JSON and `Idempotency-Key`; a successful `Location` header is the receipt link, or the target URL if there is none. An outbound webhook can set its own `tokenEnv`. A command runs exactly the configured argv, inherits the Bridge environment, and receives the JSON on stdin; up to 64 KiB of stdout and the exit code are stored. Configure only trusted scripts. Outbound HTTP and commands have a 15-second timeout.
- Archive roots and workspace roots must be absolute. An archive only reads relative artifact paths under an allowed workspace, rejects traversal, symlinks and special files, and publishes `line-index.md` and/or `outputs/` under `<archive root>/<idempotency key>/`. The local archive and workspace paths must not be concurrently changed by untrusted users. Use a private archive root outside the output trees.
- `GET /api/intake` and `GET /api/receipts` list the most recent 100 rows. Intake returns `201` for a created Line and `200` for a completed duplicate. Either hook can return `202` when a matching attempt is pending, or `502` for a failed attempt. Exit receipts record each target separately, with `result_json` for details.

The ledger reserves an intake ID or Exit key **before** doing external work, so concurrent arrivals and restarts cannot automatically repeat side effects. Exit keys use the destination commit when present or the event's stable timestamp otherwise. Preserve that timestamp on retransmission. If a process stops mid-attempt, its row can remain `pending`. Failed or pending attempts are not replayed automatically: reconcile the ledger against Core or the destination before attempting delivery again.

## Projects and execution

Open a parent task's DAG to apply a template, add dependencies and move nodes. Children in the same stage may run together. The Bridge includes the upstream Line index in the downstream prompt. Node-local paths in a prompt or in `referencePaths` resolve on the executing node. Mount project directories, Vaults and referenced artifacts at the same absolute paths when sharing files between hosts. `maxConcurrentNodes` limits concurrency. Approve upstream results or release a manual Gate to advance the graph. Selective rework resets the specified upstream node and its descendants. Council supports relay and one to three debate rounds, and saves each speaker's completed Line before continuing.

Project documents live in `~/.conclave-bridge/vaults/` by default. Configure `vaultDir` for another base or `vaultRoots` for approved project directories. Vault includes memory, project understanding, topics and task notes. Accepted work can start a distillation Run. The Vault page uses the token from `vaultMemoryTokenEnv` and the current document revision to update memory. Stats groups show first-pass rate, median duration, measured token usage, attributed cost, saved context and ratings. Missing measurements display as unknown.

Manual fresh resume opens a clean Line with the project notes and thin index. Automatic switching is off by default. When enabled it checks feedback, send-fixes and rework boundaries using the provider’s reported context. The default threshold is 512,000 tokens. Model overrides and a fraction of the reported window are configurable.

## Recurring jobs and channels

Autopilot imports configured jobs into SQLite. The automation page can create, run, disable and edit recurring jobs. A job can create a board task or open a standalone Line, and can read a Markdown runbook under its configured work area. Three consecutive failures disable a job by default and add an Inbox alert. Project-level external tracking imports new Core-discovered CLI sessions and deduplicates them by node, Agent and native session ID.

Configure each channel under `channels.<id>` in `bridge.json` with its `kind`, `projectDir` and destination `chatId`. Telegram uses `kind: "telegram"`, `botTokenEnv` and `secretEnv`. Feishu uses `kind: "feishu"`, `appId`, `appSecretEnv` and `secretEnv`. Set `encryptKeyEnv` for encrypted Feishu events. POST provider events to `/hooks/channels/:id`. Each inbound text message creates one task per provider event ID. The outbound endpoint is `POST /api/channels/:id/send` with a JSON `text` field. GitHub issue intake supports native HMAC-SHA256 signatures.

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
