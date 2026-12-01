import { describe, expect, it } from 'vitest'
import { isRpcMethod, isRpcNotificationName, CORE_FEATURES } from './rpc'
import { browserToolKind, imageMarker, isConclaveRequest, isBrowserBookmarksTool, isBrowserTool, isPreviewImage, isPreviewTool, conclaveToolName, takeImageMarkers, todoToolKind, toolImagePath } from './chat'
import { McpServerName } from './mcp'
import { isTerminalRunTool } from './terminal'

describe('tool names', () => {
  it('reads Conclave tools as either agent names them', () => {
    expect(conclaveToolName('mcp__conclave__browser_click')).toBe('browser_click')
    expect(conclaveToolName('conclave.show_preview')).toBe('show_preview')
    expect(conclaveToolName('Bash')).toBeNull()
    expect(conclaveToolName('mcp__other__browser_click')).toBeNull()
    expect(isPreviewTool('conclave.show_preview')).toBe(true)
  })

  it('reads its own requests, image markers and server name as Conclave writes them', () => {
    expect(isTerminalRunTool('conclave_terminal_run')).toBe(true)
    expect(isConclaveRequest('conclave:browser-host:1')).toBe(true)
    expect(isConclaveRequest('toolu_1')).toBe(false)
    const id = `${'c'.repeat(64)}.png`
    expect(takeImageMarkers(`[conclave-image ${id} 2x1]`).images).toEqual([{ id, width: 2, height: 1 }])
    expect(McpServerName.safeParse('conclave').success).toBe(false)
  })

  it('shows a picture a call looked at on disk from the file, for a Read, a view_image or an image_gen alone', () => {
    expect(toolImagePath({ name: 'Read', title: '/tmp/shot.png' })).toBe('/tmp/shot.png')
    expect(toolImagePath({ name: 'Read', title: 'C:\\tmp\\shot.png' })).toBe('C:\\tmp\\shot.png')
    expect(toolImagePath({ name: 'imageView', title: '/tmp/shot.JPG' })).toBe('/tmp/shot.JPG')
    expect(toolImagePath({ name: 'imageGeneration', title: '/tmp/drawn.png' })).toBe('/tmp/drawn.png')
    expect(toolImagePath({ name: 'imageGeneration', title: '' })).toBeNull()
    expect(toolImagePath({ name: 'Read', title: '/tmp/notes.md' })).toBeNull()
    expect(toolImagePath({ name: 'Read', title: 'shot.png' })).toBeNull()
    expect(toolImagePath({ name: 'Bash', title: '/tmp/shot.png' })).toBeNull()
  })

  it('shows a picture as an image and a page or an SVG in a frame', () => {
    expect(isPreviewImage('/tmp/shot.PNG')).toBe(true)
    expect(isPreviewImage('/tmp/chart.webp')).toBe(true)
    expect(isPreviewImage('/tmp/chart.svg')).toBe(false)
    expect(isPreviewImage('/tmp/index.html')).toBe(false)
  })

  it('knows the browser tools and no other', () => {
    expect(browserToolKind('mcp__conclave__browser_navigate')).toBe('navigate')
    expect(browserToolKind('conclave.browser_tabs')).toBe('tabs')
    expect(browserToolKind('conclave.browser_fly')).toBeNull()
    expect(browserToolKind('mcp__conclave__show_preview')).toBeNull()
    expect(isBrowserTool('conclave.browser_click')).toBe(true)
    expect(isBrowserTool('Edit')).toBe(false)
  })
})

describe('image markers', () => {
  const id = `${'a'.repeat(64)}.jpg`

  it('round-trips an image through a text block', () => {
    const text = `截图已保存\n${imageMarker({ id, width: 1280, height: 800 })}`
    expect(takeImageMarkers(text)).toEqual({ text: '截图已保存', images: [{ id, width: 1280, height: 800 }] })
  })

  it('takes several markers and leaves the rest of the text as it was', () => {
    const other = `${'b'.repeat(64)}.png`
    const text = `${imageMarker({ id, width: 1, height: 2 })}\n\n一段说明\n${imageMarker({ id: other, width: 3, height: 4 })}\n`
    const taken = takeImageMarkers(text)
    expect(taken.images).toEqual([{ id, width: 1, height: 2 }, { id: other, width: 3, height: 4 }])
    expect(taken.text).toBe('一段说明')
  })

  it('returns text without markers untouched', () => {
    expect(takeImageMarkers('[conclave-image nope 1x1]\nplain')).toEqual({ text: '[conclave-image nope 1x1]\nplain', images: [] })
  })
})
describe('historical browser tools on the v19 wire', () => {
  it('recognizes archived bookmark and todo calls without treating third-party tools as Conclave tools', () => {
    expect(isBrowserBookmarksTool('mcp__conclave__browser_bookmarks')).toBe(true)
    expect(isBrowserBookmarksTool('conclave.browser_bookmarks')).toBe(true)
    expect(isBrowserBookmarksTool('browser_bookmarks')).toBe(false)
    expect(isBrowserBookmarksTool('mcp__tracker__browser_bookmarks')).toBe(false)
    expect(todoToolKind('mcp__conclave__user_todo_add')).toBe('add')
    expect(todoToolKind('conclave.user_todo_list')).toBe('list')
    expect(todoToolKind('conclave.user_todo_check')).toBe('check')
    expect(todoToolKind('conclave.user_todo_delete')).toBeNull()
    expect(todoToolKind('thirdparty.user_todo_list')).toBeNull()
  })

  it('omits hosted navigation and subscriptions', () => {
    expect(isRpcMethod('browser.navigate')).toBe(false)
    expect(isRpcMethod('browser.watch')).toBe(false)
    expect(isRpcMethod('browser.snapshot')).toBe(false)
    expect(isRpcNotificationName('browser.tabsChanged')).toBe(false)
  })

  it('omits the old bookmark repository', () => {
    expect(isRpcMethod('bookmarks.list')).toBe(false)
    expect(isRpcMethod('bookmarks.import')).toBe(false)
    expect(isRpcNotificationName('bookmarks.changed')).toBe(false)
  })

  it('advertises chat references without advertising the former embedded browser', () => {
    expect(CORE_FEATURES).toContain('chat-references')
    expect(CORE_FEATURES).toContain('file-preview')
    expect(CORE_FEATURES).not.toContain('browser')
    expect(CORE_FEATURES).not.toContain('bookmarks')
  })

  it('keeps the attachment reader and editor on the new wire', () => {
    expect(isRpcMethod('attachments.read')).toBe(true)
    expect(isRpcMethod('attachments.stat')).toBe(true)
    expect(isRpcMethod('files.resolve')).toBe(true)
    expect(isRpcMethod('files.read')).toBe(true)
  })

  it('retains chat streaming and historical actions for project folders', () => {
    expect(isRpcNotificationName('conversations.chatItems')).toBe(true)
    expect(isRpcNotificationName('conversations.chatDelta')).toBe(true)
    expect(isRpcMethod('projects.searchFiles')).toBe(true)
  })

  it('does not treat browser marker text as a screenshot', () => {
    expect(takeImageMarkers('[browser-page]')).toEqual({ text: '[browser-page]', images: [] })
    expect(toolImagePath({ name: 'browser_click', title: '/tmp/image.png' })).toBeNull()
  })
})
