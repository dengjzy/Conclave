# 14 · Freehand chat

Open a draft in a fresh workbench, select Freehand and start a text turn. The **Default** mode description must say that Freehand uses your permissions without sandboxing or approval prompts. A running turn streams text and shows its command card. Reload the page, check that the first reply remains, then stop the chat process and send a second prompt in the same conversation. Check that Freehand uses `--resume` and that SQLite holds the same provider session ID for both stages.

With wire logging enabled, the fixture sends a new event type between two text chunks and adds an extra field to a known text event. The turn still completes. Before and after reloading, the inspector's **Raw data** tab shows the new event, with the Bearer token redacted in both the expanded detail and copied JSONL.

```sh
pnpm build
python3 .agents/skills/verify-conclave/scripts/freehand-web.py --out /tmp/conclave-freehand-web
```

The browser journey launches a sandbox with an isolated CLI shim, writes `freehand-chat.png`, `freehand-wire.png` and `browser-errors.json`, and verifies the conversation and its provider session IDs in `db-and-git-snapshot.json`. The driver tests cover live/replay parity, failure, cancellation, and settings with a real 0.1.3 wire capture and a fake CLI. See [Freehand CLI](../../../../docs/FREEHAND.md) for installation and compatibility.
