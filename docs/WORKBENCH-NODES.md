# Core 节点与空间

节点是一等 Core 对象。打开「节点与会话」可接入 Core、测试连接、浏览项目会话，以及在当前空间允许的节点上打开 Line 或终端。快速切换器通过 `workbenchesV2.save` 保存该空间的默认节点。SSH / HTTP 节点的旧传输配置和元数据仍可读取和测试；要跨节点运行 Line 和 PTY，请配对远程 Core。

## 历史归档

Wave 4B 停止工作流、Gate、自动触发器、独占租约及工作流绑定的 MCP。旧 SQLite 表、运行快照、事项、节点配置和租约仍可读取；旧 v19 工作流 RPC 明确返回 `workflow-runs-retired`，Peer Bus 方法返回 `peer-bus-retired`。协议 18 的能力运行在 SQLite v73 的[迁移](../packages/core/src/workflow-history.ts)中已回填为历史运行、步骤与产物，原表保留为 `_legacy_capability_runs`。外部收件与交付回执由 [Bridge](CONCLAVE-BRIDGE-SPEC.md) 管理。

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
