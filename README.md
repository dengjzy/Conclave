<div align="center">

# Conclave

**面向工作线（Lines）、多节点与 Agent 自由协作的极简多 Agent 连接器**

Claude Code · Codex · Freehand · Antigravity · Pi · OpenCode · Cursor · DeepSeek Harness · ZCode · Kimi · Gemini · Grok · omp

入口 / 上下文 / 出口 · 工作线与薄索引 · 纯 Git 分支图 · 位置透明多节点 · Agent-to-Agent CLI · 外围 Bridge 解耦

![Version](https://img.shields.io/badge/version-0.2.0-blue)
![Platform](https://img.shields.io/badge/platform-Linux%20%C2%B7%20macOS%20%C2%B7%20Windows-green)
![Agents](https://img.shields.io/badge/agents-13%20supported-8A2BE2)
![Architecture](https://img.shields.io/badge/architecture-Rust%20Daemon%20%2B%20Core%20%2B%20Web-orange)

[English](README.en.md) · [设计理念](#设计理念) · [核心能力](#核心能力) · [Agent-to-Agent CLI](#agent-to-agent-cli) · [外围-bridge](#外围解耦conclave-bridge) · [支持的-agent](#支持的-agent) · [快速开始](#快速开始)

</div>

---

## 设计理念

模型和原生 Coding Agent 越来越强，连接器/编排层不应该替模型写死提示词，也不应该用厚重的看板、字段和固定工作流束缚人的自由度。Conclave 遵循四条极简原则：

1. **只提供上下文，定义入口和出口，把选择权交还给模型与人**（受 [FreeHand](https://github.com/microsoft/FreeHand) 启发）  
   不向 Agent 注入隐藏系统提示词，不强制套用固定的状态机或审批流程。Conclave 只负责把目录/分支/历史上下文干净地交给 Agent，让外部事件通过统一入口进来、让结果通过显式出口出去。
2. **用「工作线（Line）」与极薄索引替代重型项目管理**（受 [PenEcho](https://github.com/penecho/penecho) 启发）  
   没有预定义项目类型或繁琐配置，一切直接从一条对话开始。每条工作线自动在工作区沉淀极薄的 `.conclave/lines/<slug>.md` 索引和按轮拆分的 Work 摘要，配合「Git Graph」与「无仓库会话」区，清晰呈现多线并行与分支脉络。
3. **位置透明的多节点执行**  
   无论 Agent 跑在本机还是远端机器（通过联邦 Core 节点），选目录、建目录、文件编辑、`@` 搜索、图片附件、Git diff 和分支检查保持一致体验。
4. **外围集成彻底抽离到 `conclave-bridge`**  
   Webhook、GitHub Issues、RSS/Atom 采集、通知回写、归档与自动化规则不属于核心工作台，全部放到零依赖独立组件 [`conclave-bridge/`](conclave-bridge/README.md)，通过清晰稳定的契约（[`docs/CONCLAVE-BRIDGE-SPEC.md`](docs/CONCLAVE-BRIDGE-SPEC.md)）与 Conclave 对接。

---

## 核心能力

- **会话与 Git Graph**：侧栏按运行状态、项目或节点分组，可筛选会话。顶栏在「会话」「Git Graph」「节点」之间切换。Git Graph 显示仓库提交与关联会话，可筛选为仅看关联会话的节点。
- **跨 Agent 无缝移交与分叉**：任意工作线中一键切换另一个已安装 Agent（甚至切换到另一个节点），完整上下文与工作区直接延续；支持从任意已结束回合分叉（Fork）探索平行方案。
- **关联子线**：侧栏汇总父线和子线的状态。可从父线聊天中的委派子任务卡片打开子线；有多条子线时，用面板左侧的图标栏一键切换。
- **薄索引与入口/出口检视**：会话右侧 Inspector 内置 `line.md` 预览（含 Work 计数与 Token 估算）以及 `入口/出口` 面板，查看外部来源（`origin`）并按需触发 `~/.conclave/exits.json` 中配置的出口动作。
- **位置透明多节点**：连接远端 Core 节点后，直接浏览或创建远端目录、上传图片附件、查看远端分支与 Git 变更、在远端节点启动或移交 Agent。
- **Daemon 守护与本机零配置复用**：直接驱动你本机已安装并登录的 Agent CLI，沿用原有登录态与配置；Agent 与终端进程由独立 Rust daemon（提供 TypeScript 回退）托管，刷新或关闭浏览器页面不会中断正在运行的 Agent。
- **内置终端、代码编辑、额度与定时**：按需唤起终端、文件编辑器、Git 检查器与端口面板；状态栏展示账号额度、重置窗口与定时发送状态。

---

## Agent-to-Agent CLI

Conclave 既是面向人的 Web 工作台，也是一个面向 Agent 或脚本的统一 CLI（`./bin/conclave.mjs`）：

```bash
# 查看已检测到的 Agent（可加 --all-nodes 同时列出所有在线联邦节点）与运行中的工作线
node ./bin/conclave.mjs agents --all-nodes
node ./bin/conclave.mjs ls

# 启动一条新工作线并等待本轮结果（--progress 向 stderr 输出心跳；可加 --node 指定远端节点）
node ./bin/conclave.mjs ask --agent codex --dir /path/to/repo --progress -- "检查鉴权回归并给出修复建议"

# 异步拉起后等待、续发、跨 Agent 移交、读取历史或停止
node ./bin/conclave.mjs ask --agent freehand --dir /path/to/repo --no-wait -- "先梳理变更范围"
node ./bin/conclave.mjs wait <conversationId> --progress
node ./bin/conclave.mjs send <conversationId> -- "继续补齐单测"
node ./bin/conclave.mjs handoff <conversationId> --to codex -- "Review 上一轮改动"
node ./bin/conclave.mjs read <conversationId> --limit 10
node ./bin/conclave.mjs stop <conversationId>
```

### Agent 自由互通（默认开启 + 轻量目标菜单 + 来源溯源）

普通人工创建的工作线**默认开启** Agent 自由互通：Core 会在 `CONCLAVE_HOME/bin` 下原子生成 `conclave` 启动器并追加到子进程 `PATH` 末尾，同时注入 `CONCLAVE_HOME`、`CONCLAVE_CONVERSATION_ID` 与 `CONCLAVE_BIN`（不向对话里偷塞系统提示词）。外部 Bridge/Webhook 入口草稿与通过 `conclave ask` 派生的子工作线默认关闭互通以防越界或无限递归，均可一键开启。

点击顶栏 **「Agent 自由互通」** 弹出轻量菜单，可随时开关、在「全部可用」与「自选目标」（覆盖本机及所有在线联邦节点的 Agent）之间切换，空闲会话可直接点「立即生效」重启进程。通过 `conclave ask` 派生出的子工作线会自动记录 `conclave://line` 来源，并在顶栏和 Inspector 中显示可点击的 `← 来自 <原工作线>` 跳转链接。

---

## 外围解耦：`conclave-bridge`

外围信息输入与产物交付由独立的 [`conclave-bridge/`](conclave-bridge/README.md) 承担（零外部依赖，纯 Node.js ≥ 22.13 + 内置 SQLite）：

- **Entry（入口）**：将 Webhook、GitHub Issues、RSS/Atom 或本地 CLI 输入写入目标工作区的 `.conclave/inbox/<slug>-<digest>.md`，并调用 Core 的 `POST /api/lines` 创建带 `origin` 元数据的工作线（默认只生成草稿，人工审核后再启动）。
- **Exit（出口）**：在 `~/.conclave/exits.json` 注册自定义命令或 Webhook，或将完成事件转发至 `conclave-bridge` 进行幂等投递、外部通知与产物归档。

Bridge 的看板和收件箱按任务记录多次 Run。实现回合完成后自动进入审查，审批、问题和修改意见直接回到原 Line。父任务可使用 DAG、人工 Gate 与多成员 Council。项目知识保存在独立 Markdown Vault。Stats 按执行节点、Agent、模型和角色汇总用量。周期任务由 Bridge Autopilot 管理，项目也可以启用外部 CLI 会话跟踪。

完整契约见 [`docs/CONCLAVE-BRIDGE-SPEC.md`](docs/CONCLAVE-BRIDGE-SPEC.md)，运行与配置示例见 [`conclave-bridge/README.md`](conclave-bridge/README.md)。

---

## 架构设计

![Conclave Architecture](docs/assets/conclave-architecture.svg)

- **薄桥契约**：Core 只提供 Entry / Context / Exit；Webhook、GitHub、RSS 接入与结果发布由外部 `conclave-bridge` 负责。
- **上游兼容性**：运行 `pnpm agent:compat` 查看 CLI 版本与已验证基线；设置里的「新版未验证」提示不会阻止运行。
- **单协议真相源**：`packages/protocol` 定义全部 Zod schema（Core 协议 19，Daemon 协议 3）。
- **严格进程边界**：`daemon` 独占 Agent 进程与 PTY；`core` 管理工作线、索引、联邦节点、Git 与 SQLite 持久化；`web` 为纯浏览器客户端，不含 Electron 依赖。
- 详细架构与迁移说明见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

---

## 支持的 Agent

Conclave 深度适配 13 款主流本机编程 Agent CLI（新增 [Freehand](docs/FREEHAND.md) 支持）：

| Agent | 接入机制 | 权限与运行模式 | 工作线 & CLI | 跨 Agent 移交 |
|---|---|---|:---:|:---:|
| **Claude Code** | `claude -p`（stream-json） | 逐项确认 · 自动接受编辑 · 规划模式 | ✓ | ✓ |
| **Codex** | `codex app-server` | 逐项确认 · 自动 · 规划 · 只读 | ✓ | ✓ |
| **Freehand** | `freehand -p - --json` | 默认 · 全部放行（遵循 Freehand 原生权限模型） | ✓ | ✓ |
| **Antigravity** | 本机 Antigravity CLI / ACP | Default · Accept Edits · Plan · Auto · 全部放行 | ✓ | ✓ |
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
- pnpm ≥ 10.0（以及可选 Rust / Cargo 工具链用于编译原生 Rust daemon）
- 本机已安装并登录至少一个上述支持的 Agent CLI

### 一键启动

```bash
git clone https://github.com/dengjzy/Conclave.git
cd Conclave
pnpm install
pnpm start
```

服务就绪后，终端会输出带鉴权 Token 的访问地址：
- **本机访问**：`http://127.0.0.1:43551/conclave?token=...`
- **局域网访问**：`http://<LAN_IP>:43551/conclave?token=...`（启动时加 `--host`）

> 试用时可用隔离目录运行，避免影响日常数据：`CONCLAVE_HOME=~/.conclave-demo pnpm start -- --open`

#### 常用命令

- `pnpm start -- --open`：启动服务并自动打开浏览器
- `pnpm start -- --host`：监听局域网地址供跨设备访问
- `pnpm status`：查看 Daemon、Core 运行状态与访问地址
- `pnpm stop`：停止 Core 服务（后台 Daemon 默认保留以维持运行中的 Agent）
- `pnpm doctor`：检测本机各 Agent CLI 连通性
- `pnpm build`：编译原生 Rust 二进制、插件与 Web 前端
- `pnpm dev`：源码热重载开发模式

---

## 快捷键

| 快捷键 | 功能说明 |
|---|---|
| <kbd>⌘</kbd> <kbd>N</kbd> / <kbd>Alt</kbd> <kbd>N</kbd> | 新建工作线草稿 |
| <kbd>⌘</kbd> <kbd>K</kbd> / <kbd>Ctrl</kbd> <kbd>K</kbd> | 打开命令面板 |
| <kbd>⌘</kbd> <kbd>1–9</kbd> / <kbd>Ctrl</kbd> <kbd>1–9</kbd> | 切换活动标签 |
| <kbd>Ctrl</kbd> <kbd>`</kbd> | 打开 / 关闭内置终端抽屉 |
| <kbd>⌘</kbd> <kbd>,</kbd> / <kbd>Ctrl</kbd> <kbd>,</kbd> | 打开设置 |
| <kbd>Enter</kbd> | 发送消息（Agent 繁忙时自动排队） |
| <kbd>Shift</kbd> + <kbd>Enter</kbd> | 输入框换行 |
| <kbd>Esc</kbd> | 中断当前回合 / 关闭弹层 |

---

## 本地优先与数据安全

- **完全本地化**：会话记录、Work 摘要、配置与 worktree 均保存在本地 `~/.conclave/`（可通过 `CONCLAVE_HOME` 隔离），无云端上报。
- **鉴权与监听边界**：`pnpm start` 默认绑定 `127.0.0.1`，所有 WebSocket、HTTP API 与静态资源均要求 `core.json` 中的会话 Token 鉴权。
- **参数隔离**：Agent CLI 与 Exit 命令均通过 argv 数组直接 Spawn，不经由 Shell，杜绝命令注入。
- **安全清理**：Git worktree 永不自动静默删除；清理前严格校验未提交改动与独有提交。

---

## 许可证

[Apache License 2.0](LICENSE)
