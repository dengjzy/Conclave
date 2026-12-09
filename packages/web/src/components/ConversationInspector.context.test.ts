import { expect, it } from 'vitest'
import { ContextReceipt } from '@conclave/protocol'
import { chat, render, wire } from '../../test/workbench-fixture'
import { ConversationInspector } from './ConversationInspector'
import { ContextReceiptRows } from './ContextReceiptPanel'

it('renders sorted metadata rows in a collapsed read-only disclosure', () => {
  const receipt = ContextReceipt.parse({
    conversationId: chat.id, stageId: 'stage', agent: chat.agent, at: 1,
    items: [
      { source: 'workspace', label: 'repo', delivery: 'file', load: 'delivered', bytes: 5 },
      { source: 'project-instructions', label: 'AGENTS.md', delivery: 'file', load: 'unverified', bytes: 42, sha256: 'abcdef123456' }
    ]
  })
  const html = render(ContextReceiptRows, { receipt })
  expect(html).toContain('<details class="inspector-fold context-receipt">')
  expect(html).toContain('AGENTS.md')
  expect(html).toContain('42 B')
  expect(html).toContain('abcdef123456')
  expect(html).toContain('Unverified')
  expect(html).toContain('Delivered')
  expect(html.indexOf('AGENTS.md')).toBeLessThan(html.indexOf('>repo<'))
})

it('shows the empty state for a stage without a receipt', () => {
  const html = render(ContextReceiptRows, { receipt: null })
  expect(html).toContain('No context receipt for this stage yet')
  expect(html).not.toContain('<table')
})

it('offers the Context tab last and only when Core advertises it', () => {
  const props = { conversation: chat, widthRatio: 0.5, onWidthRatioChange() {}, wire: true }
  wire(['line-bridge'])
  expect(render(ConversationInspector, props)).not.toContain('>Context</button>')
  wire(['line-bridge', 'context-receipt'])
  const html = render(ConversationInspector, props)
  expect(html).toContain('>Context</button>')
  expect(html).toMatch(/>Raw data<\/button><button[^>]+>Context<\/button>/i)
})
