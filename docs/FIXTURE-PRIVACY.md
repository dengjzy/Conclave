# Agent 协议回放样本

回放样本是供开发测试使用的 JSONL，不是用户的会话记录。用合成输入和最少的协议帧复现测试需要的行为，不要把日用 Agent 的聊天日志、技能清单、MCP 配置或模型服务商账户导出到仓库。允许使用合成的路径（如 /home/fixture）和 .invalid 地址。确实要覆盖公开服务地址时，只允许精确且不含凭证的公开 URL；不要把内部域名或已泄露值加回规则。

## 录制和验证

优先写合成样本。若要录制 Pi CLI，可以在 macOS 或 Linux 上运行：

    node scripts/record-wire-fixture.mjs --agent pi --out /tmp/pi-fixture.jsonl

默认使用临时工作区和临时 Agent 配置，不继承日用凭证、技能、MCP 目录或自定义服务商变量。需要访问 OpenAI 时，可用专供测试的受限凭证：通过本机安全方式将值设置到 CONCLAVE_FIXTURE_OPENAI_API_KEY，并显式加上 --fixture-auth openai。不要把值放进命令行、配置仓库或终端记录。其他 Pi 认证方式和已登录的 Antigravity 日用账号不会回退使用；Antigravity 未提供 live OAuth 流程，缺少专用认证就使用合成样本。

录制将系统消息和命令清单压缩成合成内容，保留用于回放的真实帧、工具结果和顺序。先在仓库外检查样本，仅把必要的字段和帧带进 Git。录制不保存原始 stdout/stderr；未完成、损坏或命中规则的录制不会覆盖现有文件。可信 CLI 仍是前提；临时配置不是操作系统沙箱，适配器也不保证所有 CLI 版本与全部认证方式都支持实录。

    node scripts/fixture-privacy.mjs --staged
    node scripts/fixture-privacy.mjs --all
    node --test scripts/fixture-privacy.test.mjs

--staged 读当前 Git 暂存内容，而不是编辑器中的未暂存文件；本地 pre-commit 使用它。--all 检查 Git 索引中全部 packages/core/src 下的 Agent 与共享回放 JSONL；GitHub CI 在干净 checkout 上运行它。命中只输出文件、行号和规则，不回显原值。检查覆盖常见账号路径、内部主机、非允许 URL 和凭证形状，但无法识别所有不带明显模式的个人或公司信息，也不会扫描图片载荷、历史或用户的会话目录。CI 不是上传前保护，提交前仍需人工核对。
