# 工作台节点、资源与工作流

在侧栏新建工作台时，通用、工程研发和自媒体创作预设分别给出日常事项、开发验证和内容审核所需的阶段与字段。工作流、节点和资源按 ID 关联，多个空间可以按权限共用同一节点。[内置预设](../packages/protocol/src/workbench-presets.ts) · [空间使用说明](../.agents/skills/verify-conclave/features/01-workbench-spaces.md)

## 配置数据库资源

1. 在「工作台设置 → 工作流与节点 → 节点与租约」查看当前空间可用的节点。使用本机服务时选 `local`。共享节点可设置并发数，独占节点一次仅允许一个使用者。
2. 在「工作台设置 → 资源与数据库」新建资源，选择 `database`，填写名称、数据库 URI 或路径、所属节点和默认访问模式。
3. 在连接器面板填写服务名与只读工具白名单（或直接点「填入只读数据库示例」）。该示例要求在 MCP 设置中配好 `reporting-db` 并提供无参 `list_tables`。
4. 保存后，在空间或事项中关联该资源。可在同一空间继续增加 `git_repo` 和 `directory` 资源。刷新后仍可按资源 ID 读回连接器和权限。

```json
{
  "mcpServerName": "reporting-db",
  "readOnlyRules": [{ "tool": "list_tables", "strictArgs": true, "args": {} }]
}
```

MCP 连接器还可声明 stdio 启动配置或 HTTP 地址，服务的读取规则与写工具可分别配置。远程节点样板包含 SSH 传输、独占租约和按参数限制的 MCP 读取规则，实际使用时需把主机名与启动路径换成你的目标环境。[资源连接器契约](../packages/protocol/src/resource.ts) · [远程台架节点配置示例](../templates/nodes/servo-gui.json)

## 在事项中运行 Gate

1. 打开「工作台设置 → 工作流与节点 → 工作流与触发器」，新建工作流，在可视化步骤列表中添加步骤或展开「高级 JSON」导入步骤定义。
2. 在同一空间创建并打开事项，选择刚保存的工作流与目标执行节点，启动运行。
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

## 部署 Ubuntu Core 节点

在与目标同架构、glibc 版本不高于目标的 Linux x86-64 构建机上安装 pnpm 依赖和 Rust 工具链。归档包含 Node.js、Core、MCP、Web，以及 `runtime/conclave-daemon` 和 `runtime/conclave-io` 两个 Rust 可执行文件。已有 Linux x86-64 构建产物时，打包器可从 `CONCLAVE_DAEMON_BINARY` 和 `CONCLAVE_IO_BINARY` 读取它们。

```bash
pnpm build
node ./bin/conclave.mjs node-pack
node ./bin/conclave.mjs zero-gcc out/conclave-node-linux-x64.tar.gz
```

验证命令在临时目录解包，用只含归档运行时的 `PATH` 启动 Core 和 daemon。从 daemon 的 `info.features` 确认 `rust-daemon`，检查归档没有 `node-pty`，并经 Core 的终端 RPC 运行 `test -t 0` 及 `gcc`、`make`、`clang` 缺失检查。验证同时访问认证后的 `/health` 与 Web 入口。在目标机解包后也可运行 `./conclave zero-gcc`。

VM 100 开机后，在笔记本执行下面的 Bash 命令。脚本沿用手册中的 SSH 身份与已核对的主机密钥，安装相互独立的 Core 和 Daemon 用户服务。节点数据写到 `~/.local/state/conclave-node`。Pi 等 Agent CLI 由目标上的 `~/.local/bin` 或系统 `PATH` 提供。

```bash
CONCLAVE_SSH_OPTS=(-i "$HOME/.ssh/id_ed25519_dell" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o HostKeyAlias=ubuntu-build.local -o ConnectTimeout=6)
CONCLAVE_SSH_TARGET=swrd@ubuntu-build.local
./scripts/deploy-node.sh out/conclave-node-linux-x64.tar.gz "$CONCLAVE_SSH_TARGET" "${CONCLAVE_SSH_OPTS[@]}"
```

脚本先验证临时解包，再安装到 `~/.local/opt/conclave-node`，并等待 Core 的健康检查通过。重复运行同一归档会复用安装与正在运行的服务。换包升级涉及重启 Daemon 时，选在当前 PTY 和 Agent 会话结束后操作。

配对前保持笔记本上的主 Core 运行。若尚未启动，在单独终端运行 `pnpm start`。若主 Core 使用另一个数据目录，启动和后续 CLI 命令需指定同一个 `CONCLAVE_HOME`。

副 Core 在 Ubuntu 上监听 `127.0.0.1:43551`。在主 Core 所在机器建立 SSH 本地转发，将 Ubuntu 的 Token 直接通过管道送入配对命令。已有可用隧道时，直接执行配对管道即可。重连可复用同一个 `127.0.0.1:43552` 隧道地址。

```bash
set -o pipefail
ssh "${CONCLAVE_SSH_OPTS[@]}" -o ExitOnForwardFailure=yes -fN \
  -L 127.0.0.1:43552:127.0.0.1:43551 "$CONCLAVE_SSH_TARGET" &&
  ssh "${CONCLAVE_SSH_OPTS[@]}" "$CONCLAVE_SSH_TARGET" 'cat ~/.local/state/conclave-node/token' |
    node ./bin/conclave.mjs node-pair ubuntu-build ubuntu-build http://127.0.0.1:43552
```

也可以在「节点与会话」选择 **Conclave Core** 并填写同一个隧道地址和 Token。需要在注销后保持用户服务时，在 Ubuntu 验证 `loginctl show-user swrd -p Linger`，并按主机管理方式启用 linger。

### 配置 Pi 的 DeepSeek 或 Strata 路线

确保节点自检能找到 Pi。若需安装且 Ubuntu 已有 npm，可在 Ubuntu 上运行 `npm install --ignore-scripts --prefix "$HOME/.local" -g @earendil-works/pi-coding-agent`。装好后可从节点视图重新自检。

在主节点上把 DeepSeek 的实际模型 ID 和 API Key 文件路径填到 `DEEPSEEK_MODEL_ID` 和 `DEEPSEEK_KEY_FILE`，再运行保存与探测命令。命令从标准输入读取密钥，副节点为模型请求保存它。探测通过后，在节点视图用 `ubuntu-build` 开新会话并选择 **Pi → DeepSeek**，发送 `Reply with only READY.` 验证实际对话。

```bash
node ./bin/conclave.mjs node-pi-provider ubuntu-build DeepSeek \
  https://api.deepseek.com "${DEEPSEEK_MODEL_ID:?填入账号可用的模型 ID}" \
  < "${DEEPSEEK_KEY_FILE:?填入 API Key 文件路径}"
```

若节点只对某个非默认空间开放，在模型参数后加 `--space <空间 ID>`。

Strata 路线使用 Ubuntu 自己的环回地址和手册记录的模型 ID。将 `STRATA_KEY_FILE` 指向对应 API Key 文件。

```bash
node ./bin/conclave.mjs node-pi-provider ubuntu-build Strata \
  http://127.0.0.1:8080/v1 qwen3.8-flash-next-iq3_s-abliterated \
  < "${STRATA_KEY_FILE:?填入 API Key 文件路径}"
```
