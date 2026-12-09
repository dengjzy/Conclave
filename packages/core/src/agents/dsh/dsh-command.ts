import path from 'node:path'
import { DSH_CONFIG_ENV, DshRuntimeConfig, DshMode } from '@conclave/protocol'
import { conclaveReadTools, type AgentCommand } from '../../agent-command'
import type { AgentLaunch } from '../agent-adapter'

export function dshRuntimeConfig(launch: AgentLaunch): DshRuntimeConfig {
  const lock = launch.planOnly ? 'plan' : launch.readOnly ? 'readOnly' : null
  const wanted = DshMode.safeParse(launch.preferred?.permissionMode)
  const mode = lock ?? (wanted.success && (wanted.data !== 'bypass' || launch.allowBypass) ? wanted.data : 'ask')
  return {
    mode, lock, allowBypass: Boolean(launch.allowBypass) && !lock,
    workDirs: [...launch.extraProjects],
    noEdit: [...(launch.planOnly?.dirs ?? launch.readOnly?.dirs ?? []), ...(launch.references ?? [])],
    readTools: conclaveReadTools().map((tool) => `mcp__conclave__${tool}`),
    skills: launch.skills ? [path.join(launch.skills.dir, '.agents', 'skills')] : [],
    agentPreset: launch.preferred?.agentPreset ?? null
  }
}

// DSH's flock addon probes libc with a report; reporting connected sockets can block on PTR DNS.
function excludeReportNetwork(options: string): string {
  const last = options.match(/(?:^|\s)"?--(?:no-)?report-exclude-network"?(?=\s|$)/g)?.at(-1)
  return last?.includes('--report-exclude-network') ? options : `${options}${options ? ' ' : ''}--report-exclude-network`
}

export function dshCommand(launch: AgentLaunch): AgentCommand {
  return {
    command: 'dsh', args: ['--profile', 'conclave'],
    env: {
      ...launch.account?.env,
      NODE_OPTIONS: excludeReportNetwork(launch.account?.env.NODE_OPTIONS ?? process.env.NODE_OPTIONS ?? ''),
      [DSH_CONFIG_ENV]: JSON.stringify(dshRuntimeConfig(launch))
    }
  }
}
