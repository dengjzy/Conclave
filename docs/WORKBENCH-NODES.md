# Core 节点与空间

节点是一等 Core 对象。打开「节点」可接入 Core、测试连接、浏览项目会话，以及在当前空间允许的节点上打开 Line 或终端。快速切换器通过 `workbenchesV2.save` 保存该空间的默认节点。SSH / HTTP 节点的旧传输配置和元数据仍可读取和测试；要跨节点运行 Line 和 PTY，请配对远程 Core。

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

在管理机上执行下面的 Bash 命令。将 `<user>@<remote-host>` 换成目标 Ubuntu 节点的 SSH 用户名和主机地址，按需修改私钥路径，并确保目标主机密钥已核对并加入 `known_hosts`。脚本安装相互独立的 Core 和 Daemon 用户服务。节点数据写到 `~/.local/state/conclave-node`。Pi 等 Agent CLI 由目标上的 `~/.local/bin` 或系统 `PATH` 提供。

```bash
CONCLAVE_SSH_OPTS=(-i "$HOME/.ssh/id_ed25519" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=6)
CONCLAVE_SSH_TARGET='<user>@<remote-host>'
./scripts/deploy-node.sh out/conclave-node-linux-x64.tar.gz "$CONCLAVE_SSH_TARGET" "${CONCLAVE_SSH_OPTS[@]}"
```

脚本先验证临时解包，再安装到 `~/.local/opt/conclave-node`，并等待 Core 的健康检查通过。重复运行同一归档会复用安装与正在运行的服务。

更新已有节点时使用 `--upgrade`。它解包到临时目录并运行 `zero-gcc` 校验，再原子切换安装目录（旧目录保留为 `conclave-node.previous`，便于回滚）：

```bash
./scripts/deploy-node.sh out/conclave-node-linux-x64.tar.gz '<user>@<remote-host>' --upgrade "${CONCLAVE_SSH_OPTS[@]}"
```

`runtime/conclave-daemon` 与已安装版本相同时只重启 `conclave-node-core.service`，正在运行的 Agent 和 PTY 不受影响。daemon 变化时，脚本先用 `conclave ls --json` 统计活跃会话；有会话会打印数量并以非零状态退出，确认可以中断后再加 `--force`。任一步失败都会保留 `.previous` 并打印回滚命令。安装的服务由 systemd 监管，Core 在空闲时检测到新构建会自行退出，再由 `Restart=always` 拉起。

## 节点开机自启

`conclave node autostart` 只管理当前 `CONCLAVE_HOME` 的入口，必须显式执行；`conclave start` 不会顺手注册。每个数据目录按路径哈希得到独立的 label、unit 或注册表值名，默认实例和 `~/.conclave-demo` 之类的演示实例互不覆盖。

```bash
node ./bin/conclave.mjs node autostart status [--json]
node ./bin/conclave.mjs node autostart enable [--dry-run] [--json]
node ./bin/conclave.mjs node autostart disable [--json]
```

- macOS：`~/Library/LaunchAgents/com.conclave.node.<hash>.plist`。`enable` 写入文件并尝试用 `launchctl bootstrap` 注册到当前登录会话；注册失败只提示，下次登录仍会启动。
- Linux：有 `systemctl --user` 时写 `~/.config/systemd/user/conclave-node-<hash>.service` 并执行不带 `--now` 的 `systemctl --user enable`；没有 systemd 时回退到 `~/.config/autostart/conclave-node-<hash>.desktop`。
- Windows：当前用户 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 下的 `ConclaveNode<hash>` 值。命令通过 `--env-file` 读取同一数据目录下带归属标记的 `autostart.env`（`CONCLAVE_HOME` 与增强后的 `PATH`），不经过 shell。因为 Node 的 `--env-file` 不会覆盖从登录环境继承的 `PATH`，捕获的路径写在 `CONCLAVE_AUTOSTART_PATH`，由 `bin/conclave.mjs` 在启动 Core 和 Daemon 前应用。

生成的 plist、unit、desktop 和 env 文件都带固定标记 `com.conclave.node.managed`。目标已存在但没有该标记时，`enable` 与 `disable` 都会打印冲突路径并以非零状态退出，绝不覆盖或删除用户手写的文件；`status` 只读，始终以 0 退出并报告 `managed: false`。

`disable` 只取消下次开机启动：Linux 执行不带 `--now` 的 `systemctl --user disable` 后删除自己写的 unit，macOS 只删除 plist、不执行 `launchctl bootout`，Windows 删除 Run 值。正在运行的 Core、Daemon、Agent 和 PTY 不受影响。需要在登录前就启动 Linux 用户服务时，自行执行 `loginctl enable-linger <user>`；命令只打印提示，不会调用 sudo。

写入的 `PATH` 经过 `packages/core/src/runtime-path.ts` 增强，包含 nvm、fnm、Homebrew、pnpm 等目录，避免自启后的 Core 再启动 Agent 时出现 `spawn npm ENOENT`。

配对前保持主 Core 运行。若尚未启动，在单独终端运行 `pnpm start`。若主 Core 使用另一个数据目录，启动和后续 CLI 命令需指定同一个 `CONCLAVE_HOME`。

副 Core 在 Ubuntu 上监听 `127.0.0.1:43551`。在主 Core 所在机器上复用上述 SSH 变量，建立本地转发，并将副 Core 的 Token 直接通过管道送入配对命令。将 `<node-id>` 替换为唯一的节点 ID，`Build node` 可改为所需的显示名称。已有可用隧道时，直接执行配对管道即可。重连可复用同一个 `127.0.0.1:43552` 隧道地址。

```bash
set -o pipefail
ssh "${CONCLAVE_SSH_OPTS[@]}" -o ExitOnForwardFailure=yes -fN \
  -L 127.0.0.1:43552:127.0.0.1:43551 "$CONCLAVE_SSH_TARGET" &&
  ssh "${CONCLAVE_SSH_OPTS[@]}" "$CONCLAVE_SSH_TARGET" 'cat ~/.local/state/conclave-node/token' |
    node ./bin/conclave.mjs node-pair '<node-id>' 'Build node' http://127.0.0.1:43552
```

也可以在「节点」选择 **Conclave Core** 并填写同一个隧道地址和 Token。需要在注销后保持用户服务时，在目标 Ubuntu 节点以服务用户身份执行 `loginctl show-user "$USER" -p Linger`，并按主机管理方式启用 linger。

### 在副 Core 上使用 Pi

确保节点自检能找到 Pi。在 Ubuntu 上安装 Pi 后，使用 Pi 自己的登录命令或本机配置设好模型。保持副 Core 以同一用户运行，再从节点视图打开新会话，选择 **Pi** 并发送测试消息。
