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
4. **上层任务管控与外部集成抽离到 `conclave-bridge`**  
   个人任务看板、收件箱、DAG / Council 编排、独立 Markdown 文档库（Vault）、周期任务与飞书 / Telegram / GitHub / RSS 等外部渠道不属于核心执行层，全部放在独立进程 [`conclave-bridge/`](conclave-bridge/README.md)，通过清晰稳定的薄契约（[`docs/CONCLAVE-BRIDGE-SPEC.md`](docs/CONCLAVE-BRIDGE-SPEC.md)）与 Conclave 对接。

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

任务管控、多步编排、项目知识库与外部渠道集成由独立的 [`conclave-bridge/`](conclave-bridge/README.md) 承担（后端为零外部依赖 Node.js ≥ 22.13 + 内置 `node:sqlite`，托管独立构建的 Web 工作台；安装后提供 `conclave-bridge` 与短别名 `ccb`）：

- **任务看板与 1:N 运行**：默认浅色 / 深色双主题、可折叠 56px 图标窄栏；单张任务卡可关联多次实现、审查与沉淀 Run，支持按节点 / Agent / 模型 / 起始分支 / 独立 Worktree 派活、一句话建卡、回合完成后经 Core WebSocket 自动进入待验收，以及一键交叉审查与定向打回。
- **收件箱与实时审批条**：聚合待审批、提问、Gate 放行、运行失败与自动任务停用告警；顶部实时审批条支持在看板等页面直接放行或重试，双栏收件箱支持 `J/K` 切换、`E` 归档、`H` Snooze、`U` 已读与 `Z` 撤销。
- **DAG 编排与 Council**：父任务可切入拖拽 DAG 画布配置显式依赖、阶段并发、人工 / 自动 Gate、模板复用与定向返工（不重跑已通过的兄弟分支），并支持多 Agent Relay / Debate 评审团与断点续跑。
- **独立 Docs Vault、Fresh Resume 与 Stats**：项目知识（`MEMORY.md`、`understanding.md`、`topics/*.md`）存放在代码仓外的独立目录（默认 `~/.conclave-bridge/vaults/`），验收后可一键提炼沉淀；支持基于厂商实报上下文水位手动带摘要新开会话（自动切换默认关闭，开启后默认 512K 可调）；Stats 按执行节点、Agent、模型和角色汇总一次通过率、耗时、成本与上下文节省。
- **周期任务、外部会话跟踪与多渠道**：Autopilot v2 支持 SQLite 持久化定时任务（建卡或仅运行 Line、Markdown Runbook、连续失败自动熔断）、按项目同步外部 CLI 会话，以及 GitHub HMAC 验签、飞书、Telegram、Webhook、RSS/Atom 入口与幂等 Exit 投递归档。

```bash
# 从源码目录构建并启动 Bridge（默认监听 http://127.0.0.1:43600/）
pnpm --dir conclave-bridge/web-app install --frozen-lockfile
pnpm --dir conclave-bridge/web-app build
node ./conclave-bridge/bin/conclave-bridge.mjs start --config bridge.json
```

完整契约见 [`docs/CONCLAVE-BRIDGE-SPEC.md`](docs/CONCLAVE-BRIDGE-SPEC.md)，配置、CLI 与验收说明见 [`conclave-bridge/README.md`](conclave-bridge/README.md)。

---

## 架构设计

![Conclave & conclave-bridge 架构图](docs/assets/conclave-architecture.zh.svg)

- **薄桥契约**：Core 通过 `POST /api/lines`（含可选 `model` / `effort` / `worktree` / `branch` / `referencePaths` 路由透传）、`conversations.changed` 状态事件、`lines.index`（含厂商实报 `usage`）、`conversations.respond` 与 Exit Hook 与独立的 `conclave-bridge` 协作；看板、收件箱、DAG、Vault、Autopilot 与外部渠道全部留在 Bridge。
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
