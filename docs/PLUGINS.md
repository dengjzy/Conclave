# 插件安装与 SDK 兼容性

在「设置 → 插件」可以安装、启用、停用、重新加载、切换版本和卸载插件。插件使用独立的 `PLUGIN_PROTOCOL_VERSION = 1`。Web 与 Core 的握手版本是 19。旧来源收件箱、模板首页、插件转写动作随该版本退役。需要给事项增加阶段、资源和执行步骤时，请按空间配置 v2 工作流。[空间、事项与工作流](ARCHITECTURE.md#2-空间事项与工作流) · [节点与数据库连接器](WORKBENCH-NODES.md)

## 安装与更新

| 安装来源 | 提供给 Core 的内容 |
| --- | --- |
| 本地目录或 ZIP | 构建好的插件目录或 ZIP 文件路径。包根目录包含 `manifest.json`。 |
| Git 仓库 | SSH 或 HTTPS 地址，以及可选的分支、标签或仓库子目录。私有仓库使用 Core 所在机器的 Git 凭据。安装器优先读取目标目录下的 `dist/plugin/`。 |
| GitHub Release | `owner/repository`，以及可选的发布标签和 ZIP 附件名。默认读取最新正式 Release。 |
| 推荐列表 | 选择插件，由 Core 从登记的 GitHub 仓库下载并校验包内 ID。列表包含 GitHub、Jira、Linear 和禅道来源插件。 |

安装器检查 manifest、宿主版本范围、入口、贡献的来源 ID 和设置。可执行插件还要通过独立进程握手。程序文件位于 `CONCLAVE_HOME/plugins/<id>/<version>/`，当前版本、启用状态、安装来源和来源 ID 归属保存在 `active.json`。重新加载会从原安装来源读取程序。卸载会清理程序目录，历史设置、凭据和来源归属继续保存在 Core 数据目录。[安装器](../packages/core/src/plugin-package.ts) · [插件管理](../packages/core/src/plugin-service.ts) · [推荐列表](../packages/core/src/plugins-recommended.json)

## Manifest

以下是来源插件的最小包声明。入口必须为包内的 JavaScript 文件，依赖随程序打包。可以用 SDK 的 `definePluginManifest` 校验声明。[Manifest 契约](../packages/protocol/src/plugin.ts) · [来源插件模板](../templates/source-plugin/manifest.json)

```json
{
  "id": "example.tracker",
  "version": "0.1.0",
  "engines": { "conclave": ">=0.2.0 <1.0.0" },
  "contributes": {
    "sources": [{ "id": "example", "name": "Example", "settings": [] }]
  },
  "entry": { "runtime": "node", "main": "main.mjs" },
  "env": []
}
```

| 声明 | v19 中的用途 |
| --- | --- |
| `contributes.sources` | 描述插件协议 v1 的来源和设置字段。宿主在安装和加载时校验 ID 与握手结果，更新时检查与已存设置的兼容性。 |
| `contributes.workbench` | 读取已有包的模板名称、字段、展示偏好、流程预设及技能路径。无来源的纯声明包可以省略 `entry`。 |
| `contributes.workbenchExtension` | 读取已有包的扩展名称、工作流预设和 `capabilityActions`。插件设置页可显示包声明的名称。空间的可执行步骤由 `workflows.save` 保存。 |
| `env` | 声明插件子进程所需的环境变量名称，宿主按白名单构造环境。 |

既有模板和转写扩展仍可用于 manifest 校验与兼容性测试。SDK 保留 `WorkbenchContribution`、`WorkbenchExtension`、`CapabilityAction`、`NodeRunInput` 和 `NodeRunResult`，同时导出 `WorkbenchSpaceV2`、`Resource`、`ResourceConnector` 和 `WorkflowDefinition` 供 v2 配置作者使用。[SDK 导出](../packages/plugin-sdk/src/index.ts) · [声明包示例](../templates/transcription-extension/manifest.json)

## 开发与验证

来源插件可以从仓库模板起步。模板提供 `runSourcePlugin` 入口、示例事项、单元测试与 ZIP 构建脚本。实现 `normalizeSettings`、`normalizeKey`、`envCredential`、`login`、`list` 和 `fetch` 时，以协议定义的输入和输出为准。登录期间可以发送 `prompt` 和 `notify`。独立消费者能够直接与这些接口通信。插件通过 stdout 交换 NDJSON，诊断输出写入 stderr。[模板与开发步骤](../templates/source-plugin/README.md) · [SDK 接口](../packages/plugin-sdk/README.md) · [插件协议](../packages/protocol/src/plugin.ts)

下面是一组握手和设置规范化消息。每次操作都先核对插件协议版本、包 ID、包版本和来源 ID。

```jsonl
{"type":"call","id":"hello","method":"handshake","params":{"protocolVersion":1}}
{"type":"result","id":"hello","result":{"protocolVersion":1,"id":"example.tracker","version":"0.1.0","sources":["example"]}}
{"type":"call","id":"call","method":"normalizeSettings","params":{"source":"example","settings":{}}}
{"type":"result","id":"call","result":{}}
```

在主仓库运行独立 SDK 验证。脚本在临时目录打包 SDK，让示例插件用发布包完成类型检查、测试、构建与实际进程握手。

```sh
pnpm verify:plugin-sdk
```

验证自行构建的来源插件时，把下面的路径替换为包含 `entry.main` 的实际 ZIP。脚本会解压包，使用空插件环境检查版本和握手。手动验证安装时可在新的临时目录启动 Core 和 Web。[验证脚本](../scripts/verify-source-plugin.ts)

```sh
pnpm exec tsx scripts/verify-source-plugin.ts /path/to/plugin.zip
CONCLAVE_HOME="$(mktemp -d)" pnpm dev
```

发布到独立 GitHub 仓库时，将构建所得插件 ZIP 作为 Release 附件。需要加入推荐列表时，以 manifest 的插件 ID 登记仓库。应用版本、插件版本与协议版本分别维护。[版本与发布](RELEASING.md)
