#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

if (process.argv.includes('--version')) {
  console.log('codex-cli 0.177.3')
  process.exit(0)
}
if (process.argv[2] !== 'app-server') process.exit(0)

const efforts = ['low', 'medium', 'high', 'xhigh', 'max']
const astra = 'gpt-6.3-astra'
const catalog = [
  { id: astra, displayName: 'GPT-6.3 Astra', efforts: [...efforts, 'ultra', 'persistent'] },
  { id: 'gpt-6-luna', displayName: 'GPT-6 Luna', efforts }
].map(({ id, displayName, efforts }) => ({
  id, displayName, isDefault: id === astra, defaultReasoningEffort: 'medium',
  supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort }))
}))

let model = astra
let effort = 'medium'
const emit = (frame) => console.log(JSON.stringify(frame))
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  const reply = (result) => emit({ id, result })
  switch (method) {
    case 'initialize': reply({}); break
    case 'config/read': reply({ config: { model: astra } }); break
    case 'model/list': reply({ data: catalog }); break
    case 'skills/list': reply({ data: [] }); break
    case 'thread/start':
    case 'thread/resume':
      model = params.model ?? astra
      reply({ thread: { id: params.threadId ?? randomUUID() }, model, reasoningEffort: 'medium' })
      break
    case 'turn/start': {
      const { threadId } = params
      model = params.model ?? model
      effort = params.effort ?? effort
      const turnId = randomUUID()
      reply({ turn: { id: turnId } })
      emit({ method: 'thread/settings/updated', params: { threadId, threadSettings: { model, effort } } })
      const item = { id: randomUUID(), type: 'agentMessage', text: `Codex received ${model} / ${effort}` }
      emit({ method: 'item/completed', params: { threadId, turnId, item } })
      emit({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } })
    }
  }
})
