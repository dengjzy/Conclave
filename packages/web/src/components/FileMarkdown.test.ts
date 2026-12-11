import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { wire } from '../../test/workbench-fixture'
import type { FileNodeScope } from '../file-tabs'
import { FileMarkdown, markdownFileReference } from './FileMarkdown'

vi.hoisted(() => {
  vi.stubGlobal('window', { conclave: undefined })
})

const render = (text: string, node?: FileNodeScope) => renderToStaticMarkup(createElement(FileMarkdown, {
  text,
  file: { path: '/project/docs/guide.md', root: '/project', relative: 'docs/guide.md', kind: 'file' },
  scope: { conversationId: 'chat', roots: ['/project'], ...node }
}))

describe('Markdown file preview', () => {
  it('renders headings, tables, code and safe HTML used by README files', () => {
    const html = render('<div align="center">\n\n# Guide\n\n</div>\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```js\nconst ready = true\n```')
    expect(html).toContain('<h1>Guide</h1>')
    expect(html).toContain('<table>')
    expect(html).toContain('hljs-keyword')
    expect(html).not.toContain('&lt;div')
  })

  it('resolves local links and images against the document folder, including Windows and escaped filenames', () => {
    expect(markdownFileReference('../README.md#L12', '/project/docs/guide.md')).toEqual({ path: '/project/README.md', line: 12 })
    expect(markdownFileReference('images/a%20b.png', '/project/docs/guide.md')).toEqual({ path: '/project/docs/images/a b.png', line: null })
    expect(markdownFileReference('..\\README.md', 'C:\\project\\docs\\guide.md')).toEqual({ path: 'C:/project/README.md', line: null })
    expect(markdownFileReference('https://example.com/a', '/project/docs/guide.md')).toBeNull()
    expect(render('[Next](next.md)')).toContain('title="/project/docs/next.md"')
    expect(render('![Diagram](images/diagram.png)')).toContain('src="/api/preview?path=%2Fproject%2Fdocs%2Fimages%2Fdiagram.png"')
  })

  it('previews document-relative images on their owning node when the viewer supports it', () => {
    const remote = { nodeId: 'peer', spaceId: 'lab' }
    const markdown = '![Figure](images/figure.png)'
    expect(render(markdown, remote)).not.toContain('<img')
    wire(['remote-file-preview'])
    expect(render(markdown, remote)).toContain('src="/api/preview?path=%2Fproject%2Fdocs%2Fimages%2Ffigure.png&amp;nodeId=peer&amp;spaceId=lab"')
  })

  it('renders absolute file URLs through the owning node and never emits a native file URL', () => {
    wire(['remote-file-preview'])
    const html = render([
      '![shot](file:///tmp/my%20shot.png)',
      '![windows](file:///C:/screens/win.png)',
      '[notes](file:///C:/docs/notes.md#L7)',
      '![other](file:///tmp/config.txt)',
      '<img src="file:///tmp/raw.svg" onerror="alert(1)">'
    ].join('\n\n'), { nodeId: 'studio', spaceId: 'lab' })
    expect(html).toContain('src="/api/preview?path=%2Ftmp%2Fmy%20shot.png&amp;nodeId=studio&amp;spaceId=lab"')
    expect(html).toContain('src="/api/preview?path=C%3A%2Fscreens%2Fwin.png&amp;nodeId=studio&amp;spaceId=lab"')
    expect(html).toContain('title="C:/docs/notes.md"')
    expect(html).toContain('src="/api/preview?path=%2Ftmp%2Fraw.svg&amp;nodeId=studio&amp;spaceId=lab"')
    expect(html).not.toMatch(/file:\/\/|onerror|alert\(|src="[^"]*config.txt/)
  })

  it('removes executable HTML and offers remote images as links', () => {
    const html = render('<script>alert(1)</script>\n\n<iframe src="https://example.com"></iframe>\n\n<img src="images/a.png" onerror="alert(2)" />\n\n[bad](javascript:alert(3))\n\n![Badge](https://example.com/badge.png)')
    expect(html).not.toMatch(/<script|<iframe|onerror|javascript:|alert\(/)
    expect(html).not.toContain('src="https://example.com')
    expect(html).toContain('href="https://example.com/badge.png"')
  })
})
