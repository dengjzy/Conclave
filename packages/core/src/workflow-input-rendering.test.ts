import { readFileSync } from 'node:fs'
import { Conversation, ConversationMessage } from '@conclave/protocol'
import { expect, it } from 'vitest'
import { legacyId, retiredWireFixture } from '../test/retired-wire-fixture'
import { syncLineIndex } from './line-index'

const core = retiredWireFixture()

async function writeAsk(text: string) {
  const line = Conversation.parse({ id: legacyId, agent: 'claude', title: 'Literal input', workspacePath: core.home,
    projectPaths: [], sessionId: null, titleLocked: true, managedWorkspace: false, createdAt: 1, updatedAt: 1 })
  const message = ConversationMessage.parse({ conversationId: line.id, stageId: legacyId, role: 'user', agent: 'claude',
    sequence: 1, eventKey: 'ask:1', text, createdAt: 1, complete: true })
  const index = await syncLineIndex(line, [message])
  return readFileSync(index.indexPath, 'utf8').split('## Ask 1\n\n')[1]
}

it('records named bindings verbatim in the Line index', async () => {
  const ask = 'Read {{input.note}}'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records quoted paths verbatim in the Line index', async () => {
  const ask = 'Read "/tmp/a file.md"'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records binding order verbatim in the Line index', async () => {
  const ask = '{{first}} then {{next}}'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records repeated tokens verbatim in the Line index', async () => {
  const ask = '{{name}} {{name}}'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records ordinary prose verbatim in the Line index', async () => {
  const ask = 'Describe the result.'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records other brace expressions verbatim in the Line index', async () => {
  const ask = '{example} and ${{name}}'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records multiline asks verbatim in the Line index', async () => {
  const ask = 'First line\n  second line\n'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records camel-case and underscore verbatim in the Line index', async () => {
  const ask = '{{buildLog}} {{build_log}}'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records unknown bindings verbatim in the Line index', async () => {
  const ask = 'Keep {{missing}} unchanged'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records nested JSON verbatim in the Line index', async () => {
  const ask = '{"params":[{"value":"{{ref}}"}]}'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records JSON booleans and null verbatim in the Line index', async () => {
  const ask = '{"ok":false,"ref":null,"attempt":2}'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records literal selectors verbatim in the Line index', async () => {
  const ask = 'usb:slot/1'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records artifact links verbatim in the Line index', async () => {
  const ask = '[Report](work.md)'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records Markdown code fences verbatim in the Line index', async () => {
  const ask = '```json\n{"value":1}\n```'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records non-English prose verbatim in the Line index', async () => {
  const ask = '请保留内容原样。'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records absolute paths verbatim in the Line index', async () => {
  const ask = 'Open /tmp/report.md'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records relative paths verbatim in the Line index', async () => {
  const ask = 'Open ./report.md'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records Windows paths verbatim in the Line index', async () => {
  const ask = 'Open C:\\temp\\report.txt'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records bare filenames verbatim in the Line index', async () => {
  const ask = 'Compare build.log with old.log'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})

it('records shell-like text verbatim in the Line index', async () => {
  const ask = 'Print $HOME, do not expand it'
  expect(await writeAsk(ask)).toBe(ask + '\n')
})
