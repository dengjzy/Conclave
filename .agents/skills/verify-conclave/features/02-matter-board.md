# 02 · Matters and Gate approval

The landing board groups Matters by the stages of the active space. Use the sidebar add button or Alt+N to create one. In its detail view edit the stage, title and custom fields, select a workflow and start it. A gate waits until approved. Inspect the step attempt, node, run status and named artifacts, then reload and reopen the matter. Run `workflow-web.py` to verify the DOM and the matching rows in `matters`, `work_runs`, `step_runs` and `artifacts`.

In the second space, the browser starts two parallel agents with Peer Bus enabled. Both agents exchange artifacts through MCP. Inspect the three delivered messages and open a step conversation from the timeline. The free conversation list still contains only the user's chat. See `peer-chat.png` and the matching `peer_messages` and `step_runs` rows. Node verification, human pause, retry and cancellation act on the selected run or step ID.
