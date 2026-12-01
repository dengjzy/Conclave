# 04 · Files, Git and terminal

From a conversation with a project open Files, edit a text file and review its diff in the Git inspector. Open Terminal, run a command and refresh. Sessions belong to the daemon. Check terminal rows and daemon sessions in the sandbox snapshot. Ports lists development services on the local machine.

Worktree allocation and cleanup remain core operations. A clean checkout may be removed by the user. Check `gitWorktrees.porcelain` for the exact paths and refs.

`workflow-web.py` edits `index.js` in the sandbox project, inspects the diff, executes a shell command, reloads the terminal and opens Ports. The SQLite terminal ID must match a live daemon session. Inspect `git-diff.png`, `terminal-restored.png` and `db-and-git-snapshot.json`.
