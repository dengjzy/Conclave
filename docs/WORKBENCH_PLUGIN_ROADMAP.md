# Protocol 18 workbench plugin proposals

This archived roadmap records five proposals for the former workbench template system. Protocol 19 moved workspace configuration, matters and workflow execution to the v2 catalog. The current extension contracts and operator journeys are documented in the architecture and plugin guide. [Workspace architecture](ARCHITECTURE.md#2-空间事项与工作流) · [Plugin installation and compatibility](PLUGINS.md)

| Protocol 18 proposal | Current implementation |
| --- | --- |
| Mount template-defined skills when launching an agent | The plugin installer validates `contributes.workbench.skillPaths` in existing packages. Operators manage agent skills in Settings. [Package validation](../packages/core/src/plugin-package.ts) |
| Edit publication records and feed a monthly digest | Historical task rows, including their publication data, are held in `_legacy_tasks`. The content studio preset gives new matters fields for publication channel and URL. [Workbench presets](../packages/protocol/src/workbench-presets.ts) |
| Resolve URLs with source plugins | The v1 plugin SDK retains source hooks for package compatibility and standalone consumers. A v2 matter can store its external reference and snapshot. [SDK](../packages/plugin-sdk/README.md) · [Matter fields](../packages/protocol/src/matter.ts) |
| Reuse a plugin worker across source polling calls | The standalone plugin transport opens a child process per operation. The source inbox and its polling service retired with protocol 19. [Plugin transport](../packages/core/src/plugin-process.ts) |
| Add structured steps, MCP tools and skills to template prompt presets | Workspace workflows use agent, parallel, exec and gate steps. Nodes and resources declare the MCP services available during a run. [Workflow schema](../packages/protocol/src/workflow.ts) · [Nodes and resources](WORKBENCH-NODES.md) |

Protocol 18 manifests can still declare `workbench` and `workbenchExtension`. Their presentation and capability-action metadata remain readable by the SDK and package manager. The v2 workspace editor reads its initial presets from the protocol package and persists operator edits through `workbenchesV2.save`. [Manifest schema](../packages/protocol/src/plugin.ts) · [Workspace journey](../.agents/skills/verify-conclave/features/01-workbench-spaces.md)
