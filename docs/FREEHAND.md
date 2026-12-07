# Freehand CLI

Install Freehand 0.1.3 or newer with `uv tool install freehand-ai` or `pip install freehand-ai`. Run `freehand login` or configure credentials in Freehand, then recheck **Settings → External agents**. If you added a directory to `PATH`, restart Conclave so both core and daemon inherit it.

Conclave runs a daemon-owned Node bridge. Each turn launches `freehand -p - --json` in the conversation's workspace, sends the prompt on stdin, and streams reasoning, text, tool output, and usage from JSONL. The next turn resumes the same native session with `--resume`; the working directory is saved by Freehand. Stop cancels the child, not the bridge. Conclave records per-turn usage rather than counting Freehand's cumulative session totals repeatedly. Freehand 0.1.3 does not support ACP, and its headless path ignores `--fork`; Conclave forks via chat-history handoff instead.

**There is no sandbox or approval prompt.** Both **Default** and **Allow everything** run tools with your user permissions. The workspace directory is not a security boundary. Conclave does not start Freehand for stages that require read-only enforcement (including read-only references). Freehand uses its own provider, skills and MCP configuration, not Conclave-managed provider routes, skills, or MCP servers.

```sh
freehand --version
freehand status
freehand models
printf '%s\n' 'Reply with OK without using tools.' | freehand -p - --json
npx vitest run packages/core/src/agents/freehand/freehand-driver.test.ts
```

The fourth command makes a request to the configured model. The tests use a checked-in Freehand 0.1.3 capture from a local fixture and a deterministic CLI shim, with no provider credentials or network calls.
