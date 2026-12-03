# 05 · Settings, usage and automation

Open **Workbench settings** from the top bar, command palette or board configuration action. The 720px drawer opens over the workspace and uses the full width at 390×720. Its tabs manage the active space. Close the drawer with Escape, the Close control or a desktop backdrop click.

In **Workflows & nodes**, select a node card to save the default, test its connection, edit its transport or add an SSH/HTTP node. The **Nodes & sessions** view shares the node editor and lease actions. Confirm the default in the top-bar node switcher after F5. Approving a lease release requires a reason and confirmation. Use the visual workflow editor for parallel lanes, agent hosts, Peer Bus, Gate prompts and a success stage. Advanced JSON accepts pinned artifact inputs. Save a manual trigger bound to a Matter.

In **Resources & databases**, create a database resource, choose its node, enter the URI and load the read-only MCP example. Exercise create, edit and confirmed deletion for resources, nodes, workflows and triggers. Reopen both spaces after F5 and verify the database URI, node admission, lease mode and MCP tool allowlist in SQLite.

**Global preferences ↗**, Ctrl+, and the Call Dock gear open the global settings page. It covers agents, accounts, providers, permissions, concurrency, conversation commands and imports, MCP, skills, plugins, quota, usage history, appearance and debugging. Inspect the quota card’s reset credit and community announcement, then expand the session and weekly forecasts in usage history. The sandbox supplies deterministic quota responses. Conversation schedules have a dedicated global section.

Run the [browser journeys](01-workbench-spaces.md). Check `workspace-drawer.png`, `node-switcher.png`, `lease-verified.png`, `quota-announcement.png`, `usage.png`, `forecasts.png` and the `nodes`, `resources`, `workflows` and `triggers` tables in the snapshot.

Usage history discovery can use `conclave-io`. Run the `native-io`, `usage-scan`, and `usage-analytics` Vitest suites with `CONCLAVE_IO_BINARY` pointing at the built executable, then repeat with `CONCLAVE_IO_BACKEND=typescript`. Both paths read the same transcript records and checkpoints.

The top-bar **Settings** gear opens the five-category page. **Settings options** lists the sections for the selected category. Both `#settings/<section>` and the legacy `#assembly/<section>` open the corresponding section. Use `wave-w3.py` to check category navigation, both hash forms and the bounded external transcript cleanup.
