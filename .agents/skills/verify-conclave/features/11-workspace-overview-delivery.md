# 11 · Overview and delivery

A new browser profile opens **Overview**. Use **Capture note or link** to open quick entry, or use the global commands to jump to a node. Compare the four overview counts against the sandbox’s waiting runs, live daemon sessions, artifacts and connected nodes. Open a saved view from its live-count pill as described in [12 · Saved workbench views](12-saved-workbench-views.md). Approve a waiting Gate directly and open its source matter. Use **Open terminal** from a node row, switch to Overview and resume the terminal. Close its tab and repeat. The shell variable written before closing must remain available after resuming and after F5.

Switch to a second space. Confirm the live count covers both spaces while activity rows and delivery records follow the active space. Open **Delivery** and follow a workflow artifact to its matter. Make a real Git commit in a conversation’s repository and follow that delivery record to the conversation.

In the receipts center, preview a target’s selected material and confirm delivery. Follow the receipt back to its source matter. The [live workspace and receipts journey](13-workspace-tools-delivery.md) also checks independent targets, retry deduplication, inbound echoes and manual publication receipts.

Run the browser and wire checks after building.

```sh
CONCLAVE_REQUIRE_RUST=1 /usr/bin/python3 .agents/skills/verify-conclave/scripts/workspace-shell.py --out /tmp/conclave-w1-shell
CONCLAVE_REQUIRE_RUST=1 /usr/bin/python3 .agents/skills/verify-conclave/scripts/workflow-web.py --out /tmp/conclave-w1-workflow
CONCLAVE_REQUIRE_RUST=1 pnpm self:smoke
```

Check Overview and Delivery screenshots, `browser-errors.json`, and the terminal, artifact and worktree rows in `db-and-git-snapshot.json`. At 1440×900 and 390×720 the body scrolls between **Open tabs** and **Quick tools**. Confirm the send control remains reachable.
