import { expect, it } from 'vitest'
import { createMcpHandler } from './mcp-server'

const request = (method: string, params?: object) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
const preview = async () => {}
const terminal = { call: async () => ({ text: 'terminal' }) }
const history = { call: async () => ({ text: 'history' }) }

it('lists only preview and terminal tools without an explicit history opt-in', async () => {
  const handle = createMcpHandler({ preview, terminal })
  expect(await handle(request('tools/list'))).toMatchObject({
    result: { tools: ['show_preview', 'terminal_run', 'terminal_read', 'terminal_stop'].map(name => ({ name })) }
  })
  for (const name of ['list_workbench_views', 'preview_workbench_view', 'peer_list', 'peer_send', 'peer_done', 'history_list']) {
    expect(await handle(request('tools/call', { name }))).toMatchObject({ error: { code: -32602, message: 'unknown tool' } })
  }
})

it('adds only history tools when the user opts in, and keeps terminal writes out of plan mode', async () => {
  const handle = createMcpHandler({ preview, terminal, history, planOnly: true })
  expect(await handle(request('tools/list'))).toMatchObject({
    result: { tools: ['show_preview', 'terminal_read', 'history_list', 'history_read'].map(name => ({ name })) }
  })
})
