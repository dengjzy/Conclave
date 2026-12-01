# 工作台节点、资源与工作流

在侧栏新建工作台时，通用、ALOS FW 和自媒体创作预设分别给出日常事项、固件验证和内容审核所需的阶段与字段。工作流、节点和资源按 ID 关联，多个空间可以按权限共用同一节点。[内置预设](../packages/protocol/src/workbench-presets.ts) · [空间使用说明](../.agents/skills/verify-conclave/features/01-workbench-spaces.md)

## 配置数据库资源

1. 在「设置 → 节点与租约」查看当前空间可用的节点。使用本机服务时选 `local`。共享节点可设置并发数，独占节点一次仅允许一个使用者。
2. 在「设置 → 资源与数据库」新建资源，选择 `database`，填写名称、数据库 URI 或路径、所属节点和默认访问模式。
3. 在连接器中填入下方示例。先在 MCP 设置中配置名为 `reporting-db` 的服务，并确认它提供 `list_tables` 工具。该规则允许无参数的 `list_tables` 调用。
4. 保存后，在空间或事项中关联该资源。可在同一空间继续增加 `git_repo` 和 `directory` 资源。刷新后仍可按资源 ID 读回连接器和权限。

```json
{
  "mcpServerName": "reporting-db",
  "readOnlyRules": [{ "tool": "list_tables", "strictArgs": true, "args": {} }]
}
```

MCP 连接器还可声明 stdio 启动配置或 HTTP 地址。服务的读取规则和写工具可分别配置。台架节点示例包含 SSH 传输、独占租约和按参数限制的 MCP 读取规则，路径和主机名需对应实际部署。[资源连接器契约](../packages/protocol/src/resource.ts) · [Servo 节点配置](../templates/nodes/servo-gui.json)

## 在事项中运行 Gate

1. 打开「设置 → 工作流与触发器」，新建工作流。下面的步骤数组可以直接填入步骤编辑框。
2. 在同一空间创建并打开事项，选择刚保存的工作流，启动运行。
3. 当步骤等待人工处理时，在事项时间线批准 Gate。刷新后查看相同的运行与步骤。需要定时或按本地文件变更启动时，可在工作流设置中增加触发器。

```json
[
  {
    "key": "review",
    "kind": "gate",
    "title": "审核",
    "gate": { "prompt": "确认可以交付？" }
  }
]
```

需要检查特定产物时，可为 Gate 配置 `pinInputs` 来引用上游步骤的具名输出。批准会保存这些输入的摘要。运行快照和每次步骤尝试持久化到 SQLite，事项时间线可读回产物、步骤会话及 Peer Bus 消息。节点租约处于待核验状态时，从「节点与租约」核验；手动放行需要填写原因。[工作流与恢复](../.agents/skills/verify-conclave/features/09-workflow-runs.md) · [事项与 Gate 验收](../.agents/skills/verify-conclave/features/02-matter-board.md)

## 历史归档

协议 18 的 `audio.transcribe.v1` 事项动作曾将短 WAV 发送至专用节点，返回带时间码的转写段。升级到 SQLite v73 时，Core 将历史能力记录回填为对应事项的运行、步骤及产物，并将原表归档为 `_legacy_capability_runs`。当前工作流使用 Node Mesh 调度和通用输出契约。[迁移实现](../packages/core/src/workflow-history.ts) · [架构](ARCHITECTURE.md#2-空间事项与工作流)
