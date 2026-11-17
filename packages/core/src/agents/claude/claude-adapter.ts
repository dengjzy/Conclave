import { parseClaudeQuick } from '../../model-metering'
import type { AgentAdapter } from '../agent-adapter'
import { claudeAccounts, claudeDefaultHome } from './claude-account'
import { claudeCommand } from './claude-command'
import { claudeProviderModels } from './claude-provider'
import { CLAUDE_MODE_NAMES, ClaudeStream } from './claude-stream'
import { claudeTranscripts } from './claude-transcripts'
import { claudeNativeSessions } from './claude-native-sessions'
import { hasClaudeCredentials, readClaudeUsage } from './claude-usage'

export const claude: AgentAdapter = {
  usageTranscripts: { format: 'claude', folders: ['projects', 'transcripts'], home: (home) => home ?? claudeDefaultHome() },
  authEnv: { vars: ['ANTHROPIC_API_KEY'], mode: 'oauth-or-env', signInLabel: 'Claude' },
  kind: 'claude',
  maintenance: { packageName: '@anthropic-ai/claude-code', scripts: true, brew: { name: 'claude-code', cask: true }, native: { roots: { darwin: ['.local/share/claude', '.claude/bin'], linux: ['.local/share/claude', '.claude/bin'] }, args: ['update'], latestUrl: 'https://registry.npmjs.org/@anthropic-ai/claude-code/latest' } },
  createDriver: (stageId, options) => new ClaudeStream(stageId, options),
  command: claudeCommand,
  providerModels: claudeProviderModels,
  permissionModes: Object.keys(CLAUDE_MODE_NAMES),
  session: { preassignedId: true, folderBound: true, nativeFork: 'any' },
  // Claude Code asks for MCP tools itself, under whatever mode the user set.
  mcpApproval: 'agent',
  signedIn: hasClaudeCredentials,
  usage: readClaudeUsage,
  accounts: claudeAccounts,
  transcripts: claudeTranscripts(),
  nativeSessions: claudeNativeSessions(),
  // Haiku, with no tools, no MCP servers, no skills, and no session left for --resume.
  quick: {
    parse: parseClaudeQuick,
    command: (prompt, model) => ({
      command: 'claude',
      args: ['-p', ...(model ? ['--model', model] : []), '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands'],
      stdin: prompt,
      output: 'stdout'
    })
  }
}
