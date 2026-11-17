import { parseCodexQuick } from '../../model-metering'
import { codexWarmupArgs } from './codex-warmup'
import type { AgentAdapter } from '../agent-adapter'
import { CODEX_MODES, CodexAppServer } from './codex-app-server'
import { codexAccounts, codexDefaultHome } from './codex-account'
import { codexCommand } from './codex-command'
import { codexProviderModels } from './codex-provider'
import { codexTranscripts } from './codex-transcripts'
import { codexNativeSessions } from './codex-native-sessions'
import { hasCodexCredentials, readCodexUsage, useCodexResetCredit } from './codex-usage'

export const codex: AgentAdapter = {
  warmup: { probe: { command: 'codex', args: ['mcp', 'list', '--json'], stdin: null, output: 'stdout' }, args: codexWarmupArgs },
  usageTranscripts: { format: 'codex', folders: ['sessions', 'archived_sessions'], home: (home) => home ?? codexDefaultHome() },
  kind: 'codex',
  maintenance: { packageName: '@openai/codex', brew: { name: 'codex', cask: true }, native: { roots: { darwin: ['.local/share/codex', '.codex'], linux: ['.local/share/codex', '.codex'], win32: ['AppData/Local/OpenAI/Codex', '.codex'] }, args: ['update'], latestUrl: 'https://registry.npmjs.org/@openai/codex/latest' } },
  createDriver: (stageId, options) => new CodexAppServer(stageId, options),
  command: codexCommand,
  providerModels: codexProviderModels,
  permissionModes: Object.keys(CODEX_MODES),
  // A thread is Codex's own, wherever the conversation's folder moved.
  session: { preassignedId: false, folderBound: false, nativeFork: 'any' },
  // Codex asks only before a tool it reads as acting on the outside world, which Conclave's own are
  // not marked as, so Conclave asks in the chat.
  mcpApproval: 'conclave',
  signedIn: hasCodexCredentials,
  usage: readCodexUsage,
  useResetCredit: useCodexResetCredit,
  accounts: codexAccounts,
  transcripts: codexTranscripts(),
  nativeSessions: codexNativeSessions(),
  // At low effort, read-only, and not kept in its history. Its progress goes to stdout too, so the
  // answer comes from a file.
  quick: {
    parse: parseCodexQuick,
    command: (prompt, model, outputFile) => ({
      command: 'codex',
      args: ['exec', '--json', ...(model ? ['-m', model] : []), '-c', 'model_reasoning_effort="low"', '-s', 'read-only', '--skip-git-repo-check', '--ephemeral', '-o', outputFile, '--', '-'],
      stdin: prompt,
      output: 'file'
    })
  }
}
