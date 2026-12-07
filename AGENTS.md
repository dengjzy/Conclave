# Conclave

Line workbench for multi-agent work. See docs/ARCHITECTURE.md for the architecture diagram and implementation details.

## Process boundaries

- **daemon** owns every agent process and PTY. **core** owns Lines, node routing, git and persistence, and serves the built Web client over HTTP. **web** is a browser client only, and so is core's MCP server (`mcp-main.ts`), a process of its own that agents start.
- **web** uses React, Vite, xterm.js and CodeMirror. It calls core over WebSocket; task logic, git and PTY ownership stay out of the client. Closing a browser tab must not stop an agent.
- The Rust daemon is preferred when its binary is available. The TypeScript daemon is the source fallback, and only it loads `node-pty`. Core may invoke the Rust IO sidecar for filesystem scans and hashing. Core and web must stay free of Electron imports.
- Conclave does not host or proxy an embedded browser. Running the Web client does not create embedded browser tabs; agents use their own native browser capabilities or user-configured MCP servers directly.

## Protocol

- `packages/protocol` is the single source of truth. Define a new RPC method or notification there as a zod schema, then implement it in `core/src/rpc-handlers.ts`.
- Clients and core can be on different versions. Adding an optional field is safe. A breaking change bumps `PROTOCOL_VERSION`, or `DAEMON_PROTOCOL_VERSION` for the daemon wire.
- Index `rpcSchemas` / `daemonSchemas` with a generic method name. Indexing the raw `rpcMethods` widens to a union of every schema.
- Agent and Line state transitions live in core. Web submits commands through the typed protocol and renders the resulting state.
- What an agent is and can do lives in its descriptor (`protocol/src/agents`) and adapter (`core/src/agents`); code elsewhere asks those, never `agent === '<id>'`. See docs/ARCHITECTURE.md, 新增 Agent.

## Safety

- core's listening address is configurable (`--host` / `CONCLAVE_HOST`): `pnpm start` defaults to `127.0.0.1`; direct core startup defaults to `0.0.0.0`. WebSocket RPC requires the token from `core.json`: any web page can open a localhost WebSocket. Keep local test instances bound to `127.0.0.1` unless network access is needed.
- Agent commands are argv arrays with `--` before the prompt. Never go through a shell.
- Only a refused connection proves a daemon socket is stale. A timeout or EPERM proves nothing.
- Worktrees are never deleted automatically: they may hold the only copy of an agent's work. A worktree goes only when the user cleans it, or when it provably holds nothing: a planning checkout once its task runs. Either way it is removed without force, and never one with changes or a commit no ref contains.

## Style

- Keep comments brief and non-obvious (why, not how).
- Avoid type assertions except `as const`.
- Name files after the concept they hold, never `utils` or `helpers`.
- Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.
- Cross-platform: keep platform checks explicit (named pipes on Windows, `spawn-helper` on macOS).
- Visual decisions (colour, type, spacing, radius, the chat's row rhythm) follow `DESIGN.md`; read tokens from `styles.css`'s `:root`, never hard-code a colour.

## Verify

Run `pnpm check` (`lint:arch` + `typecheck` + `test`) and add `pnpm build` for Web or build pipeline changes.

### Feature changes and bug fixes

- Before editing, use the [Feature Map](.agents/skills/verify-conclave/features/README.md) to find the affected user journeys and read their cards. Identify the expected behavior and what must keep working. Reproduce a reported bug when possible.
- **Adding a feature** is only done when all apply: (1) schema & capability flag declared in `packages/protocol` + `system.hello` (`packages/core/src/rpc-handlers.ts`), (2) persistence/migration & restart recovery verified, (3) unit + real protocol/integration tests (e.g. `wire-replay`), (4) `verify-conclave` runtime/Playwright verification for UI-visible work (or `pnpm self:smoke` / live RPC check for backend-only work), and (5) registered in [Feature Map](.agents/skills/verify-conclave/features/README.md) (`<!-- feature-map:active-features:start -->` + card/source table) and `docs/ARCHITECTURE.md`.
- **Removing a feature** is only done when all apply: (1) feature excluded from `system.hello` and Web entrypoints/state/messages/styles removed, (2) background timers/listeners/service initialization removed from `main.ts`, (3) wire compatibility explicitly handled (keep `*-unavailable` RPC stubs or bump `PROTOCOL_VERSION`) and existing SQLite schemas stay readable, (4) `rg` across packages finds no live dangling references, and (5) `scripts/self-smoke.mjs`, `.agents/skills/verify-conclave/scripts/sandbox.mjs`, tests, Feature Map, and docs are updated together.
- For a UI-visible change, follow [verify-conclave](.agents/skills/verify-conclave/SKILL.md) on the final build. Exercise the real entry point with isolated test data. For persistence, reload and check the saved state. For space isolation, switch between two workbench spaces.
- Update the card when the journey changes and add one to the index for a new journey. Reuse existing regression tests. Keep new tests, browser drivers and fixtures in the repository so they run from a clean checkout. Wire newly automated browser journeys into PR checks.
- Report the cards exercised, the commands to repeat them, the observed results and the evidence location. Mark any acceptance criterion that could not be exercised as unverified.

Note: `CLAUDE.md` and `GEMINI.md` include `@AGENTS.md`, so keep this file as the single cross-agent rule source.

To try the app by hand, run it against the test home instead of the user's real data: `CONCLAVE_HOME=~/.conclave-demo pnpm dev` (see docs/ARCHITECTURE.md, 从源码运行).

## Rule Ledger

| Rule | Level | Enforced By |
|---|---|---|
| Process boundaries (`node-pty`, `electron`, `@conclave/core`, `@conclave/daemon`, `node:*`) | L2 | `scripts/lint-arch.mjs` (`no-cross-boundary-imports`) |
| Concept-named files (no `utils`/`helpers`) | L2 | `scripts/lint-arch.mjs` (`no-generic-filenames`) |
| Generic `rpcSchemas`/`daemonSchemas` indexing (no `rpcMethods[`/`daemonMethods[`) | L2 | `scripts/lint-arch.mjs` (`no-raw-rpc-method-index`) |
| Adapter/descriptor dispatch (no `agent === '<id>'` outside `agents/`) | L1 / L2 | `core/src/agents`, `scripts/lint-arch.mjs` (`no-agent-id-branching`) |
| Argv-only process spawn (no `shell: true`, `exec`, `execSync`) | L2 | `scripts/lint-arch.mjs` (`no-shell-spawn`) |
| No banner or numbered-step comments | L2 | `scripts/lint-arch.mjs` (`no-banner-comments`) |
| Type assertion ceiling (`as T` ratchet) | L2 | `scripts/lint-arch.mjs` (`ratchet-type-assertions`) |
| Theme tokens only (no new web hex colors outside `styles.css`) | L2 | `scripts/lint-arch.mjs` (`ratchet-hardcoded-colors`) |
| Feature Map / `CORE_FEATURES` / `self:smoke` synchronization | L2 | `scripts/lint-arch.mjs` (`feature-map-sync`), `.githooks/pre-commit` |
| Test integrity (no test shrink, skips, assertionless tests, or new relative `vi.mock`) | L2 | `scripts/self-test-policy.mjs` |
| Worktree, lease, Gate, and run safety invariants | L3 | `*-invariants.test.ts`, `pnpm test` |
| End-to-end runtime & browser verification | L3 | `scripts/self-smoke.mjs`, `.agents/skills/verify-conclave/SKILL.md` |

## Release

Source builds and application versioning follow [docs/RELEASING.md](docs/RELEASING.md). There is no automated application release or separate changelog. Change versions or publish only when the user asks.

Keep application, SDK/runtime and protocol versions distinct. Determine breaking changes from the changes themselves and commit `BREAKING CHANGE` footers.

## Commits

A trimmed version of Angular's [commit message format](https://github.com/angular/angular/blob/main/contributing-docs/commit-message-guidelines.md).

```
<type>(<scope>): <summary>

<body>

<footer>
```

- **type**: `feat` (new feature), `fix` (bug fix), `refactor` (neither), `perf`, `test`, `docs`, `build` (build, dependencies, scripts), or `chore` (repo housekeeping that fits nothing else, like `.gitignore`).
- **scope**: the package: `protocol`, `core`, `daemon`, `web`, `dsh-runtime` or `plugin-sdk`. Leave it out when the change spans packages.
- **summary**: imperative, present tense, lowercase first letter, no trailing period, under 72 characters.
- **body**: why the change is needed, and how behavior differs from before. Required except for `docs` and `chore`.
- **footer**: `BREAKING CHANGE: <summary>` plus migration steps for anything that bumps `PROTOCOL_VERSION` or `DAEMON_PROTOCOL_VERSION`. `Fixes #<issue>` when there is one.
- One self-contained change per commit, with its tests.

```
fix(core): tell clients of a chat reopened after a restart

A client that lists conversations before reconcile has opened their
chats holds them with a session but no chat, so the composer reads as
busy and sends nothing.
```
