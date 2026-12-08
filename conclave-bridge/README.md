# Conclave Bridge

A standalone, zero-dependency Node.js process for getting external work into Conclave and delivering completed Lines. The Bridge keeps its own SQLite ledger and imports nothing from Conclave Core.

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

## Configuration

Example `bridge.json` (replace the paths and endpoints, and set the named environment variables):

```json
{
  "tokenEnv": "CONCLAVE_BRIDGE_TOKEN",
  "conclaveUrl": "http://127.0.0.1:43551",
  "conclaveTokenEnv": "CONCLAVE_TOKEN",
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
  "exitTargets": [
    { "id": "notify", "kind": "webhook", "url": "https://notify.example.com/conclave" },
    { "id": "report", "kind": "command", "argv": ["node", "/path/to/report.mjs"] },
    { "id": "archive", "kind": "archive", "root": "/path/to/private/archive" }
  ]
}
```

- `start` listens on `127.0.0.1:43600` unless overridden with `--host` or `--port`. Keep it on loopback or put it behind an HTTPS reverse proxy. `/health` is public; all data endpoints require a bearer token. Missing tokens never grant access. Connectors inherit the Bridge token unless they have their own. Exit and inspection use the Bridge token only. Use environment variables rather than putting tokens in tracked files. For `start`, `CONCLAVE_BRIDGE_TOKEN`, `CONCLAVE_URL` and `CONCLAVE_TOKEN` are also fallbacks when the corresponding settings are omitted.
- `/hooks/intake/:source` accepts `{ "title": "…", "body": "…", "externalId": "…", "url": "…" }` or, with a GitHub connector, a bare Issue API object or an `issues` webhook envelope. Routing (`dir`, `nodeId`, `agent`, `autoStart`) comes from local config, never the HTTP body. Default `autoStart` is `false`; review untrusted Markdown before starting a Line. For native GitHub webhooks, use a trusted relay that verifies the GitHub webhook signature and sends the Bridge bearer token; GitHub does not send this custom bearer token directly.
- RSS/Atom pollers can import `parseFeedItems` from `src/entry.mjs` and POST each item to a generic connector. It extracts RSS GUIDs, Atom IDs and absolute HTTP(S) links, falling back to a link or a content fingerprint if the ID is missing. It does not fetch feeds or schedule polling. Explicit IDs are globally unique within a Bridge ledger; namespace local ticket numbers or feed IDs before submitting them. GitHub issues are keyed by repository and issue number when available.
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
