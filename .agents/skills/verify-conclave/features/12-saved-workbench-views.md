# 12 · Saved workbench views

Create an engineering space and a content studio space. In the studio, capture a topic, attach a cover and add separate Bilibili, Xiaohongshu and YouTube plans. Switch between gallery, production board, table and schedule. The first three layouts show one entry for the topic and the schedule renders each channel independently. Use the inspector to read the cover and publication plans.

Copy the gallery into a custom view, change its ratio and save it. Open the editor again and update the stored view through Conclave MCP. A draft based on the old revision reports a conflict. Load the latest version and check that the renderer uses the new configuration. Use the Overview view pill to return to that same view and count.

Create a **Launch preset** with a default layout and select it under **Default launch preset** in the view editor. Click **Start working** in the topic preview. The first-message field is focused and Core has created no session. Reload the tab, return to the Inbox, then open the topic again. It reuses the conversation draft. Switch to engineering and back. Saved views, topic records and tabs follow their spaces, while the daemon retains the existing terminal.

```sh
pnpm build
CONCLAVE_REQUIRE_RUST=1 /usr/bin/python3 .agents/skills/verify-conclave/scripts/saved-workbench-web.py --out /tmp/conclave-saved-views
```

Inspect `result.json`, `browser-errors.json`, the desktop and mobile screenshots, `core.log`, `daemon.log`, and `db-and-git-snapshot.json`. The SQLite snapshot includes schema version 77, both spaces, the media attachment reference, the three publications, and the saved view and launch preset. The daemon readback includes the terminal that stayed alive across navigation and reload.
