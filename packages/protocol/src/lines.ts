import { z } from 'zod'
import { AgentKind } from './agent'
import { ChatPermissionMode } from './chat'
import { Conversation } from './conversation'
import { LineOrigin } from './line-origin'

export { LineOrigin } from './line-origin'

export const LineEntryRequest = z.object({
  nodeId: z.string().optional(),
  spaceId: z.string().optional(),
  dir: z.string().min(1),
  title: z.string().optional(),
  entryFile: z.string().optional(),
  prompt: z.string().optional(),
  origin: LineOrigin.optional(),
  agent: AgentKind.optional(),
  permissionMode: ChatPermissionMode.optional(),
  clientBypass: z.boolean().optional(),
  autoStart: z.boolean().optional(),
  model: z.string().trim().min(1).max(200).optional(),
  effort: z.string().trim().min(1).max(200).optional(),
  worktree: z.boolean().optional(),
  branch: z.string().trim().max(500).regex(/^(?:HEAD|refs\/(?:heads|remotes)\/\S+)$/).optional(),
  referencePaths: z.array(z.string().min(1)).optional(),
  peerCliEnabled: Conversation.shape.peerCliEnabled
})
export type LineEntryRequest = z.infer<typeof LineEntryRequest>

export const LineEntryResult = z.object({ conversation: Conversation, deduplicated: z.boolean() })
export type LineEntryResult = z.infer<typeof LineEntryResult>

const Tokens = z.number().int().nonnegative()
export const LineUsage = z.object({
  inputTokens: Tokens,
  outputTokens: Tokens,
  totalTokens: Tokens,
  contextUsedTokens: Tokens.nullable(),
  contextWindowTokens: Tokens.nullable(),
  turns: Tokens
})
export type LineUsage = z.infer<typeof LineUsage>

export const LineIndexSnapshot = z.object({
  slug: z.string(),
  indexPath: z.string(),
  worksDir: z.string(),
  outputsDir: z.string(),
  content: z.string(),
  workCount: z.number().int().nonnegative(),
  usage: LineUsage.optional()
})
export type LineIndexSnapshot = z.infer<typeof LineIndexSnapshot>

const LineExitActionFields = z.object({ id: z.string().min(1), label: z.string().min(1) })
export const LineExitAction = z.discriminatedUnion('kind', [
  LineExitActionFields.extend({
    kind: z.literal('webhook'),
    url: z.string().url(),
    tokenHeader: z.string().min(1).optional(),
    tokenEnv: z.string().min(1).optional()
  }),
  LineExitActionFields.extend({ kind: z.literal('command'), command: z.array(z.string()).min(1) })
])
export type LineExitAction = z.infer<typeof LineExitAction>

export const LineExitPayload = z.object({
  event: z.enum(['line.completed', 'line.exit']),
  timestamp: z.number(),
  lineId: z.string().uuid(),
  origin: LineOrigin.nullable(),
  location: z.object({
    nodeId: z.string(),
    dir: z.string(),
    branch: z.string().nullable(),
    commits: z.object({ from: z.string(), to: z.string(), count: z.number().int().nonnegative() }).nullable()
  }),
  artifacts: z.object({ lineIndex: z.string(), outputsDir: z.string() })
})
export type LineExitPayload = z.infer<typeof LineExitPayload>

export const LineExitOutcome = z.object({
  actionId: z.string(),
  ok: z.boolean(),
  status: z.number().optional(),
  output: z.string().optional(),
  url: z.string().optional(),
  error: z.string().optional()
})
export type LineExitOutcome = z.infer<typeof LineExitOutcome>
