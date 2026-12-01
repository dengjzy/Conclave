# 01 · Workbench spaces

Create two spaces from the switcher. Templates supply editable stages and fields. Alt+1–9 switches spaces. Add a Matter, free conversation, resource and node to each space. Confirm the sidebar, board and scoped settings only show their own entries. Reload each selection and reopen settings to confirm the persisted configuration.

Open a second free conversation in the first space using the sidebar’s “Open in right split pane” action. After F5, confirm both transcripts, their left–right order and the focused pane. At 390 pixels wide, switch to the second space through the mobile drawer and check that both conversations from the first space are hidden. Switch back, reopen the saved pair, and close one pane to return to a single conversation.

Run `workflow-web.py` as described in [the verification skill](../SKILL.md). Inspect `split-restored.png`, `mobile-space-switcher.png`, both space screenshots, `result.json` and the conversations grouped by space in `db-and-git-snapshot.json`.
