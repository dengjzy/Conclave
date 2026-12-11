import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@conclave/protocol'
import { ChatNode, type ChatFileNode } from '../chat-file-scope'
import { ChatPreviewCard } from './ChatPreviewCard'

vi.hoisted(() => {
  vi.stubGlobal('window', { conclave: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

type ToolItem = Extract<ChatItem, { kind: 'tool' }>
const show = (path: string): ToolItem => ({
  id: 'show', kind: 'tool', stageId: 'stage', revision: 1, at: 0, name: 'show_preview', title: path,
  input: JSON.stringify({ path, title: 'Shot' }), output: null, status: 'done', diffs: []
})
const render = (item: ToolItem, node: ChatFileNode | null = null) =>
  renderToStaticMarkup(createElement(ChatNode.Provider, { value: node }, createElement(ChatPreviewCard, { item })))

describe('chat preview card', () => {
  it('loads a local image through Core in a browser', () => {
    vi.stubGlobal('window', { conclave: undefined })
    const html = render(show('/tmp/My Shots/#1.png'))
    expect(html).toContain('src="/api/preview?path=%2Ftmp%2FMy%20Shots%2F%231.png&amp;v=0"')
    expect(html).not.toContain('conclave-preview://')
  })

  it('loads a page through Core in a browser', () => {
    vi.stubGlobal('window', { conclave: undefined })
    const html = render(show('/tmp/report.html'))
    expect(html).toContain('<iframe')
    expect(html).toContain('src="/api/preview?path=%2Ftmp%2Freport.html&amp;v=0"')
  })

  it('keeps the desktop preview protocol when the shell can read the file', () => {
    vi.stubGlobal('window', { conclave: { revealFile: async () => null } })
    const html = render(show('/tmp/My Shots/#1.png'))
    expect(html).toContain('src="conclave-preview://file/tmp/My%20Shots/%231.png?v=0"')
  })

  it('loads remote images and sandboxed HTML through the paired viewer even in the desktop shell', () => {
    vi.stubGlobal('window', { conclave: { revealFile: async () => null } })
    for (const [name, tag] of [['a.png', '<img'], ['a.html', '<iframe']] as const) {
      const html = render(show('/srv/' + name), { nodeId: 'dell', spaceId: 'work', preview: true })
      expect(html).toContain(tag)
      expect(html).toContain(`src="/api/preview?path=%2Fsrv%2F${name}&amp;nodeId=dell&amp;spaceId=work&amp;v=0"`)
      expect(html).not.toContain('conclave-preview:')
    }
  })

  it('points at the node when the viewer cannot proxy remote files', () => {
    vi.stubGlobal('window', { conclave: undefined })
    const html = render(show('/srv/shots/a.png'), { nodeId: 'build-mac', spaceId: 'work', preview: false })
    expect(html).toContain('这个文件在远端节点 build-mac 上')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<iframe')
  })
})
