<div align="center">

# Conclave

**面向事项、工作流与自由会话的多 Agent 本机工作台**

Claude Code · Codex · Antigravity · Pi · OpenCode · Cursor · DeepSeek Harness · ZCode · Kimi · Gemini · Grok · omp

工作流与人工审批 · 执行节点与租约 · 独立 Worktree 隔离 · 额度监控与自动换号 · 自动化与定时调度

![Version](https://img.shields.io/badge/version-0.0.1--web-blue)
![Platform](https://img.shields.io/badge/platform-Linux%20%C2%B7%20macOS%20%C2%B7%20Windows-green)
![Agents](https://img.shields.io/badge/agents-12%20supported-8A2BE2)
![Architecture](https://img.shields.io/badge/architecture-Node%20Daemon%20%2B%20Core%20%2B%20Web-orange)

[快速开始](#快速开始) · [核心能力](#核心能力) · [架构设计](#架构设计) · [支持的-agent](#支持的-agent) · [快捷键](#快捷键)

</div>

---

## 为什么使用 Conclave

Conclave 直接驱动你在本机装好、登录好的各 Agent CLI，配置与登录凭据完全沿用本机环境，无需重新配置 API Key。

在一个空间里管理事项、项目资源、工作流和自由会话。Agent 与终端进程由本机 daemon 持有，关闭网页后可以继续运行。

## 核心能力

- **空间与事项**。从通用、工程研发或自媒体创作预设创建工作台，配置阶段、自定义字段、节点与资源。在侧栏切换工作台，看板与列表按该工作台的阶段展示事项。
- **工作流与审批**。从事项启动工作流，按默认节点或切换目标节点执行，沿时间线跟踪每个步骤、尝试与产物。在 Gate 审批固定版本的产物，支持人工暂停、核查、重试与取消。
- **节点与资源**。为本机、SSH 或 HTTP 执行节点配置并发与独占租约。资源可以是 Git 仓库、目录或只读数据库。Agent 步骤可通过 MCP 读取授权资源，通过 Peer Bus 自主协商投递消息与产物。
- **自由会话**。支持跨 Agent 移交、双栏分屏、固定、搜索与归档。文件编辑器、Git 检查器、终端和端口面板直接在工作区打开。
- **额度与定时**。状态栏展示账号额度、重置窗口与社区公告，设置页提供用量历史与预测。额度重置后可自动续跑，支持单会话定时发送与工作流定时/目录触发器。

## 架构设计

Web 通过 WebSocket RPC 访问 core。core 持久化空间、事项、会话、工作流快照和租约，daemon 管理 Agent 进程及 PTY。协议 19 的 Web 和 core 一起升级，daemon 使用协议 3。数据库升级到 SQLite schema 73 时会对账并归档旧表。迁移与恢复细节见[技术架构](docs/ARCHITECTURE.md#从协议-18-升级)。

## 支持的 Agent

Conclave 深度适配主流的本机编程 Agent CLI：

| Agent | 接入机制 | 权限与运行模式 | 任务协同 | 会话移交 |
|---|---|---|:---:|:---:|
| **Claude Code** | `claude -p`（stream-json） | 逐项确认 · 自动接受编辑 · 规划模式 | ✓ | ✓ |
| **Codex** | `codex app-server` | 逐项确认 · 自动 · 规划 · 只读 | ✓ | ✓ |
| **Antigravity** | 本机 Antigravity CLI / ACP 驱动 | 默认 · 自动编辑 · 免授权模式（Bypass） | ✓ | ✓ |
| **Pi** | `pi --mode rpc` | 默认 · 自动 · 规划 · 只读 | ✓ | ✓ |
| **OpenCode** | `opencode acp` | Build · 自动 · Plan · 只读 | ✓ | ✓ |
| **Cursor** | `cursor-agent acp` | Agent · Plan · Ask | ✓ | ✓ |
| **DeepSeek Harness** | `dsh --profile conclave` | 默认 · 自动 · 规划 · 只读 | ✓ | ✓ |
| **ZCode** | `zcode app-server` | 修改前询问 · 自由编辑 · 规划 · 只读 | ✓ | ✓ |
| **Kimi Code** | `kimi acp` | Default · Plan · Auto | ✓ | ✓ |
| **Gemini CLI** | `gemini --acp` | Default · Auto Edit · Plan | ✓ | ✓ |
| **Grok** | `grok agent stdio` | Default · Plan · Auto · YOLO (Bypass) | ✓ | ✓ |
| **omp** | `omp acp` | Default（直接改文件，命令前确认） | ✓ | ✓ |

---

## 快速开始

### 运行环境
- Node.js ≥ 22.13
- pnpm ≥ 10.0
- 本机已安装并登录至少一个上述支持的 Agent CLI

### 一键启动

克隆后安装依赖，执行一行 `pnpm start` 即可自动完成前端按需编译、后台守护进程拉起与服务启动：

```bash
git clone https://github.com/dengjzy/Conclave.git
cd conclave
pnpm install
pnpm start
```

服务就绪后，终端会直接输出带鉴权 Token 的可访问链接：
- **本机访问**：`http://127.0.0.1:43551/conclave?token=...`
- **局域网访问**：`http://<LAN_IP>:43551/conclave?token=...`（启动时加 `--host` 参数）

> **说明**：`pnpm start` 内部已集成一体化启动逻辑，会自动检测并按需编译前端、自动在后台拉起 Daemon 守护进程并启动 Core 服务，**无需手动执行 `pnpm build`**。

#### 常用命令与选项

- **局域网 / 手机访问**：`pnpm start -- --host`（允许通过局域网 IP 跨设备访问）
- **启动后自动打开浏览器**：`pnpm start -- --open`
- **查看运行状态**：`pnpm status`（实时查看 Daemon、Core 进程状态及连接入口）
- **停止服务**：`pnpm stop`
- **Agent 健康自检**：`pnpm doctor`（检查各 Agent CLI 连通性）
- **源码开发模式**（仅限修改 Conclave 自身代码时使用）：`pnpm dev`（提供 Vite 热重载前端开发服务器与内核实时编译）

---

## 快捷键

| 快捷键 | 功能说明 |
|---|---|
| <kbd>Alt</kbd> <kbd>N</kbd> | 在当前空间新建事项 |
| <kbd>Alt</kbd> <kbd>1–9</kbd> | 切换工作台空间 |
| <kbd>Ctrl</kbd> <kbd>`</kbd> | 打开 / 关闭内置终端面板 |
| <kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>E</kbd> | 打开 / 关闭文件管理面板 |
| <kbd>Ctrl</kbd> <kbd>P</kbd> | 快速文件定位与切换 |
| <kbd>Ctrl</kbd> <kbd>,</kbd> | 打开偏好设置 |
| <kbd>Ctrl</kbd> <kbd>F</kbd> | 在当前会话中搜索 |
| <kbd>Enter</kbd> | 发送输入内容（Agent 繁忙时自动排队） |
| <kbd>Shift</kbd> + <kbd>Enter</kbd> | 输入框换行 |
| <kbd>Esc</kbd> | 中断当前回合 / 关闭弹层 |

---

## 本地优先与数据安全

- **完全本地化**：会话、事项记录与 worktree 均保存在本地目录 `~/.conclave/`，无任何云端上报。
- **服务监听与鉴权**：核心服务支持本地及局域网访问（`pnpm start` 默认监听 `127.0.0.1`，可通过 `CONCLAVE_HOST` 或 `--host` 指定），所有 WebSocket 及静态资源访问均由会话 Token 严格鉴权保护。
- **参数隔离**：Agent 命令行通过参数数组形式直接 Spawn 启动，避免 Shell 注入风险。
- **改动可追溯**：Git worktree 清理前严格校验未提交改动与独有提交，确保工作成果安全无损。

---

## 许可证

[Apache License 2.0](LICENSE)
