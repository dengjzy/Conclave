# 10 · Core node federation

Start two isolated Core and daemon pairs. Pair the secondary from **Nodes** with its Core URL and token. Select the peer in the node directory. Under **Node runtime checks**, verify its Core and daemon protocol versions, Rust backend, real PTY probe, and Agent CLI inventory. The browser uses the primary socket throughout. The primary credential file stores the secondary token with mode 0600.

Open **Manage Agents** in the secondary node detail. Confirm the Agents node switcher selects the secondary; switch to **Local** and back. Check for updates and verify both requests carry the secondary node and active workspace. Upgrade the secondary's isolated fixture CLI without opening the terminal drawer, then open **View log** in the Agent row and verify the routed PTY output with the secondary node still selected. The upgrade must not add a terminal tab or increase the terminal count. Read the new version and operation back from the secondary while confirming no corresponding upgrade ran on the primary. See `remote-agents.png`, `remote-agent-upgrade-log.png`, and `readback.json`.

Open **Project sessions by folder** on the secondary and import a session. Check the missing-directory preview. Append to the external transcript, then sync and open it. Check that the row and folder delete icons are quiet at rest and the row icon gets a soft tint on hover and keyboard focus. Select both the imported and missing-directory sessions, filter one out, and confirm batch source deletion with the hidden-selection warning. Reload and verify both sources are gone but the imported conversation still opens with its synced reply. Open a remote terminal, run a marker command and verify the remote daemon owns the PTY. Open a draft, select the secondary and Pi with its native catalog, and send two turns. Verify the chat header and terminal drawer show the execution node. In Agent peer CLI, choose Selected only, uncheck the secondary’s Pi, and verify the local Pi stays selected. Reload to verify the target list. Check that the slash menus in both the draft and chat offer the saved command without a built-in `/peer`. Open `line.md` and run a secondary-only exit from Entry/Exit. Reload to restore the selected Line and switch spaces in Quick Search to verify that the routed terminal and conversation remain associated with their original space. The wire test also restarts each Core, checks offline history and reattaches to the same PTY, and checks a cross-node handoff response.

In the secondary draft, choose OpenCode while its fixture has no enabled models. Click **默认模型 · 重试** after the fixture enables a model. Verify the primary WebSocket carries `refresh: true` with the secondary node ID and receives the node-tagged catalog notification. Choose the recovered model, then reload and reopen the picker. Inspect the node-specific browser cache and the secondary’s `agent_catalogs` row. The browser driver then restarts the secondary with an empty CLI catalog and checks that ordinary RPC reads still return the saved model after a failed forced refresh. See `remote-catalog-unavailable.png`, `remote-catalog-recovered.png`, `remote-catalog-restored.png`, `browser-result.json`, and `secondary/db-and-git-snapshot.json`.

Build the Web client before running both journeys.

Antigravity's **Allow everything** requires the primary and execution nodes to advertise `antigravity-client-bypass`. On a route through an older Core, the draft, live and handoff pickers offer native **Auto** using its legacy wire value.

The wire journey verifies that a completed Git-backed turn on the secondary sends a node-tagged `git.changed` to the primary, and the routed `conversations.branches` resolves its saved commit.

```sh
pnpm build
node --import tsx .agents/skills/verify-conclave/scripts/federation-rpc.mjs /tmp/conclave-federation-rpc
node --import tsx .agents/skills/verify-conclave/scripts/federation-web.mjs /tmp/conclave-federation-web /usr/bin/python3
```

Inspect the two `db-and-git-snapshot.json` files in each evidence directory. The primary holds the routed IDs and the secondary holds the original conversations and PTY. The imported conversation stays in SQLite while its source file and import link are removed. `rpc-result.json` captures streamed deltas, terminal replay and the handoff message. `browser-errors.json` lists errors and unexpected WebSocket connections. `paired-node.png`, `directory-groups.png`, `synced-conversation.png`, `remote-session-delete-selection.png`, `remote-session-sources-deleted.png`, `remote-terminal.png`, `remote-chat-restored.png`, `federated-peer-targets.png`, `restricted-peer-composer.png`, `isolated-second-space.png` and `handoff-reply.png` show the UI checks.

The RPC journey also checks allowlist-filtered `conclave agents --all-nodes --json` against both Cores. It creates a remote conversation with caller provenance and peer CLI settings, updates the settings through the primary, and reads them back from both Cores after restart. See `peerInventory` and `peerSettings` in `rpc-result.json`.

The browser checks `core-node-endpoints` through **Edit** in the node detail. Enter an invalid fallback to verify the inline error, then set a refused primary URL and a live fallback. Leave the paired token blank; verify the fallback badge, active route and SSH host, then reload. Swap the two addresses and enable Core-managed SSH forwarding using the existing loopback listener. Verify the saved settings and live tunnel status. Set the peer as the default from its detail header, switch to Local and back via the topbar selector, then reload and open a fresh draft to verify the target. The second space retains its local default. See `node-configuration.png`, `node-fallback.png`, `node-managed-tunnel.png` and `default-node-draft.png`.

The same RPC journey checks the `core-node-endpoints` capability. Edit the configured Core URL to a refused loopback endpoint and pass the working URL in `fallbackUrls` together with `keepCredential: true`. Observe an automatic connection and the working `activeUrl` in `nodes.get` and `nodes.inspect`. Edit the URL again without the flag and verify the token is revoked. Re-pair and enable `sshTarget.manageTunnel` with `remotePort` while the loopback listener is already open. Restart the primary Core and check that its saved endpoints reconnect and report `tunnelState: active`. See `endpoints` in `rpc-result.json` and the primary SQLite snapshot. The `core-node-tunnel` Vitest suite covers SSH retries, error reporting, and takeover after an external listener drops.

The paired node's **Node runtime checks** card shows `Core <version> (<commit>) · 协议 19` when the node reports build info; an older v19 node keeps `Core <version> · 协议 19` without a parse error. A commit different from this Core's adds the soft `Version differs` badge, and `pendingRestart` adds `Restart pending`. Both are informational; no action is blocked.

Pack an archive and read `build-info.json` from its root: it holds `version`, the 7-character `commit`, `builtAt` and `daemonSha256`. The source checkout reports its short SHA from `.git` without running git.

For an upgrade, build an archive that changes only Core and run `scripts/deploy-node.sh ARCHIVE '<user>@<remote-host>' --upgrade`: the installed directory is replaced atomically, `conclave-node.previous` is kept, only `conclave-node-core.service` restarts, and `/health` must answer. A running agent's PTY PID must stay the same. Then build an archive whose `runtime/conclave-daemon` differs and run the same command while a session is active: it must print the active count and exit non-zero without touching the installation. Repeat with `--force` and verify the daemon and Core restart and the previous directory is removed. A failed health wait must leave `.previous` and print the rollback command.

The idle self-reload check compares the running commit with `build-info.json` every five minutes (`CONCLAVE_SELF_RELOAD_MS`, `0` disables). Under systemd (`INVOCATION_ID`) an idle Core exits and is started again by `Restart=always`; with a running turn or a live user terminal it only reports `pendingRestart: true` in `system.nodeHealth`.

The Linux x86-64 archive self-check uses its bundled Node runtime and a real PTY in a compiler-free PATH. See [Workbenches and nodes](../../../../docs/WORKBENCH-NODES.md).

### Node autostart

`conclave node autostart enable|disable|status [--json]` writes one entry per `CONCLAVE_HOME`, with the home hash in the LaunchAgent label, systemd unit or Windows Run value name. Exercise it only against a temporary HOME, because a real `enable` would register a login item. Put a fake `launchctl` (macOS) or `systemctl` (Linux) first in PATH so the run never touches the user session:

```sh
H=$(mktemp -d) C=$(mktemp -d) B=$(mktemp -d)
printf '#!/bin/sh\nexit 0\n' > "$B/systemctl" && chmod +x "$B/systemctl"
run() { HOME="$H" CONCLAVE_HOME="$C" XDG_CONFIG_HOME="$H/.config" PATH="$B:$PATH" node bin/conclave.mjs node autostart "$@"; }
run status --json
run enable --json
run status --json
run disable --json
```

`status --json` reports `enabled`, `kind`, `path`, `managed`, `command` and an optional `note`. Read the generated plist, unit or desktop file back: it must contain `com.conclave.node.managed`, `CONCLAVE_HOME`, and the augmented `PATH` with the node manager directories. A repeated `enable` leaves the content unchanged. Write a file without the marker at the reported path and confirm `enable` and `disable` exit non-zero and name that path while `status` still exits 0 with `managed: false`. After `disable`, the file is gone and the fake `systemctl`/`launchctl` was never asked to stop, kill or boot out a running service (`--now` must not appear). Two different `CONCLAVE_HOME` values must produce different names. `packages/core/src/node-autostart.test.ts` also drives this chain through the real CLI against a temporary HOME, plus the Windows `reg` argv and env-file path with an injected runner; the real Windows registry is not exercised.

Use `CONCLAVE_REQUIRE_RUST=1` for the native journey and `CONCLAVE_DAEMON_BACKEND=typescript CONCLAVE_IO_BACKEND=typescript` for the source fallback. Check `doctor.json` on both nodes. The native archive's `zero-gcc` check requires `rust-daemon` in the wire response and exercises a real PTY with `test -t 0`.

The node build identity and idle handover are also exercised on one node by `packages/web/test/node-build-info-browser.py` (wired into PR checks). It reads the source checkout's short SHA from `system.hello`, `system.nodeHealth` and `nodes.inspect`, checks the card shows `Core 0.2.0 (<sha>) · 协议 19`, then simulates a newer `build-info.json` while a user terminal holds the Core open: `pendingRestart` and the **Restart pending** badge appear and the process stays alive, and it exits once the terminal closes.

```sh
python packages/web/test/node-build-info-browser.py --out /tmp/conclave-node-build-info
```

`result.json` records the source commit, the simulated commit, whether the Core held while busy and whether it exited when idle; `node-build-info.png` and `restart-pending.png` show both card states.

### Remote conversation previews

The viewer advertises `remote-file-preview` and fetches from peers with `file-preview`. Run the two-node Chromium journey directly and with an OpenSSH local forward. The SSH run requires `ssh`, `ssh-keygen`, and `/usr/sbin/sshd` with its privilege-separation directory. Its loopback server accepts the temporary test key and permits forwarding to the secondary Core.

```sh
node --import tsx scripts/remote-free-session-web.mjs /tmp/conclave-preview-direct /usr/bin/python3
node --import tsx scripts/remote-free-session-web.mjs /tmp/conclave-preview-ssh /usr/bin/python3 --ssh
```

Add `--isolate-disks` on Linux with Bubblewrap to mask the secondary’s entire scratch directory from the primary’s filesystem, including after restart. The portable Linux journey uses each Core’s own sample repository at the same process-relative mount path. Only the secondary holds the fixture image. Check the viewer returns 404 locally and the original bytes and length over the paired route. Open the Markdown image link and its thumbnail, expand the tool screenshot, and open the Markdown file in the remote Files panel. Verify the user attachments, tool image and file previews decode after F5, switch spaces, then verify the route after restarting each Core. Inspect `remote-reply-lightbox.png`, `remote-tool-lightbox.png`, `remote-files-image.png`, `browser-errors.json`, and `readback.json`.
