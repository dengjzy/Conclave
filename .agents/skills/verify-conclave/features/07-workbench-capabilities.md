# 07 · 工作台能力与节点

入口为使用能力模板的空间 → 事项 → 事项详情 → 录音转写。安装仓库的编辑和研究模板，分别建一个空间，打开各自的事项。选择一份 WAV 和节点，运行后阅读逐段时间码并人工复核。返回另外一个空间检查可用节点和历史隔离。刷新页面和重启 Core 后复核状态应保持。

协议通过 `system.hello` 的 `workbench-capability-runs` 标识发现。能力入口来自 `workbenches.list` 的模板，运行状态来自 `capabilities.list`、`capabilities.start` 和 `capabilities.review`。断线恢复必须继续使用原来的运行 ID。

自动旅程与可复现环境见 [Feature 验收清单](../../../../docs/WORKBENCH-NODES.md)。验证时保存截图、浏览器错误、SQLite 读回和节点运行结果。
