# 工作台能力与执行节点 · 首个 Feature

## 用户旅程

编辑在事项详情选择一段短录音，交给本机或该空间获准使用的转写节点。Core 保存运行记录，节点返回带时间码的文本，编辑在原事项逐段复核。研究空间可以引用相同的转写能力。空间模板决定入口标题，节点配置决定数据可以交给哪台机器。

## 首版边界

- 在现有工作台插件中增加可选的能力动作。首个有版本的契约为 `audio.transcribe.v1`，输入为不超过 2 MiB 的 WAV，产物为按时间排列的文本段。
- Core 持有事项、运行归属和状态。默认本机执行。远端节点由管理员预配地址、独立密钥和允许的空间，新运行固定到所选节点。节点按同一运行 ID 持久保存执行记录，Core 可在连接恢复后取回结果。
- 提供可运行的本机转写实现、独立节点启动入口、两套空间模板示例。首页视图扩展、任意工作流编排、远程 Agent 会话与 Git 工作树列为后续里程碑。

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

### 后续里程碑

| 顺序 | 待开发的能力 | 验收时实际操作 |
| --- | --- | --- |
| 2 | 主模板声明空间首页、事项集合与产物视图 | 切换编辑和研究空间，在「出刊日程」与「待核实问题」中打开同一种逐字稿；停用视图插件后能从通用详情读取原记录 |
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
```

最后一条需要 Python Playwright、Chromium 和含 `flite` 与 `asr` 滤镜的 FFmpeg。它创建隔离的 Core、daemon、节点目录和测试空间，合成英语计数录音，执行浏览器旅程，然后清理进程。终端会打印证据目录，内有 `result.json`、截图和数据库快照。CI 在 pull request 上执行同一条旅程。
