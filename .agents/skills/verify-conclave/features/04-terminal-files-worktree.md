# 04 · Files, Git and terminal

Open a project-backed Line. From **Quick tools** open **Files**; save an edit and read it in the Line inspector. Ctrl+` opens the terminal drawer. Hide the drawer and resume the same shell from **Nodes → Active sessions & terminals**. Check the SQLite session ID against the daemon snapshot. Core owns the shell and the worktree; hiding the drawer does not stop or delete either.

Use the [Line workbench](16-line-workbench.md) and [Node federation](10-core-node-federation.md) browser journeys for the local shortcut, remote PTY, browser reload and space isolation. The federation run writes a proof file from a real remote PTY.

Run the real daemon v3 contract on both backends with `cargo build --workspace` followed by `CONCLAVE_REQUIRE_RUST=1 pnpm exec vitest run packages/core/src/native-daemon.integration.test.ts packages/core/src/native-services.integration.test.ts`. It covers Unicode offsets and buffer limits, PTY resize, graceful and forced PTY process-group cleanup, pipe process groups, Core client reconnection, retirement, ports, and keep-awake leases. Set `CONCLAVE_VERIFY_UPGRADE_TIMEOUT=1` for the wall-clock five-minute upgrade and retention checks. The sandbox's `doctor.json` identifies the daemon and Core capabilities.
