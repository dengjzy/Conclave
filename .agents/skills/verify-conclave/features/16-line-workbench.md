# 16 · Line workbench

Open the built client against a sandbox. Confirm Lines opens even with an older saved Overview preference. Check that the default status sidebar hides the old chips, and that an unread completion survives reload. Use the status chips under Project grouping, then switch to Node grouping and distinguish the Peer and Bridge tags. In Branch Map, check the Git trunk, a linked worktree branch, and Off-main. Open a merge-check draft, reload, and confirm that the input and checkout stay unchanged until the user acts.

Use the sidebar header’s single visible **+** to start a new Line. Toggle Terminal, Files, and Ports in the TopBar. Verify that Settings is first in the bottom-left sidebar footer, followed by connection status, Keep Awake, active schedules, and usage as applicable. Check that exactly one footer appears, including as a corner pill in Branch Map, Nodes, Settings, with the sidebar collapsed, or with the mobile drawer closed. Open the mobile Lines drawer to check the sidebar footer.

Open a bridged Line, verify the header links to its external origin, enable peer CLI from the header popover, and verify that a customized target list survives reload. Apply it now to an idle Agent. Use a peer-spawned Line to open its caller from the header and from Entry/Exit. Review prepares an editable handoff note on that Line. The header offers Fork at the latest completed turn. Inspect `line.md` and its path and Work count. In Entry/Exit check the origin, run an explicitly configured argv action, and inspect its result. Open Live Grid via the TopBar and shortcut, open a full-width Line from a card, and follow a spawned child pill. Check tab shortcut navigation, tab order and selection after reload, and middle-click close. Archive an idle Line from its hover actions, and confirm its tab stays closed after reload. Toggle the terminal drawer and Settings via shortcuts, switch spaces in Quick Search, and open the Lines sidebar at 390px.

```sh
/path/to/playwright-python .agents/skills/verify-conclave/scripts/line-workbench-web.py --out /tmp/conclave-lines-evidence
```

Inspect `branch-map.png`, `line-peer-menu.png`, `line-caller.png`, `line-index.png`, `line-exit.png`, `live-grid.png`, `status-sidebar.png`, `session-tabs-and-children.png`, `mobile-lines.png`, `browser-errors.json` and `db-and-git-snapshot.json`. The [federation browser journey](10-core-node-federation.md) also covers remote index and exit routing.
