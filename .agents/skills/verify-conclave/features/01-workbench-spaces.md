# 01 · Workbench spaces

The Web client opens **Lines** by default, ignoring a legacy Overview landing preference. Use **Quick Search** (⌘K / Ctrl+K) to switch existing spaces. Each space has its own sidebar and Branch Map, and restores its own active conversation or unsent draft. The Core catalogs and space data are unchanged; the old workbench editor is no longer an entry point in the Web shell.

Open two Line tabs and reload. Verify the order and the selected tab. Switch to a second space, verify it has no rows or tabs from the first, reload, then switch back and verify the tab strip. Enter text in a free conversation draft, visit Branch Map or Nodes, return, and verify the text is still there. The terminal drawer hides without closing its daemon PTY.

Use the [Line workbench journey](16-line-workbench.md) and [two-node journey](10-core-node-federation.md) for local and federated checks, including the SQLite / daemon readback.
