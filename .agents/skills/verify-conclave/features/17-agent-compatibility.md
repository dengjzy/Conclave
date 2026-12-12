# 17 · Agent compatibility and drift

Run the compatibility inventory and confirm it covers all registered agents. Missing CLIs and versions above the verified baseline are informational. Check `--strict` against an installed version drift and confirm that the normal inventory still succeeds. `system.hello` advertises `agent-compatibility` and `system.environment` reports the optional `compatibility` data for detected agents.

```sh
pnpm exec vitest run packages/core/src/agent-compat.test.ts packages/core/src/agents/acp packages/core/src/chat-host.test.ts
pnpm agent:compat --check --json
pnpm agent:compat --live --agent freehand --out /tmp/conclave-compat-evidence
pnpm self:smoke
```

The live command uses the CLI's active account. With no `--agent`, it selects agents whose detectors confirm sign-in. An explicit `--agent` also permits CLIs whose detectors cannot report account state. Check `drift-report.json` for the detected version, catalog count, turn outcome, any unknown frames, and replay errors. Inspect `drift-report.md` and `fixtures/*.jsonl` for redaction. The live command owns its temporary Core, daemon and Git repositories and removes them after capture. The provider may retain the test turn in its native history. Reports remain in the output folder. `--update-matrix <id>` synchronizes the documented and protocol baselines after a version is verified.

Run `pnpm agent:compat --live --agent codex --out /tmp/conclave-codex-live` to verify the installed Codex app-server. Compare each model's `supportedReasoningEfforts` in the captured `model/list` response with the [composer journey](16-line-workbench.md). In 0.177.3, providers can omit Persistent even for GPT-6.3 Astra.

Run the [Freehand chat journey](14-freehand-chat.md) to exercise Wire Log display and copy on the final Web build. Its shim adds an unknown frame during a turn. The reply must complete and survive reload, and the inspected and copied frame must retain its type with the dummy credential redacted.

The [Line workbench journey](16-line-workbench.md) uses a newer version of the fake Claude CLI. Confirm Settings → Local Agents shows the advisory with the verified baseline and `pnpm agent:compat` tooltip (`agent-compatibility.png`). The same CLI must still start and finish a real sandbox Line.

For ACP restore, a provider response naming a missing session permits a fresh start. Authentication, cancellation, timeout, and MCP errors remain visible without discarding the saved session ID. A startup failure with no new ID does not update the provider session.

The [composer journey](16-line-workbench.md) exercises `antigravity-client-bypass` with a daemon-owned fixture CLI. Select **Allow everything**, send a message and reload. Switch to **Auto** and send again. The same web request now opens an approval card. Inspect `antigravity-permissions.png` and `native-auto-approval.png`. The Antigravity ACP suite replays startup and live mode changes and exercises questions, plans, reference writes and restricted stages.

The Antigravity catalog journey runs a fixture CLI against an isolated Gemini profile through a real Core and daemon. It reads the delivered model and active cleanup job from SQLite while the daemon still owns the live probe. It then verifies release and removal of the native summary, files and cleanup job after graceful termination and forced termination. `catalog-result.json` records delivery and exit times for both cases.

```sh
pnpm build
node --import tsx .agents/skills/verify-conclave/scripts/antigravity-catalog-rpc.mjs /tmp/conclave-antigravity-catalog
```

A Core and daemon started with a restricted service PATH must find the same user-installed CLIs as the environment check. The daemon wire test runs a bare executable from a fixture package-manager bin through native-session cleanup on each built daemon backend. The Kimi catalog test also starts a fixture whose Node interpreter needs the augmented PATH.

```sh
pnpm exec vitest run packages/core/src/native-daemon.integration.test.ts packages/core/src/agents/kimi/kimi-cli.test.ts
```
