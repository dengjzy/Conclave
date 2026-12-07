# Conclave vNext Minimalism & Refactor Roadmap

> Branch: `feat/vnext` (branched from `feat/refactor`)
> Design references: `microsoft/FreeHand` (minimal harness, human-only workbench), `penecho/penecho` (Lines, thin Markdown index, follow-not-copy, no project types), Codex Remote (location-transparent nodes).

---

## Core Thesis

Conclave is a **thin, location-transparent connector and workbench** for heterogeneous AI agents across local and remote nodes:

1. **Zero prompt interference**: Conclave sets entry boundaries (node, directory/worktree, permissions, user-chosen MCP/skills), surfaces honest telemetry (meter, diffs, approvals, PTY), and reads objective exits (git commits, files). It does not inject hidden planning/reporting prompts or workbench-management MCP tools.
2. **Agent-to-Agent native CLI**: Conclave itself is a CLI tool (`conclave agents / ls / ask / send / read / handoff / stop`) so any agent with a shell (Codex, FreeHand, Claude Code, Pi, OpenCode, Antigravity) can freely invoke or converse with any other agent across local and remote nodes without rigid DAG schemas.
3. **Location-transparent multi-node**: Local and paired remote Core nodes share one RPC routing surface (`conversations.*`, `terminals.*`, `files.*`, `git.*`, `projects.*`, `attachments.*`).
4. **Externalized business glue (`conclave-bridge`)**: Intake channels, vertical templates, and publishing/delivery ledgers move out of Conclave behind the thin Entry/Exit contract in [CONCLAVE-BRIDGE-SPEC.md](CONCLAVE-BRIDGE-SPEC.md).

---

## Phased Execution Plan

Every phase must keep `pnpm check` (`lint:arch` + `typecheck` + `test`) green and follow `AGENTS.md` rules.

### Phase 1: Agent-to-Agent CLI & Bridge Spec (Current)
- Define [CONCLAVE-BRIDGE-SPEC.md](CONCLAVE-BRIDGE-SPEC.md) and this roadmap.
- Implement `conclave` Agent-to-Agent CLI subcommands (`agents`, `ls`, `ask`, `send`, `read`, `handoff`, `stop`) backed by Conclave Core WebSocket RPC so Conclave can immediately invoke and coordinate agents (including dogfooding Codex/Pi/OpenCode during subsequent phases).
- Add unit tests and run live isolated sandbox verification.

### Phase 2: Location-Transparent Remote Node Free Sessions
- Route `files.resolve`, `files.read`, `files.list`, `files.write` through `CoreNodeFederation` when `conversationId` is a federated route or `nodeId` targets a remote Core node.
- Route `git.status`, `git.favorite`, `git.history`, `git.detail`, `git.containing`, `git.diff`, `git.compare`, `git.outgoing`, `git.commitMessage` through `CoreNodeFederation` for federated conversations.
- Route directory browsing (`projects.browse` / folder listing) and attachment upload across federated nodes so `ConversationDraft.tsx` drops all `!remote` special cases and lets users create/open directories directly on any remote node.
- Add SSH config discovery (`~/.ssh/config`) + one-step remote Core tunnel bootstrap.

### Phase 3: Line-Centric Minimal UI & Thin `line.md` Index
- Promote free Lines (conversations) to the primary surface with two light views: **Lines** (1–3 column cross-node split + bottom terminal drawer + right human-only inspector) and **Branch Map** (Git branch topology + Off-main).
- Maintain thin workspace `.conclave/lines/<slug>.md` + `works/<slug>/work-N.md` for low-token cross-agent handoff and one-click Review / Send Fixes.
- Upgrade `session-imports` into lightweight read-only external session following (`Follow, Not Copy`) with `heldElsewhere` safety.
- Add generic Entry (`POST /api/lines`) and Exit (`~/.conclave/exits.json` + `line.completed` webhook) endpoints.

### Phase 4: Safe Extraction of Heavy Workbench Modules to `conclave-bridge` (Wave 4B)
Following `AGENTS.md`'s *Removing a feature* checklist strictly (keeping SQLite schemas readable and handling wire compatibility cleanly):
- Extract `intake-sources` / `AssemblyHub` and `delivery-ledger` into the standalone `conclave-bridge` repo.
- Remove `SavedWorkbenchView`, `LaunchRecipe`, `mcp-workbench-view-tools`, `WorkspaceToolkits`, `WorkspaceStoryboard`, and heavy 9-pane `WorkspaceCanvas`.
- Retire `RunEngine` / `PeerBus` / `NodeMesh` exclusive-lease machinery in favor of `CoreNodeFederation` + free Agent-to-Agent CLI + optional file-based playbooks.
- Update `CORE_FEATURES`, Feature Map, `self:smoke`, and tests together.

Wave 4B keeps v19 retirement responses and historical SQLite migrations. Core runs only the lightweight node and space registries for topology; `conclave-bridge/` owns external intake and receipts. The [Line bridge](../.agents/skills/verify-conclave/features/15-line-bridge.md) and [Line workbench](../.agents/skills/verify-conclave/features/16-line-workbench.md) journeys verify the replacement paths.
