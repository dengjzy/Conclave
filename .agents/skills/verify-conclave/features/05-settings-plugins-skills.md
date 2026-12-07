# 05 · Settings, usage and automation

Open **Settings** from the gear or ⌘, / Ctrl+,. The navigation offers Agents, Accounts, Model Providers, MCP, Skills, Plugins, Appearance, General, Usage and Debug, gated where necessary by Core capabilities. General contains shortcuts and existing conversation and runtime preferences; Usage links to history. Visit **Nodes** for pairing, connection checks and project sessions. The old assembly and workbench drawers are no longer Web entry points.

`#settings/<section>` opens a supported section; existing `#assembly/<section>` links still resolve when the section remains available. Verify the Shortcuts list and that the settings page opens and closes without losing Line selection using the [Line workbench journey](16-line-workbench.md).

Usage history discovery can use `conclave-io`. Run the `native-io`, `usage-scan`, and `usage-analytics` Vitest suites with `CONCLAVE_IO_BINARY` pointing at the built executable, then repeat with `CONCLAVE_IO_BACKEND=typescript`. Both paths read the same transcript records and checkpoints.
