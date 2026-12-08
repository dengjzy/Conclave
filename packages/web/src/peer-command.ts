import { CHAT_COMMAND_ARGUMENTS, type AgentKind, type Node, type PeerCliTarget, type UiLocale } from '@conclave/protocol'
import type { CommandEntry } from './chat-commands'
import { translate } from './i18n'
import { agentLabel } from './labels'

type PeerCommandOptions = {
  localAgents: readonly AgentKind[]
  onlineNodes: readonly Pick<Node, 'id' | 'label'>[]
  targets?: readonly PeerCliTarget[] | null
  locale: UiLocale
}

const peerCommands = [
  'conclave agents --all-nodes',
  'conclave ask --agent <agent> [--node <nodeId>] --dir <path> --progress -- "<task>"',
  'conclave wait <id>',
  'conclave read <id>',
  'conclave handoff <id> --to <agent>'
].join('; ')

export function buildPeerPrompt({ localAgents, onlineNodes, targets, locale }: PeerCommandOptions): string {
  const none = translate(locale, 'peerCommand.none')
  const scope = targets != null
    ? translate(locale, 'peerCommand.restricted', { targets: targets.map(({ nodeId, agent }) => `${nodeId}:${agent}`).join(', ') || none })
    : translate(locale, 'peerCommand.unrestricted', {
      agents: localAgents.map(agentLabel).join(', ') || none,
      nodes: onlineNodes.map(({ label, id }) => `${label.replace(/\s+/g, ' ')} (${id})`).join(', ') || none
    })
  return [
    translate(locale, 'peerCommand.environment'),
    translate(locale, 'peerCommand.commands', { commands: peerCommands }),
    scope,
    '',
    CHAT_COMMAND_ARGUMENTS
  ].join('\n')
}

export function peerCommandEntry(options: PeerCommandOptions): CommandEntry {
  const description = translate(options.locale, 'ChatComposer.peerCommand')
  return {
    source: 'conclave',
    name: 'peer',
    description,
    argumentHint: translate(options.locale, 'chatCommands.arguments'),
    command: { id: 'builtin:peer', createdAt: 0, name: 'peer', prompt: buildPeerPrompt(options), description, projectPath: null }
  }
}
