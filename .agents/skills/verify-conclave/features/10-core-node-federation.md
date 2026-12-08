# 10 · Core node federation

Start two isolated Core and daemon pairs. Pair the secondary from **Nodes** with its Core URL and token. Select the peer in the node directory. Under **Node runtime checks**, verify its Core and daemon protocol versions, Rust backend, real PTY probe, Agent CLI inventory and model routes. The browser uses the primary socket throughout. The primary credential file stores the secondary token with mode 0600, and the secondary credential file stores its model provider key.

Open **Project sessions by folder** on the secondary and import a session. Check the missing-directory preview and a provider-specific launch from the same detail panel. Append to the external transcript, then sync and open it. Open a remote terminal, run a marker command and verify the remote daemon owns the PTY. Open a draft, select the secondary and Pi with its OpenAI-compatible route, and send two turns. Verify the chat header and terminal drawer show the execution node. In Agent peer CLI, choose Selected only, uncheck the secondary’s Pi, and verify the local Pi stays selected. Reload to verify the target list. Open `line.md` and run a secondary-only exit from Entry/Exit. Reload to restore the selected Line and switch spaces in Quick Search to verify that the routed terminal and conversation remain associated with their original space. The wire test also restarts each Core, checks offline history and reattaches to the same PTY, and checks a cross-node handoff response.

Build the Web client before running both journeys.

```sh
pnpm build
node --import tsx .agents/skills/verify-conclave/scripts/federation-rpc.mjs /tmp/conclave-federation-rpc
node --import tsx .agents/skills/verify-conclave/scripts/federation-web.mjs /tmp/conclave-federation-web /usr/bin/python3
```

Inspect the two `db-and-git-snapshot.json` files in each evidence directory. The primary holds the routed IDs and the secondary holds the original conversations, session import and PTY. `rpc-result.json` captures streamed deltas, terminal replay and the handoff message. `browser-errors.json` lists errors and unexpected WebSocket connections. `paired-node.png`, `remote-model-probe.png`, `directory-groups.png`, `synced-conversation.png`, `remote-terminal.png`, `remote-chat-restored.png`, `federated-peer-targets.png`, `isolated-second-space.png` and `handoff-reply.png` show the UI checks.

The RPC journey also checks allowlist-filtered `conclave agents --all-nodes --json` against both Cores. It creates a remote conversation with caller provenance and peer CLI settings, updates the settings through the primary, and reads them back from both Cores after restart. See `peerInventory` and `peerSettings` in `rpc-result.json`.

The browser checks `core-node-endpoints` through **Edit** in the node detail. Enter an invalid fallback to verify the inline error, then set a refused primary URL and a live fallback. Leave the paired token blank; verify the fallback badge, active route and SSH host, then reload. Swap the two addresses and enable Core-managed SSH forwarding using the existing loopback listener. Verify the saved settings and live tunnel status. Set the peer as the default from its detail header, switch to Local and back via the topbar selector, then reload and open a fresh draft to verify the target. The second space retains its local default. See `node-configuration.png`, `node-fallback.png`, `node-managed-tunnel.png` and `default-node-peer-draft.png`.

The same RPC journey checks the `core-node-endpoints` capability. Edit the configured Core URL to a refused loopback endpoint and pass the working URL in `fallbackUrls` together with `keepCredential: true`. Observe an automatic connection and the working `activeUrl` in `nodes.get` and `nodes.inspect`. Edit the URL again without the flag and verify the token is revoked. Re-pair and enable `sshTarget.manageTunnel` with `remotePort` while the loopback listener is already open. Restart the primary Core and check that its saved endpoints reconnect and report `tunnelState: active`. See `endpoints` in `rpc-result.json` and the primary SQLite snapshot. The `core-node-tunnel` Vitest suite covers SSH retries, error reporting, and takeover after an external listener drops.

The Linux x86-64 archive self-check uses its bundled Node runtime and a real PTY in a compiler-free PATH. See [Workbenches and nodes](../../../../docs/WORKBENCH-NODES.md).

Use `CONCLAVE_REQUIRE_RUST=1` for the native journey and `CONCLAVE_DAEMON_BACKEND=typescript CONCLAVE_IO_BACKEND=typescript` for the source fallback. Check `doctor.json` on both nodes. The native archive's `zero-gcc` check requires `rust-daemon` in the wire response and exercises a real PTY with `test -t 0`.
