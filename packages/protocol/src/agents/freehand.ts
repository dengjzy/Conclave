import type { AgentDescriptor } from './agent-descriptor'

export const freehand: AgentDescriptor = {
  label: 'Freehand',
  cli: 'freehand',
  setup: 'provider',
  modes: {
    ask: { label: '默认', description: 'Freehand 原本的工作方式：没有沙箱或审批提示，工具以你的用户权限运行' },
    bypass: { label: '全部放行', description: '和默认一样：没有沙箱或审批提示，工具以你的用户权限运行' }
  },
  startModes: ['ask'],
  defaultStartMode: 'ask',
  discussionMode: 'ask',
  readOnlyMode: 'ask',
  capabilities: { readOnly: false, unattended: true, bypass: true, autoMode: false, pathMentions: false, optionsWhileBusy: false, skills: false, userMcp: false, modelProviders: [], accounts: false },
  environment: {
    role: '聊天通过 `freehand -p - --json` 运行；所有工具以你的用户权限运行，不经过沙箱或审批。',
    install: 'uv tool install freehand-ai / pip install freehand-ai',
    signIn: '运行 freehand login，或在 Freehand 中配置模型服务商的 API key',
    outdated: { status: '需要 Freehand 0.1.3', hint: '，并使用 0.1.3 以上版本' }
  },
  usageWhere: '在所用模型服务商处查看',
  translations: { en: {
    modes: {
      ask: { label: 'Default', description: 'Freehand as it comes: tools run with your user permissions, without sandboxing or approval prompts' },
      bypass: { label: 'Allow everything', description: 'Same as Default: tools run with your user permissions, without sandboxing or approval prompts' }
    },
    environment: {
      role: 'Chat runs `freehand -p - --json`. Tools run with your user permissions, without sandboxing or approval prompts.',
      install: 'uv tool install freehand-ai / pip install freehand-ai',
      signIn: 'Run freehand login, or configure a model provider API key in Freehand',
      outdated: { status: 'Requires Freehand 0.1.3', hint: ', version 0.1.3 or later' }
    },
    usageWhere: 'Check with your model provider'
  } }
}
