# 09 · 工作流执行与节点恢复

Web 与 MCP 经 v19 WebSocket RPC 访问运行记录，握手声明 `workflow-runs-v2`。Web 总览和节点的活动页显示当前空间的待处理 Run，可直接批准 Gate。交付页读取 `workspace.delivery`，从产物和提交跳回来源。

1. 在同一空间用 `matters.save`、`workflows.save`、`runs.start` 发起执行。重复 requestId 应返回原 Run。通过 `runs.steps`、`runs.worktrees`、`artifacts.list` 查看各通道历史和产物。
2. build 发布具名产物后在 `runs.approve` 批准 Gate。台架只能接收对应摘要的不可变副本。Worker 丢回执时重启 core，检查同一次接单、独占租约和下游报告。
3. 开启 `peerPolicy.enabled` 的协作步骤由 MCP 发布输出、唤醒另一会话和确认结束。查看发送记录、各 attempt、会话 stage 与租约，验证在途消息和人工接管的恢复顺序。
4. 将含两段会话、已复核转写与两种续跑排程的第 71 版测试库复制到临时目录，先迁到第 72 版，写入旧 UI 的空间、任务、会话和审核结果增量，经过 v73 归档后沿 v2 事项、Run、Step、Artifact 读回；重启一次并核对聊天记录和排程次数。

## 自动验证

- `pnpm self:smoke` 通过真实 v19 握手检查同键重试与 Gate 批准。
- `pnpm exec vitest run packages/core/src/schedule-service.test.ts packages/core/src/run-engine.test.ts packages/core/src/node-mesh.test.ts packages/core/src/peer-bus.test.ts packages/protocol/src/workflow.test.ts` 在临时目录检查迁移、执行、租约、Gate 与 Peer Bus。
- `node --import tsx .agents/skills/verify-conclave/scripts/workflow-peer.mjs` 从两个独立 agent 进程调用 MCP，经真实 WebSocket 与 daemon 生成两版镜像和一份失败日志。
- `node --import tsx .agents/skills/verify-conclave/scripts/workflow-servo.mjs` 加载 Servo 节点样板，通过只读 Agent 访问模拟台架。检查省略参数的 UART 读取可达，显式传入 `enableLogging` 和暂停后的请求均被拦截。
- `node --import tsx .agents/skills/verify-conclave/scripts/workflow-reconnect.mjs` 从含 v71 历史及 v72 差量的数据库副本启动，在 HTTP Worker 已接单、第二个 Run 等板和聊天回合仍有增量时终止 core。重启后用真实 RPC 核对历史产物、同一个 Worker 作业 ID、刷板次数、下游报告，以及断线前后的聊天内容。三个端到端脚本均可传入临时证据目录。

`conclave-io` 可流式重算节点产物快照的 SHA-256。使用 `node-mesh` 测试及 `workflow-reconnect.mjs` 检查同一摘要和恢复记录。可设置 `CONCLAVE_DAEMON_BACKEND=typescript CONCLAVE_IO_BACKEND=typescript` 重跑源码回退路径。
