import os from 'node:os'
import path from 'node:path'
import { daemonSocketPath } from './daemon-endpoint.mjs'

export function conclaveHome(env: NodeJS.ProcessEnv = process.env, homedir: string = os.homedir()): string {
  return env.CONCLAVE_HOME ? path.resolve(env.CONCLAVE_HOME) : path.join(homedir, '.conclave')
}

export type ConclavePaths = {
  home: string
  database: string
  coreEndpoint: string
  worktrees: string
  daemonSocket: string
  // Task source instances and their settings; no secrets.
  sourcesConfig: string
  // Credential records for task sources; owner-only.
  credentials: string
  // Machine-level behavior owned by core, not by a particular desktop window.
  awakeConfig: string
  // How chats run: whether agents suggest the user's next message.
  chatSettings: string
  // Images, by content hash; owner-only.
  attachments: string
  sessions: string
  // Agent Skills Conclave installed: their repositories, the lock that pins them, and the bundles
  // built from them for agents.
  skills: string
  // The user's MCP servers; their secrets are in credentials.
  mcpServers: string
  modelProviders: string
  // The agents' accounts, and the config folder of each but the user's own.
  agentAccounts: string
  agentAccountHomes: string
  // Which projects' setup and check commands the user allowed, by a hash of them.
  projectTrust: string
}

export function conclavePaths(home: string = conclaveHome()): ConclavePaths {
  return {
    home,
    database: path.join(home, 'conclave.db'),
    coreEndpoint: path.join(home, 'core.json'),
    worktrees: path.join(home, 'worktrees'),
    daemonSocket: daemonSocketPath(home),
    sourcesConfig: path.join(home, 'sources.json'),
    credentials: path.join(home, 'credentials.json'),
    awakeConfig: path.join(home, 'awake.json'),
    chatSettings: path.join(home, 'chat-settings.json'),
    attachments: path.join(home, 'attachments'),
    sessions: path.join(home, 'sessions'),
    skills: path.join(home, 'skills'),
    mcpServers: path.join(home, 'mcp-servers.json'),
    modelProviders: path.join(home, 'model-providers.json'),
    agentAccounts: path.join(home, 'agent-accounts.json'),
    agentAccountHomes: path.join(home, 'agent-accounts'),
    projectTrust: path.join(home, 'project-trust.json')
  }
}
