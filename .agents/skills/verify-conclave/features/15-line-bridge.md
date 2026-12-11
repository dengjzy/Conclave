# 15 · Line bridge

Create a Line through Bearer-authenticated `POST /api/lines`, using a file in the workspace as `entryFile`. Repeat the request over `lines.create` with the same external ID and verify that both responses refer to the same Line. Drop another Markdown file in the known workspace's `.conclave/inbox/` and check that it appears once as an unsent Line.

Open the Line in the workbench. Verify that the entry file path is editable in the existing composer, make an edit, and reload. Submit the first Ask and check that the draft clears. With `lines.index`, check the verbatim Ask, a short Work summary, the relative link to the full reply, and the workspace outputs directory. With a shared workspace, hand off to a second Agent and verify that its opening turn refers to the thin index.

Launch a regular conversation and check the peer CLI environment and home launcher. Verify that Line entries and conversations with `conclave://line` origins require explicit enablement. Save a target list with `conversations.setPeerCli`, restart Core, and check the list in the next Agent process. Clear it with `targets: null`, then disable peer CLI and verify that relaunch clears all peer CLI environment keys. Check that Core supplies peer CLI usage in the Agent’s launch instructions when enabled, and that the Agent still receives the original user text. Verify a configured argv command receives the Git and artifact payload through stdin, then verify webhook POST, token header, and Idempotency-Key with a local receiver.

```sh
pnpm exec vitest run packages/core/src/line-bridge.test.ts packages/core/src/agent-cli-command.test.ts
pnpm self:smoke
node --import tsx .agents/skills/verify-conclave/scripts/bridge-rpc.mjs /tmp/conclave-bridge-evidence
```

The restricted PATH cases start a conversation with peer CLI enabled and disabled. Both must find a bare Agent executable in a discovered package-manager bin, keep the Adapter's explicit directory first, and include the peer CLI shim once when enabled.

```sh
pnpm exec vitest run packages/core/src/conversation-service.test.ts packages/core/src/runtime-path.test.ts
```

A Core advertising `line-bridge-options` accepts model, effort, worktree, start branch, reference paths and the peer CLI switch. Verify persisted settings after restart, isolated worktree creation and refusal by an unsupported remote node. Check cumulative turn totals and the latest stage’s vendor-reported context in `lines.index.usage`; missing context is null, including before the first turn.

The focused tests run with isolated database and workspace folders. They also check CLI discovery, allowed and rejected asks and handoffs, and automatic caller provenance. The smoke command exercises the live Core and daemon over loopback. Use the sandbox's Core log and SQLite snapshot when driving the browser with the existing composer.

Use the [Line workbench journey](16-line-workbench.md) to verify the Web controls: enable Agent peer CLI for a bridged Line, uncheck a local target, reload, and use Apply now to release an idle Agent. Open a peer-spawned Line’s caller from the header and from Entry/Exit. View `line.md` and explicitly run a configured exit. The [federation journey](10-core-node-federation.md) reads the remote index and runs an action configured only on the remote Core.

The live Bridge journey starts both processes on loopback and records the actual exit receipt in `bridge-result.json`. Run `pnpm build` first.

In a regular conversation, verify **Agent 自由互通** starts on with all targets available. Select specific targets and reload to check the saved list. In a fresh draft and the enabled conversation, open the slash menu: saved commands still work, with no built-in `/peer` or CLI instructions added to the composer. The federation browser journey records `default-node-draft.png`, `federated-peer-targets.png`, and `restricted-peer-composer.png`.

Run `node --import tsx .agents/skills/verify-conclave/scripts/bridge-workbench.mjs /tmp/bridge-workbench-evidence` to dispatch a worktree Line, restart the Bridge while Claude waits on a real protocol approval, answer it through Inbox, review the result on a Pi Line, and send fixes to Claude. Inspect `workbench-result.json` for elapsed time, usage, commit range and Run identities.

Build the separate client with `pnpm --dir conclave-bridge/web-app build`. Append the Playwright Python executable to the workbench verification command to exercise sign-in, authenticated SSE, routing edits, drag and undo, Inbox keyboard shortcuts, snooze expiry, reload, and Agent-drafted cards. Browser screenshots and `browser-result.json` are saved beside the RPC evidence.


The same sandbox driver runs a four-node delivery graph, verifies two independent worktrees, holds the merge at a manual gate and requests rework on one branch. Compare the sibling Run count before and after in `dag-result.json`. A Council with an unavailable second speaker keeps its first speaker's checkpoint across a Bridge restart. The browser edits dependencies and node positions, reorders Council members and reloads the graph. See `dag-selective-rework.png`, `dag-council-reload.png` and `dag-browser-evidence.json`.

The sandbox also accepts two tasks into one Vault topic, records a question answer, and checks the repository with Git. Verify that manual fresh resume preserves the checkout and its Vault reference. At a feedback boundary, compare provider-reported context before and after the new Line. The statistics and Vault screens must reload from persisted state. Inspect `knowledge-result.json`, `knowledge-browser-errors.json`, `vault-topics.png`, `stats-and-settings.png` and `run-reported-context.png`.
