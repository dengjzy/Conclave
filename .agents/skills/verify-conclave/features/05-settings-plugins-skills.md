# 05 · Settings, usage and automation

Open **Settings** from the gear or ⌘, / Ctrl+,; press **Esc** to return without losing the current Line. **General** contains **Shortcuts**, **Notifications** (when available), and **About** (versions, share, repository and feedback). **Agents** contains **Agents**, **Run**, **Permissions**, **Conversations** and **Chat commands**, gated where required. **Usage quota** links to **History**. Accounts, MCP, Skills, Plugins, Appearance and Debug retain their own entries. The selected sidebar item or sub-tab labels the section without a repeated visible heading or description; the section still has an accessible heading and its inner group titles remain visible. Search for **About** or **Appearance** and confirm the section heading is visible in the result.

In **Agents**, **Check for updates** refreshes both the environment and all CLI statuses. A verified update shows the target version on the row and appears in the **Upgrade all** count. Start an upgrade and open its read-only log in the Agent row. Verify live output, the exit status, and the upgraded version. Reload and reopen the log to replay the saved output. The upgrade does not increase the TopBar terminal count; opening the terminal drawer still starts a real shell, not an upgrade tab. Details show the installation source and path without duplicate commands. Local enable switches and **Connectivity & Health Doctor** do not affect paired nodes.

**Scheduled sends and auto-resumes** has no permanent navigation tab and keeps its visible section heading. Open it via the footer clock, a chat queue, an automatic-resume quota card, or Settings search on a Core with `schedules`. A load failure must be distinguishable from an empty queue. Missing target Lines cannot be opened. Old task and routine records are history only. Confirm before clearing settled history; waiting runs are not cancelled. The Run and schedule views show host keep-awake problems. Permissions displays the new draft's usable default for the agent's default model, including separate Antigravity **Auto** and **Allow everything** choices, and scheduled-send permissions do not change a plain quota resume.

`#settings/<section>` still opens supported sections; `#assembly/<section>` works for existing sections too. `#settings/support` opens **About**. `#settings/session-import` closes Settings and opens **Nodes → Local → Project sessions by folder**. In that view, import, preview, sort, pin and create Lines as before. Only Local displays **Delete source**, folder deletion of the **currently shown** results, and batch source deletion (including imported and missing-folder records). Filters and the scan limit restrict the folder action. If selected entries are outside the current filters, the confirmation counts them explicitly; unsuccessful deletions remain selected. Paired nodes continue to offer batch import for eligible records without any source deletion actions. Local Git status and installation guidance are in Node runtime checks, not About.

Pin a local folder so it appears in the Sessions sidebar. Open the configuration icon on the local project row or the project group heading when grouped by project; it is available on Cores with `project-config-edit`. The form edits only files to copy and the setup command. A nonempty save preserves an existing legacy `check`; deleting an empty config closes the dialog only if the Core write succeeds. Verify that a registered local project appears in the Chat commands scope picker and that `/schedule` cannot be saved as a custom command.

Build and run the isolated Chromium journey; it verifies the entry points, confirms Settings and Node runtime checks omit the retired controls, reads back the actual source deletion and project file, and reloads Chat commands to confirm persistence:

```sh
pnpm build
/path/to/playwright-python packages/web/test/settings-browser.py --out /tmp/conclave-settings-evidence
```

Check `settings-appearance.png`, `settings-usage.png`, `settings-agents.png`, `settings-agents-upgrading.png`, `settings-agent-upgrade-log.png`, `general-about.png`, `general-search.png`, `schedule-search.png`, `delete-visible-confirm.png`, `sidebar-project-config.png`, `settings-readback.json`, `browser-errors.json`, and `db-and-git-snapshot.json`. Use the [Line workbench journey](16-line-workbench.md) for keyboard navigation, preserving Line selection and switching spaces, and the [two-node journey](10-core-node-federation.md) for remote import and sync.

Usage history discovery can use `conclave-io`. Run the `native-io`, `usage-scan`, and `usage-analytics` Vitest suites with `CONCLAVE_IO_BINARY` pointing at the built executable, then repeat with `CONCLAVE_IO_BACKEND=typescript`. Both paths read the same transcript records and checkpoints.

Core keeps one-time scheduled sends and the usage-limit resume queue. On restart, waiting and interrupted pre-v19 recurring occurrences are marked `routine-retired` and closed. The historical routine definitions and settled rows remain readable. The `triggers.save` and `triggers.fire` v19 methods still return `workflow-runs-retired`. The former v18 `routines.*` methods return JSON-RPC method-not-found.

```sh
pnpm exec vitest run packages/core/src/{schedule-service,workflow-trigger-schedules,legacy-table-archive}.test.ts
pnpm self:smoke
```
