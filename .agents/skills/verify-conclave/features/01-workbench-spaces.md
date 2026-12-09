# 01 · Workbench spaces

The Web client opens **Sessions** by default, ignoring a legacy Overview landing preference. Use **Quick Search** (⌘K / Ctrl+K) to switch existing spaces. Each space has its own sidebar and Git Graph, and restores its own active conversation or unsent draft. The Core catalogs and space data are unchanged; the old workbench editor is no longer an entry point in the Web shell.

Select a Line and reload. Verify the same Line is open. Switch to a second space and verify it has no rows or active Line from the first. Start a draft in the second space and reload to verify its text, then switch back and check that the original Line is open. Enter text in a free conversation draft, visit Git Graph or Nodes, return, and verify the text is still there. The terminal drawer hides without closing its daemon PTY.

Use the [Line workbench journey](16-line-workbench.md) and [two-node journey](10-core-node-federation.md) for local and federated checks, including the SQLite / daemon readback.
