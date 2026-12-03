export const assemblyMessages = {
  'Storyboard.media': {zh: '预览素材', en: 'Preview asset'},
  'Storyboard.cues': {zh: '分镜时间码', en: 'Storyboard cues'},
  'Storyboard.add': {zh: '编辑分镜', en: 'Edit cues'},
  'Storyboard.seconds': {zh: '时间（秒）', en: 'Time (s)'},
  'Storyboard.shot': {zh: '镜头内容', en: 'Shot'},
  'Storyboard.remove': {zh: '移除「{name}」', en: 'Remove {name}'},
  "Assembly.title": {
    "zh": "设置",
    "en": "Settings"
  },
  "Assembly.in": {
    "zh": "数据来源",
    "en": "Sources"
  },
  "Assembly.context": {
    "zh": "目录与视图",
    "en": "Directories & views"
  },
  "Assembly.out": {
    "zh": "交付与发布",
    "en": "Delivery & publishing"
  },
  "Assembly.tools": {
    "zh": "工具与应用",
    "en": "Tools & apps"
  },
  "Assembly.runtime": {
    "zh": "节点、账号与用量",
    "en": "Nodes, accounts & usage"
  },
  "Assembly.inHint": {
    "zh": "Issue、订阅与触发器",
    "en": "Issues, feeds and triggers"
  },
  "Assembly.contextHint": {
    "zh": "代码仓库、素材目录与视图",
    "en": "Repositories, media roots and views"
  },
  "Assembly.outHint": {
    "zh": "发布渠道与回执",
    "en": "Publishing targets and receipts"
  },
  "Assembly.toolsHint": {
    "zh": "工具包、外部应用、MCP 与 Skills",
    "en": "Bundles, external apps, MCP and skills"
  },
  "Assembly.runtimeHint": {
    "zh": "执行节点、模型与会话清理",
    "en": "Execution nodes, models and retention"
  },
  "Assembly.options": {
    "zh": "设置选项",
    "en": "Settings options"
  },
  "Assembly.feeds": {
    "zh": "来源连接",
    "en": "Source connections"
  },
  "Assembly.newSource": {
    "zh": "添加来源",
    "en": "Add source"
  },
  "Assembly.name": {
    "zh": "名称",
    "en": "Name"
  },
  "Assembly.type": {
    "zh": "类型",
    "en": "Type"
  },
  "Assembly.interval": {
    "zh": "轮询间隔（分钟）",
    "en": "Poll interval (minutes)"
  },
  "Assembly.trigger": {
    "zh": "触发工作流",
    "en": "Workflow trigger"
  },
  "Assembly.inboxOnly": {
    "zh": "只接收事项",
    "en": "Inbox only"
  },
  "Assembly.enable": {
    "zh": "启用连接",
    "en": "Enable connection"
  },
  "Assembly.save": {
    "zh": "保存",
    "en": "Save"
  },
  "Assembly.cancel": {
    "zh": "取消",
    "en": "Cancel"
  },
  "Assembly.enabled": {
    "zh": "已启用",
    "en": "Enabled"
  },
  "Assembly.paused": {
    "zh": "已暂停",
    "en": "Paused"
  },
  "Assembly.feedEmpty": {
    "zh": "添加 Issue API、RSS/Atom 订阅或 Webhook，开始接收事项。",
    "en": "Add an issue API, RSS/Atom feed or webhook to receive matters."
  },
  "Assembly.cursor": {
    "zh": "游标",
    "en": "Cursor"
  },
  "Assembly.unchecked": {
    "zh": "尚未检查",
    "en": "Unchecked"
  },
  "Assembly.copyKey": {
    "zh": "复制密钥",
    "en": "Copy key"
  },
  "Assembly.edit": {
    "zh": "编辑",
    "en": "Edit"
  },
  "Assembly.rotateKey": {
    "zh": "生成接收密钥",
    "en": "Generate webhook key"
  },
  "Assembly.rotateHint": {
    "zh": "新密钥会替换此来源的接收密钥。请将其保存到发送端。",
    "en": "This replaces the key for this source. Save the new key on the sender."
  },
  "Assembly.poll": {
    "zh": "立即轮询",
    "en": "Poll now"
  },
  "Assembly.remove": {
    "zh": "移除来源",
    "en": "Remove source"
  },
  "Assembly.triggers": {
    "zh": "触发器与事件过滤",
    "en": "Triggers and event filtering"
  },
  "Assembly.configure": {
    "zh": "配置触发器",
    "en": "Configure triggers"
  },
  "Assembly.echo": {
    "zh": "系统会忽略由本工作台交付引发的来源事件，避免再次触发工作流。",
    "en": "Events carrying a delivery correlation ID from this workbench are ignored to prevent retriggering workflows."
  },
  "Assembly.presets": {
    "zh": "已保存视图与启动预设",
    "en": "Saved views and launch presets"
  },
  "Assembly.resourceEdit": {
    "zh": "管理目录",
    "en": "Manage directories"
  },
  "Assembly.resourceEmpty": {
    "zh": "此空间尚未配置资源目录。",
    "en": "No resource directories configured for this space."
  },
  "Assembly.retention": {
    "zh": "外部会话磁盘清理",
    "en": "External transcript cleanup"
  },
  "Assembly.retentionHint": {
    "zh": "按最后写入时间预览外部 CLI 的日志文件。每次最多清理 100 份，已接入的会话和 Git 工作目录中的文件会保留。",
    "en": "Review external CLI transcript files by last write time. Each batch covers up to 100 files and preserves linked sessions and files in Git working directories."
  },
  "Assembly.age": {
    "zh": "保留期限",
    "en": "Retention"
  },
  "Assembly.days": {
    "zh": "{days} 天",
    "en": "{days} days"
  },
  "Assembly.previewPrune": {
    "zh": "预览清理",
    "en": "Preview cleanup"
  },
  "Assembly.pruneSize": {
    "zh": "可清理 {count} 个文件，共 {size}",
    "en": "{count} eligible files, {size}"
  },
  "Assembly.confirmPrune": {
    "zh": "确认删除这些日志",
    "en": "Delete these transcripts"
  },
  "Assembly.reclaimed": {
    "zh": "已删除 {count} 个文件，释放 {size}",
    "en": "Deleted {count} files, reclaimed {size}"
  },
  "Assembly.openNodes": {
    "zh": "查看节点",
    "en": "Open nodes"
  }
} as const
