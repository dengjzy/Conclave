import { expect, it } from 'vitest'
import { AGENT_KINDS, CHAT_COMMAND_ARGUMENTS } from '@conclave/protocol'
import { expandPrompt, typedConclaveCommand } from './chat-commands'
import { agentLabel } from './labels'
import { buildPeerPrompt, peerCommandEntry } from './peer-command'

const scope = { localAgents: AGENT_KINDS, onlineNodes: [{ id: 'dell', label: 'Dell' }, { id: 'ubuntu', label: 'Ubuntu Build' }] }

it('offers an editable Conclave slash expansion with the CLI instructions and unrestricted scope', () => {
  const entry = peerCommandEntry({ ...scope, targets: null, locale: 'en' })
  expect(entry).toMatchObject({ source: 'conclave', name: 'peer', argumentHint: expect.any(String) })
  const typed = typedConclaveCommand('/peer Review the release', [entry])
  expect(typed?.command).toMatchObject({ id: 'builtin:peer', projectPath: null, description: entry.description })
  if (!typed) throw new Error('Expected a /peer expansion')
  const { prompt } = typed.command
  const [instructions = '', argumentsLine] = prompt.split('\n\n')
  expect(argumentsLine).toBe(CHAT_COMMAND_ARGUMENTS)
  expect(instructions.split('\n')).toHaveLength(3)
  for (const text of [
    'PATH', 'CONCLAVE_HOME', 'conclave agents --all-nodes',
    'conclave ask --agent <agent> [--node <nodeId>] --dir <path> --progress -- "<task>"',
    'conclave wait <id>', 'conclave read <id>', 'conclave handoff <id> --to <agent>',
    'Dell (dell)', 'Ubuntu Build (ubuntu)', ...scope.localAgents.map(agentLabel)
  ]) expect(instructions).toContain(text)
  expect(expandPrompt(prompt, typed.args)).toBe(`${instructions}\n\nReview the release`)
})

it('lists only the configured node-agent pairs and distinguishes an empty allowlist', () => {
  const restricted = buildPeerPrompt({ ...scope, targets: [{ nodeId: 'dell', agent: 'pi' }], locale: 'zh-CN' })
  expect(restricted.split('\n')[2]).toBe('仅允许以下目标（nodeId:agent）：dell:pi')
  expect(restricted).not.toMatch(/Dell|Ubuntu Build|Claude/)
  const empty = buildPeerPrompt({ ...scope, targets: [], locale: 'en' })
  expect(empty.split('\n')[2]).toBe('Allowed targets only (nodeId:agent): none')
})
