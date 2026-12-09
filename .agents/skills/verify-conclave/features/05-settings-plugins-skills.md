# 05 · Settings, usage and automation

Open **Settings** from the gear or ⌘, / Ctrl+,; press **Esc** to return without losing the current Line. **General** contains **Shortcuts**, **Notifications** (when available), and **About** (versions, share, repository and feedback). Check that the selected General sub-tab labels the section without a repeated visible heading or description; search for **About** and confirm the heading is visible in the result. **Local Agents** contains **Local Agents**, **Run**, **Permissions**, **Conversations** and **Chat commands**, gated where required. **Usage quota** links to **History**. Accounts, MCP, Skills, Plugins, Appearance and Debug retain their own entries.

**Scheduled sends and auto-resumes** has no permanent navigation tab. Open it via the footer clock, a chat queue, an automatic-resume quota card, or Settings search on a Core with `schedules`. A load failure must be distinguishable from an empty queue. Missing target Lines cannot be opened. Old task and routine records are history only. Confirm before clearing settled history; waiting runs are not cancelled. The Run and schedule views show host keep-awake problems. Permissions displays the new draft's usable default for the agent's default model, and scheduled-send permissions do not change a plain quota resume.

`#settings/<section>` still opens supported sections; `#assembly/<section>` works for existing sections too. `#settings/support` opens **About**. `#settings/session-import` closes Settings and opens **Nodes → Local → Project sessions by folder**. In that view, import, preview, sort, pin and create Lines as before. Only Local displays **Delete source**, folder deletion of the **currently shown** results, and batch source deletion (including imported and missing-folder records). Filters and the scan limit restrict the folder action. If selected entries are outside the current filters, the confirmation counts them explicitly; unsuccessful deletions remain selected. Paired nodes continue to offer batch import for eligible records without any source deletion actions. Local Git status and installation guidance are in Node runtime checks, not About.

Pin a local folder so it appears in the Sessions sidebar. Open the configuration icon on the local project row or the project group heading when grouped by project; it is available on Cores with `project-config-edit`. The form edits only files to copy and the setup command. A nonempty save preserves an existing legacy `check`; deleting an empty config closes the dialog only if the Core write succeeds. Verify that a registered local project appears in the Chat commands scope picker and that `/schedule` cannot be saved as a custom command.

Build and run the isolated Chromium journey; it verifies the entry points, confirms Settings and Node runtime checks omit the retired controls, reads back the actual source deletion and project file, and reloads Chat commands to confirm persistence:

```sh
pnpm build
/path/to/playwright-python packages/web/test/settings-browser.py --out /tmp/conclave-settings-evidence
```

Check `general-about.png`, `general-search.png`, `schedule-search.png`, `delete-visible-confirm.png`, `sidebar-project-config.png`, `settings-readback.json`, `browser-errors.json`, and `db-and-git-snapshot.json`. Use the [Line workbench journey](16-line-workbench.md) for keyboard navigation, preserving Line selection and switching spaces, and the [two-node journey](10-core-node-federation.md) for remote import and sync.

Usage history discovery can use `conclave-io`. Run the `native-io`, `usage-scan`, and `usage-analytics` Vitest suites with `CONCLAVE_IO_BINARY` pointing at the built executable, then repeat with `CONCLAVE_IO_BACKEND=typescript`. Both paths read the same transcript records and checkpoints.
