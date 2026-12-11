# Conclave Bridge Specification (`conclave-bridge`)

Core protocol 19 exposes Lines, routing and reported usage. The standalone Bridge owns project workflows and their persistence.

---

## 1. Boundary Principle

Conclave and `conclave-bridge` run as separate processes and can ship independently.

| Layer | Responsibility | Characteristics |
| --- | --- | --- |
| **Conclave Core** | Line and conversation state, multi-node routing, Git and worktrees, workspace files and diffs, and Agent-to-Agent CLI (`conclave ask/send/handoff/read`). The daemon owns agent processes and PTYs. | Consumers negotiate capabilities through `system.hello`. |
| **`conclave-bridge`** | Tasks, Runs, approvals, review, DAGs, Councils, project knowledge, recurring jobs and channel delivery. | Node.js 22, SQLite and a separately built React client. |

> **Bridge boundary.** Conclave Core owns only the thin Entry, Context, and Exit interfaces and schemas. Entry uses `POST /api/lines`, `lines.create`, or `.conclave/inbox/*.md`. Context uses `lines.index` and `.conclave/lines/*.md`. `lines.exits` lists configured actions, and `lines.runExit` sends the Exit payload through the selected webhook or argv command. External connectors, relays, publishing workflows, and delivery ledgers live in `conclave-bridge` or user bridges.

---

## 2. Entry Contract (`conclave-bridge` → Conclave)

Bridge sends a prompt or workspace Markdown path to the Line entry point.

### 2.1 HTTP / RPC Entry (`POST /api/lines` or RPC `lines.create`)

```json
{
  "nodeId": "local",
  "dir": "/abs/path/to/workspace",
  "title": "Fix #142: reconnect drops tail output",
  "entryFile": ".conclave/inbox/gh-142.md",
  "origin": {
    "source": "bridge://github/owner/repo#142",
    "externalId": "github:owner/repo#142",
    "url": "https://github.com/owner/repo/issues/142"
  },
  "agent": "codex",
  "permissionMode": "ask",
  "autoStart": false
}
```

- When `autoStart` is `false` (default), Conclave creates a ready-to-edit draft / unsent Line pointing at `entryFile` so the human chooses the agent, node, or prompt edits before spending tokens.
- When `autoStart` is `true`, Conclave creates the Line and dispatches the first turn with only the file reference (no hidden wrapper prompts).
- Idempotency: `origin.externalId` (optional) prevents duplicate Line creation on repeated bridge deliveries.

Core advertises `line-bridge-options` for optional `model`, `effort`, `worktree`, `branch`, `referencePaths`, and `peerCliEnabled`. Branches use `HEAD` or a full `refs/heads/…` or `refs/remotes/…` ref. Paths refer to the execution node. A remote worktree also requires `conversation-worktrees`. Before dispatch, operators map the same absolute project path to the intended checkout on every participating host. Core does not compare repository identities across nodes. Review and DAG prompts include the thin index. Reading Git objects, linked outputs and Vault files requires those files on the executing node.

### 2.2 File-Drop Entry (`.conclave/inbox/*.md`)

For zero-API local scripts, dropping a Markdown file with optional YAML front matter into `<workspace>/.conclave/inbox/` registers a pending Line in Conclave:

```markdown
---
title: Fix reconnect tail loss
origin: bridge://github/owner/repo#142
agent: codex
---

Issue details and links to local attachments live here.
```

---

## 3. Thin Context Layout (Shared Workspace Artifact)

Core writes the Line index and linked Work records under the execution workspace.

```text
<workspace>/.conclave/
├── lines/<slug>.md            # Thin index: Asks + short Work summaries + links
├── works/<slug>/work-N.md     # Full Work record: final reply, git from..to commits, changed files
└── outputs/<slug>/            # Optional deliverables produced for downstream bridges
```

- Switching agents or handing off across nodes passes only the thin `lines/<slug>.md` path; the receiving agent decides whether to open `works/<slug>/work-N.md` or run `git diff`.
- Conclave Core SQLite remains an operational index (routing, active sessions, UI state), never a lock-in vault.

---

With `line-bridge-options`, `lines.index` includes optional `usage`. `inputTokens`, `outputTokens`, `totalTokens`, and `turns` aggregate recorded turns. `contextUsedTokens` and `contextWindowTokens` come from the latest stage’s driver and each may be `null`.

## 4. Exit Contract (Conclave → `conclave-bridge`)

Conclave produces objective workspace state and emits a thin completion payload. It never executes platform-specific publishing logic itself.

### 4.1 Event / Webhook Payload (`line.completed` / `line.exit`)

```json
{
  "event": "line.completed",
  "timestamp": 1796650000000,
  "lineId": "uuid",
  "origin": {
    "source": "bridge://github/owner/repo#142",
    "externalId": "github:owner/repo#142",
    "url": "https://github.com/owner/repo/issues/142"
  },
  "location": {
    "nodeId": "local",
    "dir": "/abs/path/to/workspace",
    "branch": "feat/reconnect-tail",
    "commits": {
      "from": "8b3aebf",
      "to": "a91c402",
      "count": 3
    }
  },
  "artifacts": {
    "lineIndex": ".conclave/lines/fix-142.md",
    "outputsDir": ".conclave/outputs/fix-142"
  }
}
```

### 4.2 User-Defined Exit Actions (`~/.conclave/exits.json`)

Users (or `conclave-bridge`) declare custom one-click exit triggers shown in the inspector's **Entry/Exit** tab:

```json
{
  "actions": [
    {
      "id": "deliver-via-bridge",
      "label": "Deliver to Bridge",
      "kind": "webhook",
      "url": "http://127.0.0.1:43600/hooks/conclave/exit",
      "tokenEnv": "CONCLAVE_BRIDGE_TOKEN"
    },
    {
      "id": "bridge-command",
      "label": "Deliver using the Bridge CLI",
      "kind": "command",
      "command": ["node", "/path/to/conclave-bridge/bin/conclave-bridge.mjs", "exit"]
    }
  ]
}
```

Conclave passes the JSON payload above via HTTP POST (for `webhook`) or stdin (for `command`, argv-only, never through a shell) and displays the exit code / link returned by the bridge.

---

## 5. Bridge workbench

Bridge authenticates to the Core WebSocket, reconciles known Runs on reconnect, and reads completed turns through `lines.index`. A task can have multiple implementation and review Lines. Responding to an Inbox request calls `conversations.respond` with the stored Line and request ID. The browser subscribes to Bridge at `GET /api/events` using its Bridge bearer token.

A parent task owns its child DAG. Explicit edges and ordered stages constrain dispatch. A manual Gate waits for a user. An auto Gate can dispatch once all direct predecessors are done and capacity is available. Rework invalidates the selected upstream node and its descendants. A Council checkpoints completed speakers in SQLite.

Project Vaults live outside the code checkout. At a feedback boundary, automatic fresh resume uses only the provider-reported context on the previous Line. The default is off. With automatic switching enabled the default threshold is 512,000 tokens. Missing context suppresses automatic switching. Stats group recorded runs by node, Agent, model and role.

The standalone server exposes project, task, inbox, DAG, Vault, stats and Autopilot resources below `/api`. Bridge migrates its own `state.sqlite` using `PRAGMA user_version`. Historical task Line IDs become implementation Runs. These tables and the authenticated browser event stream belong to Bridge.

Bridge imports configured Autopilots into SQLite and runs recurring jobs there. Core retains one-time schedules and quota-limit recovery. A project can opt into polling Core’s `sessionImports.list` and register newly discovered external sessions. GitHub issue intake verifies the raw webhook body. Feishu and Telegram adapters accept inbound messages and send outbound text through the Bridge channel API.
