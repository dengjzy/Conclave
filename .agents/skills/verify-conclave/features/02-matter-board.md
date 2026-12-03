# 02 · Matters and Gate approval

The top-bar **Inbox & matters** view opens the active space’s saved views. Use **New matter** in the top-bar **Create** menu or Alt+N, edit its fields and open the matter detail from a board card’s title. Switch between board and table, filter by stage, and check the cancelled and pending-approval counts. The board configuration action opens the workbench settings drawer over the current board. See [12 · Saved workbench views](12-saved-workbench-views.md) for the inspector, its **Start working** action and the saved view editor.

Choose a workflow and its target node in Matter detail. Inspect the build attempt and its output, verify the active lease and release it with a reason. Approve the Gate and compare the pinned digest with the build artifact after F5. A workflow with a success stage moves its Matter into that stage on successful completion. The shell journey tests consecutive approvals from a board card and the **Nodes & runs** queue.

In the second space, use the visual parallel template and assign two Claude lanes to the local node. Their MCP processes exchange two builds and a failure log via Peer Bus. Open the embedded step chat and check that **Conversation history** contains only the user’s conversation. Save a new revision with one SSH lane, a Gate and a success stage. Verify the reopened editor and compare the new definition with the completed run’s original snapshot.

Run `workflow-web.py` and `workspace-shell.py` using the [verification commands](01-workbench-spaces.md). Inspect `gate-pending.png`, `gate-approved.png`, `peer-chat.png`, `nodes-and-runs.png` and the `matters`, `work_runs`, `step_runs`, `artifacts`, `node_leases` and `peer_messages` rows in each sandbox snapshot.
