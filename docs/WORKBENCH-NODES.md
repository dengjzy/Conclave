# 工作台模板、能力插件与执行节点

## 用户旅程

编辑在事项详情选择一段短录音，交给本机或该空间获准使用的转写节点。Core 保存运行记录，节点返回带时间码的文本，编辑在原事项逐段复核。研究空间可以引用相同的转写能力。空间模板决定入口标题，节点配置决定数据可以交给哪台机器。

## 首版边界

- 在现有工作台插件中增加可选的能力动作。首个有版本的契约为 `audio.transcribe.v1`，输入为不超过 2 MiB 的 WAV，产物为按时间排列的文本段。
- Core 持有事项、运行归属和状态。默认本机执行。远端节点由管理员预配地址、独立密钥和允许的空间，新运行固定到所选节点。节点按同一运行 ID 持久保存执行记录，Core 可在连接恢复后取回结果。
- 提供可运行的本机转写实现、独立节点启动入口、两套空间模板示例。首页与空间插件的进度见第二阶段。

## 验收与进度

| 编号 | 场景与通过条件 | 状态 |
| --- | --- | --- |
| A1 | 旧模板保持可用。编辑和研究模板声明同一能力，两空间各自可从事项详情发起 | 通过 · 旧模板、两种新模板 |
| A2 | 在同一事项上传 WAV，选择本机或已授权的独立节点，看到实际执行节点和带时间码的转写结果 | 通过 · 实际识别与双节点 |
| A3 | 未授权节点和不合法输入被拒绝。节点端拒绝错误密钥。断线后可查询同一运行，重试不重复执行 | 通过 · 鉴权、幂等与断线恢复 |
| A4 | 刷新页面和重启 Core 后可找回结果。切换空间和事项时不串运行、不串录音 | 通过 · F5、重启及停用模板后读回 |
| A5 | 协议和持久化测试、真实节点通信、Playwright、代码检查及构建完成，保留命令和证据 | 通过 · 复验命令与 CI 已登记 |

验收分两层。确定性测试验证运行与恢复协议；真实音频验证从 WAV 到可读文本的识别链。独立进程回环通信与跨物理主机部署分别记录。

**2026-11-30 本地验收**：编辑事项的本机与独立节点各完成一次，研究事项的本机完成一次。三次都识别出英语 one 至 ten，语段为 726–3516 ms。Playwright 记录零浏览器错误。独立节点上线后恢复了 Core 重启前排队的同一运行；复核后再次重启、刷新和停用编辑模板，逐字稿及复核时间均可读回。SQLite 有三条记录，排队音频列均已清空。完整检查 2,883 项通过，4 项跳过；构建、Core 冒烟与独立 SDK 打包验证通过。覆盖 Feature Card 01 的切换和隔离、02 的事项入口及 07 的完整旅程。

本次证据位于工作区 `work/verification/workbench-capabilities/`。其中 `runtime/result.json`、`runtime/reviewed.png`、`runtime/db-and-git-snapshot.json` 和 `node-http.json` 分别为协议读回、界面、持久化及节点 HTTP 记录。跨物理主机网络、TLS 部署和中文识别未实测。

## 第二阶段 · 空间界面与独立插件

用户进入 ALOS 空间，可直接看到研发事项和模板提供的工作流。进入编辑空间后，首页变成最近更新的内容，事项以采编列表打开。两个空间可以各自启用同一个转写插件，继续通过 Core 使用本机或已授权节点。插件作者通过声明选择宿主布局和贡献动作，空间所有者通过齿轮配置组合。

| 编号 | 通过条件 |
| --- | --- |
| B1 | 用没有 `presentation` 的旧研发模板创建空间，侧栏进入研发概览、研发事项和空间工作流。选择固件工作流只定位到该事项的对应控件。 |
| B2 | 切换到编辑空间，看到编辑首页和列表。研发搜索不带入编辑空间。切换视图并刷新后保留个人选择。 |
| B3 | 一个独立插件能同时被两个模板使用。只从一个空间移除时，另一个空间仍能执行，运行沿用同一节点协议。 |
| B4 | 全局停用或卸载后动作消失，直接 RPC 拒绝新的调用。重启 Core、刷新浏览器后，原事项能读回逐字稿与插件绑定。 |
| B5 | 通用空间可使用原总览和周期规则，场景空间也能访问共用周期规则和执行队列。 |

**第二阶段验收通过。** 三个空间完成 B1–B5。研发事项从独立插件取得带时间码的真实逐字稿。同一份录音在未绑定该插件的编辑空间收到 `capability-action-unavailable`。两条 Playwright 旅程均记录零浏览器错误，原有节点旅程完成三次本机与独立进程转写。本地完整检查 2,891 项通过、4 项跳过。真实 ALOS 服务另行只读核对，现有 `alos.dev` 提供 4 个工作流。

本次运行证据在 `work/verification/workbench-presentation/`。其中 `runtime/result.json` 与截图对应 B1–B5，`capabilities-regression/result.json` 对应节点回归，`current-service.json` 是原服务的页面读回。已运行的旧 Core 可直接提供构建后的 Web 页面，启用新的空间插件协议需要启动新版 Core。

[运行旅程和证据格式](../.agents/skills/verify-conclave/features/08-workbench-presentation.md)。工作台模板示例已升级到 1.1.0，已安装旧示例的空间可在设置中更新模板。ALOS 的旧 manifest 可直接使用兼容布局。

### 后续里程碑

| 顺序 | 待开发的能力 | 验收时实际操作 |
| --- | --- | --- |
| 2b | 可插拔的产物查看器与更多页面布局 | 编辑空间按引文复核，研究空间按观察归档，两者能打开同一份逐字稿 |
| 3 | 来源、带版本的步骤与产物连接 | 同一采访分别经来源导入和手工录入，运行转写、引文核对和人工定稿；替换识别器后继续使用原校样界面 |
| 4 | 节点发现与远程 Agent 工作目录 | 按能力和空间授权选择真实第二台机器，在它登记的项目上运行 Agent；断网后收回同一运行的产物和输出，核对工作树归属 |

## 在自己的空间使用

1. 在执行机器安装带有 PocketSphinx `asr` 滤镜的 FFmpeg 和英语声学、语言模型。Debian / Ubuntu 的包为 `ffmpeg` 和 `pocketsphinx-en-us`。内置识别器面向短英语录音，时间码精确到语段。
2. 在设置 → 插件 → 从本地目录安装，选择仓库里的 [内容编辑模板](../templates/editorial-workbench/manifest.json) 或 [访谈研究模板](../templates/research-workbench/manifest.json) 所在文件夹。新建空间时选择该模板。已有插件也可将相同的 `capabilityActions` 声明加进自己的模板。
3. 在该空间创建并打开事项，在「录音转写」选择 WAV、执行节点并启动。结果和人工复核记录保存在事项下。普通文件夹或无关联仓库的事项也能转写。

### 接入执行节点

在已安装本仓库依赖的执行机器上，从仓库根目录运行以下命令。节点使用独立的私有数据目录，默认监听回环地址。将独立生成的随机口令通过环境变量 `CONCLAVE_NODE_TOKEN` 提供给节点。它与 Core 的 Web token 分开管理。

```sh
node --import tsx packages/core/src/capability-node-main.ts \
  --host 127.0.0.1 --port 4779 --directory ~/.conclave-transcriber
```

在 Core 机器的 `CONCLAVE_HOME/workbench-nodes.json` 中登记节点，文件限该用户读取。下例使用回环地址，可用于本机独立进程或转发到另一台机器的 SSH 隧道。跨网络直连使用带受信任证书的 HTTPS 反向代理。修改配置后重启 Core。

```json
{
  "nodes": [{
    "id": "studio",
    "label": "工作室转写机",
    "url": "http://127.0.0.1:4779",
    "token": "<与节点相同的随机口令>",
    "spaces": ["<允许使用该节点的空间 ID>"]
  }]
}
```

空间 ID 来自 `workbenches.list` 的 `spaces[].id`。浏览器只能取得节点 ID 和显示名。一个运行保留创建时的节点地址，网络中断后继续查询原运行；执行节点进程中断时，已开始且未完成的录音进入失败状态，用户可重新提交。节点确认接收后，Core 从排队记录移除原始 WAV。节点保存音频摘要和转写结果。

### 实现另一个识别器

外部节点可以实现同一 HTTP 接口并使用自己的识别模型。Core 给每个请求附带该节点的 Bearer 凭据。两个端点都返回 [NodeRunResult](../packages/protocol/src/capability-run.ts)。

| 操作 | 输入 | 结果 |
| --- | --- | --- |
| `PUT /runs/{uuid}` | JSON 对象 `{"capability":"audio.transcribe.v1","audioBase64":"…"}` | 持久登记后返回运行状态。相同 ID 和音频重复提交返回原记录。相同 ID 携带其他内容应拒绝 |
| `GET /runs/{uuid}` | 运行 ID | 运行中、成功及语段列表，或失败及原因。未知 ID 返回 HTTP 404 |

## 复验

```sh
pnpm check
pnpm build
pnpm self:smoke
pnpm verify:plugin-sdk
python3 .agents/skills/verify-conclave/scripts/workbench-capabilities.py
python3 .agents/skills/verify-conclave/scripts/workbench-presentation.py
```

两条浏览器旅程需要 Python Playwright、Chromium 和含 `flite` 与 `asr` 滤镜的 FFmpeg。它们各自创建隔离的 Core、daemon、节点目录和测试空间，合成英语计数录音，执行浏览器旅程，然后清理进程。终端会打印证据目录，内有 `result.json`、截图和数据库快照。CI 在 pull request 上执行这两条旅程。
