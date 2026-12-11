# Conclave Bridge Specification (`conclave-bridge`)

> Status: Entry and Exit implemented (`feat/vnext`)
> Purpose: Decouple all external intake sources, business-specific views, and multi-channel delivery/publishing from Conclave Core.

---

## 1. Boundary Principle

Conclave and `conclave-bridge` run as separate processes and can ship independently.

| Layer | Responsibility | Characteristics |
| --- | --- | --- |
| **Conclave Core** | Line and conversation state, multi-node routing, Git and worktrees, workspace files and diffs, and Agent-to-Agent CLI (`conclave ask/send/handoff/read`). The daemon owns agent processes and PTYs. | Stable, minimal, model-agnostic, zero business-domain coupling, zero extra prompt injection. |
| **`conclave-bridge`** | Everything external and domain-specific: GitHub/GitLab/Jira/RSS/Webhook/Feishu/Slack intake, triage & deduplication, publishing & PR creation, social-media / storyboard pipelines, idempotent delivery ledgers, and custom receipts. | Fast-moving, modular, user-hackable (TS/Python scripts or n8n/Windmill). |

> **Bridge boundary.** Conclave Core owns only the thin Entry, Context, and Exit interfaces and schemas. Entry uses `POST /api/lines`, `lines.create`, or `.conclave/inbox/*.md`. Context uses `lines.index` and `.conclave/lines/*.md`. `lines.exits` lists configured actions, and `lines.runExit` sends the Exit payload through the selected webhook or argv command. External connectors, relays, publishing workflows, and delivery ledgers live in `conclave-bridge` or user bridges.

---

## 2. Entry Contract (`conclave-bridge` → Conclave)

External sources enter Conclave as plain workspace artifacts plus a lightweight Line creation call. Conclave does not parse GitHub/Jira/RSS schemas.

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

Core advertises `line-bridge-options` for optional `model`, `effort`, `worktree`, `branch`, `referencePaths`, and `peerCliEnabled`. Branches use `HEAD` or a full `refs/heads/…` or `refs/remotes/…` ref. Paths refer to the execution node. A remote worktree also requires `conversation-worktrees`.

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

Every active Line maintains a compact human- and agent-readable index file (inspired by PenEcho Lines & FreeHand's self-managed file context):

```text
<workspace>/.conclave/
├── lines/<slug>.md            # Thin index: Asks + short Work summaries + links (~1/10 raw size)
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
      "id": "bridge-create-pr",
      "label": "Create PR via Bridge",
      "kind": "webhook",
      "url": "http://127.0.0.1:43600/hooks/conclave/pr"
    },
    {
      "id": "notify-feishu",
      "label": "Sync Summary to Feishu",
      "kind": "command",
      "command": ["node", "/Users/me/conclave-bridge/scripts/sync-feishu.mjs"]
    }
  ]
}
```

Conclave passes the JSON payload above via HTTP POST (for `webhook`) or stdin (for `command`, argv-only, never through a shell) and displays the exit code / link returned by the bridge.

---

## 5. Module Extraction Map (Conclave → `conclave-bridge`)

Historical modules retired from Conclave Core in Wave 4B (their SQLite migrations are retained):

| Current Conclave Module(s) | Destination | Notes |
| --- | --- | --- |
| `intake-sources.ts`, `assembly-intake`, `POST /api/intake/:id`, `AssemblyHub.tsx` | `conclave-bridge` (Intake adapters) | Replace inside Conclave with generic Entry contract. |
| `delivery-ledger.ts`, `MatterDeliveryPanel.tsx`, `DeliveryView.tsx` | `conclave-bridge` (Delivery & receipts) | Replace inside Conclave with generic Exit webhook/command hooks. |
| `saved-workbench-views.ts`, `SavedWorkbench.tsx`, `WorkbenchViewEditor.tsx`, `mcp-workbench-view-tools.ts`, `LaunchRecipe` | Retire / `conclave-bridge` UI if needed | Removes 4 workbench-view MCP tools from agent context. |
| `workspace-toolkits.ts`, `WorkspaceToolkits.tsx`, `WorkspaceStoryboard.tsx` | Retire / `conclave-bridge` plugins | Vertical domain UI does not belong in Core. |
| `WorkspaceCanvas.tsx` (9-kind pane tree), `WorkspacePeerRoom.tsx` | Simplify to lightweight Split + Inspector | Replace heavy tiled pane tree with 1–3 column conversation split + human-only inspector. |
| `run-engine.ts`, `node-mesh.ts` (exclusive leases/fencing), `peer-bus.ts` | Replace with free `conclave` Agent-to-Agent CLI + optional Playbooks | Keep `CoreNodeFederation` as the single unified multi-node transport. |

`delivery-ledger-schema.ts` defines the historical SQLite migration. Core preserves old delivery records when reopening a database or checking whether a workbench space can be deleted. Legacy delivery RPCs return a retirement error.
