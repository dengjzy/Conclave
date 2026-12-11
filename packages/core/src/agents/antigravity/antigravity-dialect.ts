import { z } from 'zod'
import type { AcpDialect } from '../acp/acp-dialect'

const text = z.string().optional()
const Command = z.looseObject({ CommandLine: text, command_line: text, commandLine: text, Cwd: text, working_dir: text, workingDir: text, cwd: text })
const Interaction = z.object({ toolCall: z.object({ toolCallId: z.string().startsWith('interaction_'), title: text }) })

// Google's Antigravity ACP server: standard ACP with its models and thinking levels in the session
// config. Sign-in is its Google login, which opens the browser the first time.
export const antigravityDialect: AcpDialect = {
  name: 'Antigravity',
  idPrefix: 'antigravity',
  modes: { ask: 'default', acceptEdits: 'accept-edits', plan: 'plan', auto: 'auto' },
  clientBypass: { baseMode: 'auto' },
  // agy uses synthetic interaction IDs for questions, including implementation-plan reviews.
  permissionPrompt: (request) => {
    const interaction = Interaction.safeParse(request).data?.toolCall
    return interaction ? { kind: 'question', text: interaction.title || 'Antigravity', allChoices: true } : null
  },
  authMethod: 'oauth-personal',
  // A command arrives as { command_line, working_dir }: shown as the command any agent runs.
  toolInput: (rawInput) => {
    const input = Command.safeParse(rawInput).data
    const command = input?.CommandLine ?? input?.command_line ?? input?.commandLine
    const cwd = input?.Cwd ?? input?.working_dir ?? input?.workingDir ?? input?.cwd
    return command === undefined ? rawInput : { command, ...(cwd === undefined ? {} : { cwd }) }
  },
  // Modern agy (>= 1.5) accepts additionalDirectories natively in session/new; older 1.4.x servers do not.
  startNote: (options, capabilities) => options.extraDirs.length && !capabilities?.directories
    ? `此会话还包含以下项目，请按绝对路径访问；命令分别指定各项目的工作目录：\n${options.extraDirs.map((dir) => `- ${dir}`).join('\n')}`
    : null
}
