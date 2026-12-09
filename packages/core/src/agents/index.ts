import { agentDescriptor, type AgentKind } from '@conclave/protocol'
import { Rejection } from '../rejection'
import { detectOnPath } from '../environment-check'
import type { AgentAdapter, AgentDetection } from './agent-adapter'
import { claude } from './claude/claude-adapter'
import { codex } from './codex/codex-adapter'
import { cursor } from './cursor/cursor-adapter'
import { opencode } from './opencode/opencode-adapter'
import { pi } from './pi/pi-adapter'
import { dsh } from './dsh/dsh-adapter'
import { antigravity } from './antigravity/antigravity-adapter'
import { zcode } from './zcode/zcode-adapter'
import { kimi } from './kimi/kimi-adapter'
import { gemini } from './gemini/gemini-adapter'
import { grok } from './grok/grok-adapter'
import { omp } from './omp/omp-adapter'
import { freehand } from './freehand/freehand-adapter'

// Hooks that only work together: a stalled turn is stopped and offered for retry. An adapter
// declaring one without the other fails as core starts rather than mid-turn.
type RegisteredAgentAdapter = Omit<AgentAdapter, 'detect'> & {
  readonly capabilities: ReturnType<typeof agentDescriptor>['capabilities']
  detect(pathEnv: string, platform: NodeJS.Platform, signedIn?: () => Promise<boolean>): Promise<AgentDetection>
}

export function checkAdapter(adapter: AgentAdapter): RegisteredAgentAdapter {
  const turns = adapter.turns
  if (turns?.firstFrameTimeoutMs && !(turns.stopAfterCancel && turns.retryByRestart)) {
    throw new Error(`agent ${adapter.kind} watches for stalled turns without stopAfterCancel and retryByRestart`)
  }
  const detect = adapter.detect?.bind(adapter)
  return Object.assign(adapter, {
    capabilities: agentDescriptor(adapter.kind).capabilities,
    detect(pathEnv: string, platform: NodeJS.Platform, signedIn?: () => Promise<boolean>) {
      return detect?.(pathEnv, platform) ?? detectOnPath(adapter.kind, pathEnv, platform, signedIn ?? adapter.signedIn)
    }
  })
}

// One adapter per agent kind: one left out fails to compile.
export const AGENT_ADAPTERS = { claude: checkAdapter(claude), codex: checkAdapter(codex), cursor: checkAdapter(cursor), opencode: checkAdapter(opencode), pi: checkAdapter(pi), dsh: checkAdapter(dsh), antigravity: checkAdapter(antigravity), zcode: checkAdapter(zcode), kimi: checkAdapter(kimi), gemini: checkAdapter(gemini), grok: checkAdapter(grok), omp: checkAdapter(omp), freehand: checkAdapter(freehand) } satisfies Record<AgentKind, AgentAdapter>

export function adapterOf(kind: AgentKind): RegisteredAgentAdapter {
  return AGENT_ADAPTERS[kind]
}

// Scheduled and routine runs have nobody there to answer, which not every agent can run without.
export function checkUnattended(kind: AgentKind): void {
  if (!agentDescriptor(kind).capabilities.unattended) {
    throw new Rejection('agent-unattended-unsupported', `${agentDescriptor(kind).label} 暂不支持无人值守运行`)
  }
}
