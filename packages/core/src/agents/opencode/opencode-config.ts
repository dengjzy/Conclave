import path from 'node:path'
import { RESERVED_MCP_SERVER_NAME } from '@conclave/protocol'
import type { AgentLaunch } from '../agent-adapter'

// The primary agents Conclave adds for its own modes. An agent starts from allowing everything
// (OpenCode's Build does no more), and its own rules, last, decide.
// readOnly: OpenCode's Plan stops edits but still runs shell commands, so this one denies edits
// and asks before anything that runs or reaches outside the project.
export const OPENCODE_READ_ONLY_AGENT = 'conclave-readonly'
// acceptEdits: edits and commands in the project go ahead; reaching outside it, or into a .env
// file, is refused rather than asked. OpenCode ends the whole turn when a request is rejected, but
// takes a rule's refusal as the tool's error and goes on: so a run nobody watches, in this mode,
// is never stopped by a request.
export const OPENCODE_AUTO_AGENT = 'conclave-auto'
// bypass: nothing is asked, whatever the user's own rules say.
export const OPENCODE_BYPASS_AGENT = 'conclave-bypass'

const rule = (action: string, effect: 'allow' | 'ask' | 'deny', resource = '*') => ({ action, resource, effect })

export function opencodeConfig(launch: Pick<AgentLaunch, 'skills' | 'allowBypass' | 'planOnly' | 'readOnly' | 'mcp' | 'references'>): string {
  const bypass = Boolean(launch.allowBypass) && !launch.planOnly && !launch.readOnly
  const { mcp } = launch
  // Reference projects lie outside the project, which Conclave's agents keep out of: they may read
  // there, never edit, whatever else their rules allow. OpenCode's own Build asks nothing by
  // default, so it gets the same rules, added only then: OpenCode merges them over the user's.
  const references = (launch.references ?? []).map((dir) => `${dir}/*`)
  const readable = references.map((resource) => rule('external_directory', 'allow', resource))
  const fenced = references.map((resource) => rule('edit', 'deny', resource))
  return JSON.stringify({
    // Conclave's own server, here rather than in session/new, which cannot turn off OpenCode's Code
    // Mode: under it the model calls every tool of a server from one `execute` script, and Conclave
    // could no longer tell its own tools (a preview, a screenshot) in the chat. The server comes
    // as the adapter starts it (launch.mcp): reporting when it is loaded, read-only where need be.
    // OpenCode 2's shape, servers under `servers`: a server named at the top is read as 1's, which
    // drops codemode.
    ...(mcp ? {
      mcp: {
        servers: {
          [RESERVED_MCP_SERVER_NAME]: {
            type: 'local',
            command: [mcp.command, ...mcp.args],
            environment: mcp.env ?? {},
            codemode: false
          }
        }
      }
    } : {}),
    agents: {
      ...(fenced.length ? { build: { permissions: [...readable, ...fenced] } } : {}),
      [OPENCODE_READ_ONLY_AGENT]: {
        description: 'Read-only: reads files and answers; edits nothing (Conclave)',
        mode: 'primary',
        permissions: [rule('edit', 'deny'), rule('shell', 'ask'), rule('external_directory', 'ask'), ...readable]
      },
      [OPENCODE_AUTO_AGENT]: {
        description: 'Automatic: edits and runs commands in the project; never reaches outside it (Conclave)',
        mode: 'primary',
        permissions: [
          rule('edit', 'allow'), rule('shell', 'allow'), rule('external_directory', 'deny'),
          rule('read', 'deny', '*.env'), rule('read', 'deny', '*.env.*'), rule('read', 'allow', '*.env.example'),
          ...readable, ...fenced
        ]
      },
      ...(bypass ? {
        [OPENCODE_BYPASS_AGENT]: {
          description: 'Allow everything: nothing is asked (Conclave)',
          mode: 'primary',
          permissions: [rule('*', 'allow'), ...fenced]
        }
      } : {})
    },
    // Conclave's skills bundle, in the Agent Skills layout OpenCode scans for SKILL.md.
    ...(launch.skills ? { skills: [path.join(launch.skills.dir, '.agents', 'skills')] } : {})
  })
}
