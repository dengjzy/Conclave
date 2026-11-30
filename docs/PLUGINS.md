# 事项来源、工作台模板与能力插件

Conclave 插件运行在独立的本机 Node 进程中（纯工作台模具插件若不声明 `entry` 则无需常驻子进程），可在同一份 manifest 声明多类贡献。
1. **事项来源（`contributes.sources`）**：同步外部 Issue / 链接平台，登录和同步会把对应来源的凭据交给插件进程。
2. **专属工作台模具（`contributes.workbench`）**：声明自定义事项字段（`fields`）、外部链接匹配规则（`urlMatchers`）、一键工作流动作（`workflows`）、内容分发渠道记录（`publishers`）与配套技能文档（`skillPaths`），供用户在新建工作台空间时选用。

3. **空间能力插件（`contributes.workbenchExtension`）** 可独立提供工作流预设和有类型的事项动作。安装一次后，在每个空间的配置中选择启用。

[安装与使用](#使用) · [私有 Git 仓库安装](#从私有-git-仓库安装专属工作台) · [开发来源插件](#开发一个任务来源插件) · [Manifest](#manifest) · [通信协议](#协议-v1)

## 使用

工作台模具可以在 `capabilityActions` 中引用 `audio.transcribe.v1`，由 Core 派发到本机或该空间已授权的执行节点。编辑与研究空间可以复用同一节点实现。SDK 导出 `CapabilityAction`、`NodeRunInput` 和 `NodeRunResult` 供模板和节点作者验证契约。[示例模板、节点接口与操作步骤](WORKBENCH-NODES.md)

「设置 → 插件」支持四种安装来源：**本地目录或 ZIP**、**Git 仓库（SSH / HTTPS，支持私有仓库）**、**GitHub Release** 以及推荐列表（GitHub、Jira、Linear、禅道）。此外，GitHub、GitLab 与 Jira 已在事项工作台中提供开箱即用的内置直连渠道。

### 从私有 Git 仓库安装专属工作台

个人或团队独有的工作流插件无需放入 Conclave 主仓库，可保存在独立的私有 Git 仓库中，在「设置 → 插件 → 从其他位置安装」选择 **Git 仓库**，填写 SSH 或 HTTPS 地址（如 `git@github.com:owner/my-workbench-plugin.git`），可选填写分支/Tag（`ref`）与 Monorepo 子目录（`subdir`）。core 调用本机 `git clone --depth 1` 拉取（自动复用本机 SSH Key 或 Git 凭据助手），若仓库存在预构建产物 `dist/plugin/manifest.json` 则优先读取，否则读取仓库根目录并自动剔除 `.git`、`node_modules`、`src`、`*.ts` 等开发期文件。私有仓库推新提交后，可在已安装列表中点击 **重新加载** 原地拉取生效。

在 `manifest.json` 中声明 `contributes.workbench` 即可注册工作台模具（SDK 的 `definePluginManifest` 可以校验整份声明）：

```json
{
  "manifestVersion": 1,
  "id": "studio.creator-workbench",
  "name": "内容创作工作台",
  "version": "0.1.0",
  "engines": { "conclave": ">=0.2.0" },
  "contributes": {
    "sources": [],
    "workbench": {
      "templateId": "creator.studio",
      "name": "自媒体创作工作台",
      "nameEn": "Creator Studio",
      "defaultTarget": "directory",
      "presentation": { "home": "editorial", "itemsLabel": "采编台", "itemsLabelEn": "Editorial desk", "itemsView": "list" },
      "fields": [
        { "key": "hook", "label": "开场钩子", "type": "text" }
      ],
      "urlMatchers": [
        {
          "id": "github-issue",
          "label": "GitHub Issue 参考",
          "pattern": "^https://github\\.com/[^/]+/[^/]+/issues/\\d+$",
          "provider": "github"
        }
      ],
      "workflows": [
        {
          "id": "outline",
          "name": "提炼分镜脚本",
          "promptTemplate": "请围绕《{{title}}》拆解三段式脚本大纲。",
          "defaultMode": "plan"
        }
      ],
      "publishers": [
        { "id": "video-channel", "name": "视频号" }
      ],
      "skillPaths": []
    }
  }
}
```

安装文件放在 `CONCLAVE_HOME/plugins/<id>/<version>/`（默认 `~/.conclave/plugins/`）。`active.json` 原子记录启用状态、当前版本、安装来源和来源 ID 归属。版本目录不覆盖；重新开发需要增加版本号。手动更新使用原安装来源，GitHub 更新检查最新正式 Release；不兼容版本拒绝安装。界面可以切换到保留的旧版。

安装和更新先检查包、Conclave 版本、协议握手和已有设置。切换前暂停该来源，取消登录与请求、等待正在提交的数据完成，再校验设置和原子替换指针；失败继续使用旧版。首版不支持数据迁移，更新必须兼容已有配置及凭据格式，不允许增删来源 ID。

登录和筛选条件仍在「集成」的对应来源页面设置。停用会移除来源入口并停止同步；卸载删除插件程序，但保留来源设置、凭据和导入任务。来源 ID 的归属也保留，防止其他插件接管凭据。

## 为已有空间添加一个插件

在「设置 → 插件」从本地目录安装 `templates/transcription-extension`，打开已有空间切换器旁的齿轮，在「空间插件」勾选「录音转写」并保存。「空间工作流」就会出现「生成逐字稿」，选择事项即可进入该事项的转写控件。另一个空间可独立选择是否启用。可直接使用[独立插件示例](../templates/transcription-extension/manifest.json)。

插件作者可以通过 `contributes.workbenchExtension.workflows` 提供带提示词的工作流预设，也可以通过 `capabilityActions` 引用宿主支持的执行契约。扩展的动作 ID 在运行时带有插件 ID 前缀，两个包可以各自声明同名动作。Core 按事项所属空间检查可用的能力和执行节点。全局停用或卸载插件后，入口随目录更新，已完成的运行仍可在原事项读回。重新启用同一插件可恢复原空间绑定。

主模板的 `presentation.home` 可选 `operations`（按状态展示事项）或 `editorial`（按最近更新展示内容）。`itemsLabel`、`itemsLabelEn` 定义集合名称，`itemsView` 提供 `board` / `list` 初始视图。用户的空间视图偏好优先。已有仓库模板自动使用研发概览，有发布渠道的非仓库旧模板自动使用编辑概览。第三方页面渲染器、任意 JavaScript 面板和自定义节点能力类型仍属于后续接口设计。

## 独立维护的推荐插件

四个插件的源码、测试与发布分别在 `dengjzy/conclave-plugin-github`、`dengjzy/conclave-plugin-jira`、`dengjzy/conclave-plugin-linear` 和 `dengjzy/conclave-plugin-zentao` 仓库。插件 ID 为 `conclave.<来源>`，来源 ID 为 `github`、`jira`、`linear`、`zentao`。Conclave 主仓库仅在 `packages/core/src/plugins-recommended.json` 中维护推荐名称、说明与仓库地址，不保存或打包这些插件的 ZIP、源码与依赖。

推荐列表由 core 提供。客户端只能用推荐 ID 请求安装，core 从列表解析仓库，下载后校验包内 ID、版本兼容性、文件结构和握手。安装来源记录为 GitHub，后续「检查并更新」继续查该独立仓库最新正式 Release。当前安装器读取公开 Release，仓库尚未发布 ZIP 时安装会提示重试，不改变现有数据。

旧版已安装的 GitHub 插件继续从用户插件目录加载；旧 `bundled` 安装记录仍可读取，通过推荐条目的 GitHub 仓库检查更新。不会覆盖已有安装或自动重新启用被停用、卸载的插件。

Jira 的站点、JQL、凭据及已导入任务继续保留。升级不会自动安装 Jira；用户点击推荐里的 Jira 后，core 接续旧 `jira: builtin` 归属并使用原实例设置，成功安装后归属改为 `conclave.jira`。未安装或下载失败时不改写旧数据。旧 `jira.json` 的配置迁移仍由 core 负责，与插件下载分开。

独立仓库运行 `npm ci && npm run check`，得到 `dist/plugin/` 和带版本号的 ZIP。普通 CI 只检查和上传构建产物；推送与插件版本匹配的 `vX.Y.Z` 标签后，Release 工作流验证并上传 ZIP。预发布不作为推荐安装的默认版本，已有 Release 不覆盖。应用构建只处理自身运行时，不需要访问插件仓库或网络。

新客户端连接缺少 `plugin-recommendations` 能力的旧 core 时隐藏推荐部分，保留原安装入口。

## 开发一个任务来源插件

插件在自己的仓库开发、测试和发布，通过安装包接入 Conclave。推荐列表是可选的分发入口；第三方插件可以直接用本地目录、ZIP 或 GitHub 仓库地址安装。

当前 SDK 提供任务来源接口，适用于任务、Bug、需求、Issue 等事项。`type` 表示事项类型，一个来源可以返回多种类型；右侧边栏、自定义页面和 Agent 接入目前没有可用的 SDK 接口。

### 1. 从模板跑通第一个插件

准备 Node 24、npm，以及 Conclave 主仓库约定的 pnpm 12。下面的命令在 macOS/Linux 终端执行，Windows 可以复制相同目录和文件后运行对应的 npm 命令。

SDK 尚未发布到 npm 时，可从主仓库生成一个独立的 SDK 包。它包含运行时代码和类型声明，插件仓库之后只需保留这个包，无需依赖本地 Conclave 源码：

```sh
git clone https://github.com/dengjzy/Conclave.git
cd conclave
pnpm install --frozen-lockfile
mkdir -p work
pnpm --dir packages/plugin-sdk pack --out ../../work/conclave-plugin-sdk-0.1.1.tgz
cd ..

cp -R conclave/templates/source-plugin conclave-plugin-acme
cp conclave/LICENSE conclave-plugin-acme/LICENSE
mkdir -p conclave-plugin-acme/vendor
cp conclave/work/conclave-plugin-sdk-0.1.1.tgz conclave-plugin-acme/vendor/
cd conclave-plugin-acme
npm install ./vendor/conclave-plugin-sdk-0.1.1.tgz
npm run check
```

SDK 已发布到 npm 后，也可以安装你验证过的 `@conclave/plugin-sdk` 版本。首次安装生成的 `package-lock.json` 一起提交，之后独立仓库和 CI 使用 `npm ci`。使用本地 SDK 包时，`vendor/*.tgz` 也需要提交；`node_modules/`、`dist/`、Token 和 `.env` 文件不提交。

模板无需真实平台账号，先返回一条 `EX-1` 演示事项。执行检查后，在 Conclave 的「设置 → 插件 → 从其他位置安装」选择 `dist/plugin/` 或生成的 ZIP，即可验证安装、登录、收件箱和详情拉取。

### 2. 设置自己的标识与配置字段

接入真实平台前，修改下面这些位置：

| 文件 | 修改内容 |
|---|---|
| `package.json` | 包名，例如 `conclave-plugin-acme`，以及插件版本 |
| `manifest.json` | 插件 ID，例如 `acme.tracker`；来源 ID，例如 `acme-tracker`；显示名称、设置字段、环境变量白名单和已验证的 Conclave 版本范围 |
| `src/source.ts` | `source.id` 与 manifest 中的来源 ID 保持一致，实现平台 API 调用 |
| `src/source.test.ts` | 替换演示数据，验证你自己的登录、筛选、分页、状态映射与详情 |

插件 ID 使用自己的命名空间；来源 ID 以小写字母开头，只含小写字母、数字和连字符，最多 32 字符。发布后这些 ID 会关联用户的配置、凭据及已导入任务，应保持稳定。`package.json` 与 manifest 中的版本必须相同。

设置字段只在 manifest 声明，由 Conclave 渲染。自建平台可以声明一个地址字段：

```json
{
  "key": "apiBase",
  "type": "url",
  "label": "API 地址",
  "required": true,
  "bindsCredential": true,
  "placeholder": "https://tracker.example.com/api",
  "translations": { "en": { "label": "API URL" } }
}
```

`normalizeSettings` 负责校验和规范化地址，包括平台是否支持自定义域名、端口或部署子目录。`bindsCredential: true` 会在地址变更时退出登录；Token 等密钥通过登录问答获取，不做成设置字段。需要环境变量时，同时写进 manifest 的 `env` 白名单和 `envCredential` 实现。

`engines.conclave` 按实际验证的宿主版本填写，不要直接沿用模板范围。协议都是 v1，也可能只有较新的宿主支持图片等可选能力。

### 3. 实现来源接口

入口沿用模板的 `src/main.ts`：

```ts
import { runSourcePlugin } from '@conclave/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }
import { source } from './source.js'

runSourcePlugin({ manifest, sources: [source] })
```

业务对象实现 SDK 的 `SourcePlugin`。设置、凭据存储、登录界面、同步和导入由 Conclave 管理；插件负责与目标平台通信：

| 方法 | 要做的事 |
|---|---|
| `normalizeSettings(values)` | 校验地址、应用默认筛选，返回字符串字典 |
| `login(session, settings, signal)` | 用 `await session.prompt(...)` 获取 Token 等凭据，调用平台验证后返回 `{ credential, account }` |
| `list(settings, credential, signal)` | 分页读取和筛选平台事项，返回最多 200 条 `SourceIssue` |
| `fetch(settings, credential, key, signal)` | 读取完整正文、评论，返回事项字段和 Markdown 原文快照 |
| `normalizeKey(key)`，可选 | 规范化事项编号，例如去掉空格或统一大小写 |
| `envCredential(env)`，可选 | 从获准传入的环境变量读取凭据，未配置时返回 `null` |

`SourceIssue` 的最小例子：

```ts
import type { SourceIssue } from '@conclave/plugin-sdk'

const issue: SourceIssue = {
  key: 'ACME-123',
  title: '修复登录失败',
  url: 'https://tracker.example.com/issues/123',
  status: '处理中',
  statusCategory: 'doing',
  type: 'Bug',
  priority: 'P1',
  updatedAt: null
}
```

`key` 最多 160 字符，只含字母、数字和 `._/#-`，首字符必须是字母或数字；将平台编号转换为稳定、唯一的值。`statusCategory` 映射到 `todo`、`doing`、`done` 或 `unknown`。`updatedAt` 是毫秒时间戳，缺失时返回 `null`；没有优先级时 `priority` 也返回 `null`。

`fetch` 在同样的事项字段上增加 `markdown`，最多 50,000 字符；图片的返回格式见下方「来源图片」。平台无效凭据、查询错误、事项不存在等情况使用 SDK 的 `SourceError`，不要把 Token 或完整响应正文带进错误和日志。

所有网络请求传递收到的 `signal`；登录问题逐个 `await`。每次操作会启动一个新进程，不依赖跨操作的内存状态。stdout 留给 SDK 协议，日志写 stderr。插件只导入公开的 `@conclave/plugin-sdk`，不导入 core、Electron 或私有 workspace 包。完整接口和限制见 [SDK 文档](../packages/plugin-sdk/README.md)。

### 4. 测试、构建与本地安装

```sh
npm run check
```

检查包括类型、单元测试和打包。测试使用模拟平台响应，覆盖登录失败、分页和筛选、事项编号、状态映射、取消请求以及正文转换；有自建站点时验证地址和子目录保留。发布前再用目标平台的真实账号验证权限与 API 版本。

模板生成的目录形态如下，文件名随包名和版本变化：

```text
dist/
  plugin/
    manifest.json
    main.mjs
  conclave-plugin-acme-0.1.0.zip
```

ZIP 根目录直接放 `manifest.json` 与入口，SDK 和运行时依赖已打进 `main.mjs`。用户不需要安装 Node 或执行 npm。选择本地目录安装时选 `dist/plugin/`，不要选含 ZIP 的整个 `dist/`。

需要额外检查安装包时，可回到 Conclave 主仓库执行：

```sh
pnpm exec tsx scripts/verify-source-plugin.ts ../conclave-plugin-acme/dist/conclave-plugin-acme-0.1.0.zip
```

它检查解压、宿主版本兼容及真实插件进程加载，不登录平台、不读用户数据。应用内联调使用独立测试目录：`CONCLAVE_HOME=~/.conclave-demo pnpm dev`。目录安装会复制产物，修改源码后要重新构建并增加版本号，再安装新版本。

### 5. 发布到自己的 GitHub 仓库

将插件源码、锁文件及必要的 SDK 包推送到独立仓库。在 GitHub 创建正式 Release，把构建得到的插件 ZIP 作为附件上传；自动生成的源码 ZIP 不是插件安装包。模板 CI 只验证并上传构建产物，不自动创建 Release；需要自动发版时可参考下方四个独立插件仓库的 Release 工作流。

用户在「设置 → 插件 → 从其他位置安装」选择 `GitHub Release`，填写 `owner/repository` 并确认信任即可安装。默认读取最新正式 Release；测试版需要填写 Release 标签，多个 ZIP 则填写目标 ZIP 的附件名。后续「检查并更新」仍从同一仓库下载。

每次更新同步增加 package 和 manifest 的版本，保持来源 ID、凭据格式和已有设置兼容。安装包不覆盖同一版本，Conclave 会保留旧版供切换。

### 6. 申请加入推荐列表

发布带插件 ZIP 的正式 Release 后，可以向 Conclave 提交 PR，更新 `packages/core/src/plugins-recommended.json`：

```json
{
  "id": "acme.tracker",
  "name": "Acme Tracker",
  "description": "同步 Acme 的任务与 Bug。",
  "descriptionEn": "Sync tasks and bugs from Acme.",
  "repository": "your-account/conclave-plugin-acme"
}
```

推荐条目的 `id` 必须与安装包 manifest 一致。PR 中说明已验证的 Conclave 和平台 API 版本、登录方式、数据访问范围及安装验证结果；推荐列表只保留元信息，插件仍由你的仓库独立发布。

### 可以参考的完整实现

- [GitHub](https://github.com/dengjzy/conclave-plugin-github)：Token 登录、搜索筛选、Issues 与 Pull Requests。
- [Jira](https://github.com/dengjzy/conclave-plugin-jira)：JQL、富文本、评论与图片附件。
- [Linear](https://github.com/dengjzy/conclave-plugin-linear)：团队和项目筛选、GraphQL 分页。
- [禅道](https://github.com/dengjzy/conclave-plugin-zentao)：自定义站点、任务/Bug/需求及 RESTful API v1。

## Manifest

```json
{
  "id": "example.tracker",
  "version": "1.0.0",
  "engines": { "conclave": ">=0.20.0-beta.2 <1.0.0" },
  "contributes": {
    "sources": [{ "id": "tracker", "name": "Tracker", "settings": [] }]
  },
  "entry": { "runtime": "node", "main": "main.mjs" },
  "env": ["TRACKER_TOKEN"]
}
```

`id` 用点分命名空间，来源 ID 服从 `SOURCE_ID_PATTERN`。`settings` 使用现有 `SettingField` schema。入口只能是包内 JS 文件，依赖预先打包；安装时不执行脚本，不安装依赖，不接受原生二进制、符号链接或越界路径。包大小上限 32 MiB，最多 2048 个文件及目录。

core 使用 `process.execPath` 和 argv 启动入口，不经过 shell。环境只包含 manifest 白名单、`PATH` 和宿主固定的 `ELECTRON_RUN_AS_NODE=1`；禁止声明 `NODE_*`、`ELECTRON_*`、动态链接器变量及 `CONCLAVE_HOME`。环境凭据在启用时读取并缓存；修改运行环境后重启 core 或重新启用插件。

## 协议 v1

唯一协议定义在 `packages/protocol/src/plugin.ts`，使用独立的 `PLUGIN_PROTOCOL_VERSION`。独立插件推荐使用 [`@conclave/plugin-sdk`](../packages/plugin-sdk/README.md)；SDK 从这份协议构建，不另维护协议副本。下面是消息约定；参数和结果以 zod schema 为准。

每个操作启动一个进程，先握手，再调用一个方法。一次登录包括全部问答，共用同一进程。stdout 只允许 NDJSON 协议消息；stderr 是日志通道，宿主限制其大小且不展示可能含凭据的原始内容。

```json
{"type":"call","id":"hello","method":"handshake","params":{"protocolVersion":1}}
{"type":"result","id":"hello","result":{"protocolVersion":1,"id":"example.tracker","version":"1.0.0","sources":["tracker"]}}
{"type":"call","id":"call","method":"normalizeSettings","params":{"source":"tracker","settings":{}}}
{"type":"result","id":"call","result":{}}
```

方法为 `handshake`、`normalizeSettings`、`normalizeKey`、`envCredential`、`login`、`list`、`fetch`。`fetch` 返回文本快照和可选图片（见下文）。`envCredential` 读取进程自己的环境，返回凭据或 `null`，不得索取完整宿主环境。

仅 `login` 期间允许反向消息：

```json
{"type":"prompt","id":"token","prompt":{"kind":"secret","label":"API token"}}
{"type":"answer","id":"token","value":"用户输入"}
{"type":"notify","notice":{"message":"正在验证账号"}}
{"type":"result","id":"call","result":{"credential":{"kind":"token","payload":{"token":"用户输入"}},"account":"账号名称"}}
```

每次只能有一个待回答问题，prompt ID 不重复。失败返回 `{"type":"error","id":"call","error":{"code":"auth-failed","message":"登录失败"}}`，错误码来自现有 `SourceFailure`。

握手 5 秒超时；普通调用最多 120 秒，来源同步 20 秒、规范化 20 秒、环境凭据 10 秒；登录整体最多 15 分钟，单个问题沿用现有 5 分钟等待。除 `fetch` 为 72 MiB 外，输出上限 8 MiB；非法消息、进程退出、取消和超时均结束调用。宿主终止不响应的进程，旧 generation 的结果不得写入来源或任务数据。

## 来源图片

SDK 的 `fetch` 可以返回 `images: [{ name, bytes: Uint8Array }]`。SDK 转成 base64，宿主校验后解码，再交给既有附件仓库存储与检查。限制与 Jira 导入一致：20 张、单张 10 MiB、合计 50 MiB；`fetch` 的进程输出最多 72 MiB，其余操作仍为 8 MiB。按块收集输出后逐行解码，避免对大图片反复复制缓冲。

这是 v1 的可选扩展，旧插件继续工作；图片插件必须使用包含此扩展的宿主。早期 v1 宿主会忽略图片字段，不能以协议版本相同作为图片兼容依据。独立 Jira 插件还要求宿主已移除内置 Jira，否则来源所有权冲突会拒绝安装。
