# 18 · Context receipt

Open a newly started Line and select **Context**, the last tab in the right-hand conversation inspector. Expand **Context receipt**, which starts closed. Check the source, delivery, byte count, short hash and status. An `AGENTS.md` or `CLAUDE.md` in the working directory is detected as a file with **Unverified** status: this does not assert the CLI read it. MCP delivery means startup configuration was handed over, not that every server returned tools. Check that the table contains metadata only, not the instruction text or credentials. A Line without a receipt shows the empty state; a Core that does not advertise `context-receipt` does not offer the tab.

Use the built client with the isolated [federation browser journey](10-core-node-federation.md), wired into PR checks. It opens the receipt before and after reload on both the remote Line and the local handoff. It also exercises switching between spaces and checks that the inactive Line is not shown in the other space.

```sh
node --import tsx .agents/skills/verify-conclave/scripts/federation-web.mjs /tmp/conclave-context-evidence /path/to/playwright-python
pnpm vitest run packages/core/src/context-receipt.test.ts packages/core/src/conversation-service.test.ts packages/core/src/historical-schema-migration.test.ts packages/core/src/core-node-federation.test.ts packages/web/src/components/ConversationInspector.context.test.ts
```

Inspect `local-context-receipt*.png`, `remote-context-receipt*.png`, `browser-errors.json`, `readback.json`, and each node’s `db-and-git-snapshot.json`. `readback.json` records the receipts checked against the owner nodes’ SQLite rows. The focused tests cover metadata redaction, stage deletion on spawn failure, database reopen, migration, and the typed WebSocket query for recent and explicit stages.

The single-node journey `packages/web/test/context-receipt-browser.py` (wired into PR checks) starts an isolated sandbox with a fake Claude, commits an `AGENTS.md`, sends one Line, and asserts the receipt over RPC, its SQLite row, the **Context** tab before and after reload, and zero browser errors. Run it with a Playwright Python:

```sh
python packages/web/test/context-receipt-browser.py --out /tmp/conclave-context-receipt
```

Read `result.json` for the sources it observed and `context-receipt.png` / `context-receipt-reloaded.png` for the tab. The receipt in the sandbox reports `workspace` and `project-instructions`; a plain conversation has no `role-instructions` item because it has no profile or peer instructions.
