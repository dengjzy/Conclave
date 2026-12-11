# Antigravity

Conclave 直接通过官方 `agy` CLI（`>= 1.5.0`，内置 `agy acp --stdio`）接入 Antigravity。

## 运行时与升级

- Conclave 自动探测 `PATH` 与标准安装路径（Linux/macOS 的 `~/.local/bin`、`/usr/local/bin`，Windows 的 `%LOCALAPPDATA%\agy\bin`）中的 `agy` CLI，校验其支持 `acp` 子命令且版本 `>= 1.5.0`。
- 启动时直接以 `agy acp --stdio` 运行；用户只需在终端执行 `agy update`（或在 设置 → 外部智能体 点击升级），新模型、思考档位、权限模式与斜杠命令即通过 ACP 握手自动生效。
- 未安装或版本低于 `1.5.0` 时，设置 → 外部智能体 会提供官方安装命令（macOS/Linux：`curl -fsSL https://antigravity.google/cli/install.sh | bash`；Windows PowerShell：`irm https://antigravity.google/cli/install.ps1 | iex`）。

查询模型目录时，Core 根据当前 CLI 的 `agy acp --help` 决定是否传入 `--include-default-customizations=false`。支持该参数的版本会跳过默认插件、MCP 和规则的加载。ACP 探测的超时为 45 秒。收到模型并登记临时会话后即可返回，进程退出与原生记录清理由后台完成。

## 登录与多账号隔离

Conclave 用 `oauth-personal`（Google 账号）认证：

- **默认账号（本机账号）**：直接复用 `~/.gemini/antigravity-cli` 与系统钥匙串中的登录态；通过 Conclave 发起默认账号登录时，会预先写入 `cache/antigravity-keyring-unavailable` 以便凭据可持久化到 `antigravity-cli/antigravity-oauth-token`。
- **托管多账号（设置 → 账号）**：每个新增账号使用独立状态目录 `~/.conclave/agent-accounts/antigravity/<id>`。
  - Conclave 通过 `--gemini-dir <accountHome>` 启动 `agy acp --stdio`，并写入 `<accountHome>/antigravity-cli/cache/antigravity-keyring-unavailable` 标记，强制该进程将 OAuth 凭据隔离保存在 `<accountHome>/antigravity-cli/antigravity-oauth-token`（权限 `0600`），既不会读取默认账号在系统钥匙串里的登录，也不会覆盖它；同时无需改动进程的 `$HOME`，Git/SSH/`gh`/`glab` 等工具配置在任何项目工作目录（`cwd`）下均完全正常。
  - 账号之间共享 `config`、`skills` 以及 `conversations`（`antigravity-cli/conversations`），而 `brain`、`cache` 与摘要库保持各账号私有。某个账号额度耗尽后，在 Conclave 切换到另一账号即可无缝续聊同一会话（恢复时按需安全拷贝该会话已登记的 `brain/<id>` 产物）。
- 重新登录在独立临时目录 `.conclave-login` 中完成，成功后才原子替换凭据；取消或关闭登录终端保留原登录。

## 权限模式

| Conclave | `agy` CLI | 行为 |
|---|---|---|
| ask | `default` | 修改文件、运行命令前先请求批准 |
| acceptEdits | `accept-edits` | 自动批准修改文件，运行命令仍需批准 |
| plan | `plan` | 只读规划模式 |
| auto | `auto` | 自动批准文件修改和常规命令，联网搜索等工具仍可请求审批 |
| bypass | `auto` | 在允许全部放行的会话中，Conclave 自动应答常规工具的审批请求。提问和计划审核仍由用户回答，只读参考项目的写入请求仍会被拒绝 |

## 多目录与会话能力

- 当 `agy` 在 `initialize` 中声明 `sessionCapabilities.additionalDirectories` 时，Conclave 直接在 `session/new` 传入附加项目目录；否则回退为在首条消息线路帧附上附加目录说明。
- 会话期间自动接收 `available_commands_update` 透出的会话斜杠命令（如 `/compact` 等），并从 `configOptions` 与 `models.availableModels` 提取每个模型可用思考档位。

## 用量额度

设置 → 用量额度和底部用量栏显示 Antigravity 的额度与订阅方案：

- 读取 `antigravity-cli/antigravity-oauth-token`（兼容嵌套 `{ token, auth_method, id_token_email }` 格式；本机默认账号还支持从系统钥匙串读取 `service = "gemini"` / `username = "antigravity"`，兼容 macOS `security find-generic-password` 的 `go-keyring-base64:` 编码及 Linux `secret-tool`），直接使用 `id_token_email` 或回退请求 Google `userinfo` 接口获取邮箱。
- 若访问令牌已过期，Conclave 使用随附的 `refresh_token` 在内存中换取新访问令牌并缓存至提前一分钟过期，从不改写磁盘上的凭据文件。
- 当本地缺少 `cache/default_project_id.txt` 时，先调用 `v1internal:loadCodeAssist`（`ideType: "ANTIGRAVITY"`）解析 `cloudaicompanionProject` 与订阅层级（`plan`），再向 `v1internal:retrieveUserQuotaSummary` POST `{"project": project_id}`（依次尝试 `daily-cloudcode-pa` 与 `cloudcode-pa`），使用 `antigravity/acp/<version>` 格式的 `User-Agent`。
- 每个桶按 `window`（或 `bucketId` 的后缀）分成 5 小时和每周两种窗口，`remainingFraction` 换算成已用百分比，标了 `disabled` 的桶不显示。通用 Gemini 桶（`gemini-5h`、`gemini-weekly`）计为账号自己的额度；其余模型专属或共享分组桶（如 `Gemini 4 Argon`、`Claude and GPT models`）以组名标出。
- Google 拒绝刷新（`invalid_grant`）时显示登录已过期，可以在 设置 → 账号 里重新登录。

## 已知边界

- 发送后 30 秒没有任何回合事件时显示等待提示，6 分钟仍无事件则停止并提供重试入口，不自动重发。该计时只针对首次响应；工具已开始后，后续模型请求仍可能较慢。
- 模型调用失败（例如额度用尽）不会作为 JSON-RPC 错误返回，而是作为一段回复文字，回合照常以 `end_turn` 结束。
- Conclave 拒绝针对只读参考项目的文件写入和编辑审批。Accept Edits、Auto 和「全部放行」下，CLI 可能直接执行命令，此类写入受 CLI 自身的安全边界与会话提示约束。
