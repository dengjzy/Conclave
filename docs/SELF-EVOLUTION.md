# Conclave 自我迭代指南（Task + Contract + Flow 闭环）

> 本文记录协议 18 的自治任务流。当前事项工作流、审批及重试见[技术架构](ARCHITECTURE.md#2-空间事项与工作流)。


Conclave 自身仓库的修复与演进直接复用标准的 **Task + Acceptance Contract + Flow + Worktree + Hidden Git Checkpoint** 闭环完成，不再单独维护平行的 `EvolutionService` / `EvolutionDialog` 子系统。

## 用 Conclave 修 Conclave 的标准流程

1. **创建任务**：在 Conclave 看板或通过 `tasks.create` 以当前 Conclave 仓库创建任务，建议开启 Worktree 隔离（如 branch `fix/<topic>`）。
2. **绑定或生成契约**：Conclave 读取仓库根目录的 `.conclave/project.json`：
   ```json
   {
     "setup": "pnpm install",
     "check": "pnpm check && pnpm run build && pnpm run self:smoke"
   }
   ```
   也可补充针对具体变更的反退化检查：
   - `pnpm run self:tests --base <startCommit>`（确保不删减断言、不新增 skip/todo、不增加相对路径 `vi.mock`）
   - 若涉及 Web UI 改动，按 [verify-conclave](../.agents/skills/verify-conclave/SKILL.md) 启动隔离 sandbox 并执行 Playwright 端到端校验
   - 如以性能/质量指标优化为目标，使用 `METRIC_SCORE=<value>` 开启 `FlowService` 指标棘轮，基于隐藏 Git Ref Turn Checkpoints 自动步进保留或回滚
3. **启动 Flow 自治闭环**：点击启动 Flow 后，`FlowService` 自动调度规划、Red-First 隐藏测试、实现（每轮附带 `refs/conclave/checkpoints/...` 快照）、契约门禁校验与异常挂起补给，全部门禁通过后进入 `review` 人工审核并合并。

## 硬门禁脚本

- [`scripts/self-smoke.mjs`](../scripts/self-smoke.mjs)（`pnpm run self:smoke`）：在临时 `CONCLAVE_HOME` 与随机 `127.0.0.1` 端口启动隔离 Core（无 daemon、无外部 agent），验证 `system.hello`、核心特性与 Contract / Flow RPC 往返可用。
- [`scripts/self-test-policy.mjs`](../scripts/self-test-policy.mjs)（`pnpm run self:tests --base <sha>`）：静态检查单测改动未出现删减测试用例、增加 skip/todo、空断言或新增相对路径 `vi.mock`。
