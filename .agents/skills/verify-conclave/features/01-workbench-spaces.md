# 01 · Workbench spaces

A new profile opens **Overview**. Use the four global destinations in the top bar or the mobile menu. Open the top-bar workbench switcher and create two spaces with different presets. Open **Configure current workbench** in the switcher to edit the first space’s name, stage order, stage semantics and custom fields in **Stages & fields**. Save, reload and verify both the board column and the reopened form. Check that deleting a disposable space asks for confirmation, supports cancellation, and returns to the default space after confirmation.

Use **Inbox & matters**, **Conversation history** in the command palette and **Nodes & sessions** to check the active space’s records. The **Create** menu offers **New matter** and **New conversation**. The **Workbench settings** command and top-bar button open the current space’s drawer. The node switcher lists only admitted nodes. Open its configuration action, check the space’s workflows, triggers and database resource, then switch spaces and repeat after F5. Alt+1–9 also switches spaces.

In **Conversation history**, open a second chat through the list’s right-split action. Check both titles, transcripts, order and focused pane after F5. At 390×720, use the menu to switch spaces, verify isolation and return to the saved pair. Closing one pane restores a single chat. Use **New conversation** on the **Open tabs** bar to open two drafts. Type different text in each and reload to check order, text and the selected tab. Return to a global page without closing either draft. Change spaces and check each space restores its own page and tabs. Confirm a local conversation tab shows its title and agent, with the execution node available on hover. The send control clears the tool capsule in both layouts.

Run the following commands after building the client.

```sh
/usr/bin/python3 .agents/skills/verify-conclave/scripts/workflow-web.py --out /tmp/conclave-stage2-web
/usr/bin/python3 .agents/skills/verify-conclave/scripts/workspace-shell.py --out /tmp/conclave-stage2-shell
```

Inspect `split-restored.png`, `mobile-space-switcher.png`, `mobile-context-drawer.png`, `space-1.png`, `space-2.png` and `db-and-git-snapshot.json` in the workflow evidence directory. Both journeys save `workspace-drawer.png` at 1440×900. The workflow screenshot shows the saved Local/SSH assignment and Peer Bus after F5. At 1440×1200, `workspace-drawer-full.png` also shows the Gate and success stage.
