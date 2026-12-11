<div align="center">

# Conclave

**Minimalist Multi-Agent Connector for Lines, Federated Nodes, and Agent-to-Agent Collaboration**

Claude Code · Codex · Freehand · Antigravity · Pi · OpenCode · Cursor · DeepSeek Harness · ZCode · Kimi · Gemini · Grok · omp

Entry / Context / Exit · Lines & Thin Index · Git Graph · Location-Transparent Nodes · Agent-to-Agent CLI · Decoupled Bridge

![Version](https://img.shields.io/badge/version-0.2.0-blue)
![Platform](https://img.shields.io/badge/platform-Linux%20%C2%B7%20macOS%20%C2%B7%20Windows-green)
![Agents](https://img.shields.io/badge/agents-13%20supported-8A2BE2)
![Architecture](https://img.shields.io/badge/architecture-Rust%20Daemon%20%2B%20Core%20%2B%20Web-orange)

[简体中文](README.md) · [Philosophy](#design-philosophy) · [Capabilities](#core-capabilities) · [Agent-to-Agent CLI](#agent-to-agent-cli) · [Bridge](#decoupled-bridge-conclave-bridge) · [Supported Agents](#supported-agents) · [Quick Start](#quick-start)

</div>

---

## Design Philosophy

As models and native coding agents keep getting stronger, a connector/orchestrator should not stuff hidden prompts into agents or trap users inside rigid boards and hardcoded workflows. Conclave follows four minimalist principles:

1. **Supply Context, Define Entry & Exit, Leave Decisions to the Model and Human** (inspired by [FreeHand](https://github.com/microsoft/FreeHand))  
   Zero hidden prompt scaffolding and zero mandatory state-machine bureaucracy. Conclave hands clean workspace, branch, and conversation context to each native CLI, accepts structured external work at the Entry boundary, and dispatches finished results through explicit Exits.
2. **Lines & Thin Index Instead of Heavy Project Management** (inspired by [PenEcho](https://github.com/penecho/penecho))  
   No project templates or mandatory ticket types—every task starts directly as a **Line**. Each Line automatically maintains a lightweight `.conclave/lines/<slug>.md` index with per-turn Work summaries, paired with **Git Graph** and a **Sessions outside Git** area for non-code research and discussion.
3. **Location-Transparent Multi-Node Execution**  
   Whether an agent runs locally or on a federated remote Core node, browsing and creating directories, editing files, `@` mentions, image uploads, Git diffs, and branch checks work consistently.
4. **Task Workflows & External Integrations Live Outside Core in `conclave-bridge`**  
   The personal task board, attention-first Inbox, DAG & Council orchestration, standalone Markdown Docs Vault, recurring Autopilots, and Feishu / Telegram / GitHub / RSS channels stay out of Core inside the independent [`conclave-bridge/`](conclave-bridge/README.md) process, speaking a thin contract ([`docs/CONCLAVE-BRIDGE-SPEC.md`](docs/CONCLAVE-BRIDGE-SPEC.md)).

---

## Core Capabilities

- **Sessions & Git Graph**: Group sessions by run status, project, or node, and filter by status. Switch between **Sessions**, **Git Graph**, and **Nodes** from the top bar. Git Graph shows repository commits and associated sessions, with an option to filter to commits with sessions.
- **Seamless Cross-Agent Handoff & Fork**: Switch any active Line to another installed agent—or another node—preserving history and workspace continuity. Fork from any completed turn to explore parallel approaches.
- **Child Lines**: The sidebar rolls up parent and child status. Open a child from the delegated tasks card in the parent chat. When there are multiple children, switch between them in one click from the icon rail.
- **Thin Index & Entry/Exit Inspector**: Inspect `.conclave/lines/<slug>.md` (with Work count and token estimate) alongside the **Entry/Exit** tab showing external `origin` metadata and one-click triggers for `~/.conclave/exits.json`.
- **Location-Transparent Remote Nodes**: Connect federated Core nodes to browse/create remote directories, attach images, inspect remote Git branches/diffs, and start or hand off agents remotely.
- **Persistent Daemon & Native CLI Reuse**: Runs your locally installed and authenticated Agent CLIs directly with their existing credentials. Agent processes and PTYs are hosted by the independent Rust daemon (with TypeScript fallback), so closing or reloading a browser tab never stops a running agent.
- **Built-in Terminal, Editor, Quota & Schedules**: Toggle terminal drawers, file/diff editors, and port forwarding on demand; track account quotas, reset windows, and scheduled sends from the status bar.

---

## Agent-to-Agent CLI

Conclave works both as a human Web workbench and as a unified CLI (`./bin/conclave.mjs`) for agents and scripts:

```bash
# Discover detected agents (add --all-nodes to include online federated Core nodes) and active Lines
node ./bin/conclave.mjs agents --all-nodes
node ./bin/conclave.mjs ls

# Start a Line and wait for its turn (--progress emits stderr heartbeats; add --node for remote nodes)
node ./bin/conclave.mjs ask --agent codex --dir /path/to/repo --progress -- "Audit auth regressions and suggest a fix"

# Asynchronous launch, wait, follow-up, cross-agent handoff, read history, or stop
node ./bin/conclave.mjs ask --agent freehand --dir /path/to/repo --no-wait -- "Map out the changed modules"
node ./bin/conclave.mjs wait <conversationId> --progress
node ./bin/conclave.mjs send <conversationId> -- "Add unit tests for the edge cases"
node ./bin/conclave.mjs handoff <conversationId> --to codex -- "Review the latest changes"
node ./bin/conclave.mjs read <conversationId> --limit 10
node ./bin/conclave.mjs stop <conversationId>
```

### Agent Peer CLI (Default-On + Multi-Node Target Menu + Origin Links)

Ordinary human-created Lines enable Agent Peer CLI **by default**: Core installs an atomic `conclave` launcher under `CONCLAVE_HOME/bin`, appends it to the end of `PATH`, and passes `CONCLAVE_HOME`, `CONCLAVE_CONVERSATION_ID`, and `CONCLAVE_BIN` without injecting hidden system prompts. External bridge/webhook entries and peer-spawned child Lines default to off to guard against untrusted crossover and runaway recursion, and can be enabled anytime.

Click **Agent peer CLI** in a Line header to toggle interop, switch between **All available** and a custom allowlist spanning local and online federated Core node agents, or restart an idle session so changes take effect immediately. Child Lines created via `conclave ask` automatically record `conclave://line` origin provenance and display clickable caller links in the header and Entry/Exit inspector.

---

## Decoupled Bridge: `conclave-bridge`

Task tracking, multi-step orchestration, project knowledge, and external channels live in the standalone [`conclave-bridge/`](conclave-bridge/README.md) process (zero-dependency Node.js ≥ 22.13 + built-in `node:sqlite` server hosting a separately built React Web workbench; installed packages expose both `conclave-bridge` and `ccb`):

- **Task Board & 1:N Runs**: Light-first UI with dark theme toggle and collapsible 56px icon rail. Each task tracks multiple implementation, review, and distillation Runs with per-dispatch node / Agent / model / branch / isolated worktree routing, Agent-assisted task creation, automatic transition into review over Core's WebSocket, cross-Agent review, and direct fixes back to the originating Line.
- **Inbox & Live Approval Bar**: Aggregates pending approvals, questions, manual Gates, failed runs, and tripped Autopilots. Approve or retry directly from the top bar without leaving the board, or triage in the split-pane Inbox with `J/K` navigation, `E` archive, `H` snooze, `U` read toggle, and `Z` undo.
- **DAG & Council Orchestration**: Open any parent task in the draggable DAG canvas for explicit edges, parallel stages, manual/auto Gates, reusable templates, selective upstream rework (preserving completed sibling branches), and checkpointed multi-Agent Relay/Debate Councils.
- **Standalone Docs Vault, Fresh Resume & Stats**: Project knowledge (`MEMORY.md`, `understanding.md`, `topics/*.md`) lives outside code checkouts (default `~/.conclave-bridge/vaults/`) with one-click distillation on accepted work. Manual fresh resume starts a clean Line from the thin index using provider-reported context usage (automatic switching is off by default; 512K configurable threshold when enabled). Stats summarize first-pass rate, latency, cost, and saved context by node, Agent, model, and role.
- **Autopilot v2, External CLI Tracking & Channels**: SQLite-backed cron jobs (`create_task` or `run_only`, Markdown runbooks, consecutive-failure circuit breaker), per-project external CLI session tracking, GitHub HMAC-verified webhooks, Feishu and Telegram adapters, generic webhooks, RSS/Atom intake, and idempotent Exit delivery & archiving.

```bash
# Build and start Bridge from a source checkout (default http://127.0.0.1:43600/)
pnpm --dir conclave-bridge/web-app install --frozen-lockfile
pnpm --dir conclave-bridge/web-app build
node ./conclave-bridge/bin/conclave-bridge.mjs start --config bridge.json
```

See [`docs/CONCLAVE-BRIDGE-SPEC.md`](docs/CONCLAVE-BRIDGE-SPEC.md) for the contract and [`conclave-bridge/README.md`](conclave-bridge/README.md) for configuration, CLI, and verification.

---

## Architecture

![Conclave & conclave-bridge Architecture](docs/assets/conclave-architecture.svg)

- **Thin bridge contract**: Core communicates with standalone `conclave-bridge` through `POST /api/lines` (with optional `model`, `effort`, `worktree`, `branch`, and `referencePaths` routing), `conversations.changed` WebSocket events, `lines.index` (with provider-reported `usage`), `conversations.respond`, and Exit hooks. Boards, Inbox, DAGs, Vaults, Autopilots, and external channels live in Bridge.
- **Upstream compatibility**: Run `pnpm agent:compat` to compare installed CLIs with the verified baseline. Settings reports newer unverified versions without blocking launch.
- **Single protocol source of truth**: `packages/protocol` defines all Zod schemas (Core protocol v19, Daemon protocol v3).
- **Strict process boundaries**: `daemon` owns every agent process and PTY; `core` owns Lines, thin indexes, federated routing, Git, and SQLite persistence; `web` is a pure browser client with no Electron dependency.
- See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for architecture details and migration notes.

---

## Supported Agents

Conclave adapts 13 local coding agent CLIs, including [Freehand](docs/FREEHAND.md):

| Agent | Transport | Permission Modes | Lines & CLI | Handoff |
|---|---|---|:---:|:---:|
| **Claude Code** | `claude -p` (stream-json) | Ask · Accept Edits · Plan | ✓ | ✓ |
| **Codex** | `codex app-server` | Ask · Auto · Plan · Read Only | ✓ | ✓ |
| **Freehand** | `freehand -p - --json` | Default · Allow everything (native Freehand permissions) | ✓ | ✓ |
| **Antigravity** | Local Antigravity CLI / ACP | Default · Accept Edits · Plan · Auto · Allow everything | ✓ | ✓ |
| **Pi** | `pi --mode rpc` | Default · Auto · Plan · Read Only | ✓ | ✓ |
| **OpenCode** | `opencode acp` | Build · Auto · Plan · Read Only | ✓ | ✓ |
| **Cursor** | `cursor-agent acp` | Agent · Plan · Ask | ✓ | ✓ |
| **DeepSeek Harness** | `dsh --profile conclave` | Default · Auto · Plan · Read Only | ✓ | ✓ |
| **ZCode** | `zcode app-server` | Ask · Autonomous · Plan · Read Only | ✓ | ✓ |
| **Kimi Code** | `kimi acp` | Default · Plan · Auto | ✓ | ✓ |
| **Gemini CLI** | `gemini --acp` | Default · Auto Edit · Plan | ✓ | ✓ |
| **Grok** | `grok agent stdio` | Default · Plan · Auto · YOLO (Bypass) | ✓ | ✓ |
| **omp** | `omp acp` | Default (direct edits, asks before commands) | ✓ | ✓ |

---

## Quick Start

### Prerequisites
- Node.js ≥ 22.13
- pnpm ≥ 10.0 (optional Rust / Cargo toolchain to build the native Rust daemon)
- At least one supported agent CLI installed and authenticated locally

### One-Command Launch

```bash
git clone https://github.com/dengjzy/Conclave.git
cd Conclave
pnpm install
pnpm start
```

Once ready, the terminal prints your authenticated URL:
- **Local**: `http://127.0.0.1:43551/conclave?token=...`
- **LAN**: `http://<LAN_IP>:43551/conclave?token=...` (when started with `--host`)

> To try Conclave in an isolated home without touching your real data: `CONCLAVE_HOME=~/.conclave-demo pnpm start -- --open`

#### Common Commands

- `pnpm start -- --open`: Start Core + Daemon and open the Web UI
- `pnpm start -- --host`: Bind LAN interface for remote / mobile access
- `pnpm status`: Inspect Daemon and Core status and URLs
- `pnpm stop`: Stop Core (Daemon stays alive by default to keep running agents intact)
- `pnpm doctor`: Check local Agent CLI connectivity
- `pnpm build`: Build native Rust binaries, plugins, and Web bundle
- `pnpm dev`: Source watch mode with Vite HMR

---

## Shortcuts

| Shortcut | Action |
|---|---|
| <kbd>⌘</kbd> <kbd>N</kbd> / <kbd>Alt</kbd> <kbd>N</kbd> | New Line draft |
| <kbd>⌘</kbd> <kbd>K</kbd> / <kbd>Ctrl</kbd> <kbd>K</kbd> | Command palette |
| <kbd>⌘</kbd> <kbd>1–9</kbd> / <kbd>Ctrl</kbd> <kbd>1–9</kbd> | Switch open tabs |
| <kbd>Ctrl</kbd> <kbd>`</kbd> | Toggle terminal drawer |
| <kbd>⌘</kbd> <kbd>,</kbd> / <kbd>Ctrl</kbd> <kbd>,</kbd> | Open settings |
| <kbd>Enter</kbd> | Send message (queues while busy) |
| <kbd>Shift</kbd> + <kbd>Enter</kbd> | Insert newline |
| <kbd>Esc</kbd> | Interrupt turn / dismiss overlay |

---

## Local-First & Security

- **100% Local**: Conversations, Work summaries, config, and worktrees live under `~/.conclave/` (overridable via `CONCLAVE_HOME`) with zero cloud telemetry.
- **Explicit Binding & Auth**: `pnpm start` defaults to `127.0.0.1`; every WebSocket, HTTP API, and static request requires the session token in `core.json`.
- **Argv-Only Spawns**: Agent CLIs and Exit commands spawn as argv arrays with `--` before prompts—never through a shell.
- **Safe Worktrees**: Worktrees are never deleted automatically; cleanup always checks for uncommitted edits and unreferenced commits.

---

## License

[Apache License 2.0](LICENSE)
