import { describe, expect, it, vi } from 'vitest'
import { fetchPublicGithubIssue, parseSourceUrl } from './source-url-resolver'

describe('source-url-resolver', () => {
  it('parses GitHub Issue and Pull Request URLs', () => {
    const issue = parseSourceUrl('https://github.com/vitejs/vite/issues/18000')
    expect(issue).toEqual({
      kind: 'github',
      provider: 'github',
      host: 'github.com',
      owner: 'vitejs',
      repo: 'vite',
      number: 18000,
      isPull: false,
      key: 'vitejs/vite#18000',
      url: 'https://github.com/vitejs/vite/issues/18000'
    })

    const pr = parseSourceUrl('https://www.github.com/vitejs/vite/pull/18001/files')
    expect(pr).toMatchObject({
      kind: 'github',
      provider: 'github',
      host: 'github.com',
      owner: 'vitejs',
      repo: 'vite',
      number: 18001,
      isPull: true,
      key: 'vitejs/vite#18001'
    })
  })

  it('parses GitLab Issue / Merge Request URLs and Jira browse URLs', () => {
    const glIssue = parseSourceUrl('https://gitlab.example.com/platform/firmware/core/-/issues/42')
    expect(glIssue).toEqual({
      kind: 'gitlab',
      provider: 'gitlab',
      host: 'gitlab.example.com',
      projectPath: 'platform/firmware/core',
      iid: 42,
      isMergeRequest: false,
      key: 'platform/firmware/core#42',
      url: 'https://gitlab.example.com/platform/firmware/core/-/issues/42'
    })

    const glMr = parseSourceUrl('https://gitlab.example.com/platform/firmware/-/merge_requests/19/diffs')
    expect(glMr).toMatchObject({
      kind: 'gitlab',
      isMergeRequest: true,
      key: 'platform/firmware!19'
    })

    const jira = parseSourceUrl('https://jira.example.com/browse/PLAT-2048?filter=all')
    expect(jira).toEqual({
      kind: 'jira',
      provider: 'jira',
      host: 'jira.example.com',
      site: 'https://jira.example.com',
      key: 'PLAT-2048',
      url: 'https://jira.example.com/browse/PLAT-2048?filter=all'
    })
  })

  it('matches custom plugin URL matchers and rejects non-matching URLs', () => {
    const custom = parseSourceUrl('https://social.example.com/post/abc123xyz', {
      pluginMatchers: [
        {
          id: 'social-post',
          label: 'Social Inspiration Link',
          pattern: '^https://social\\.example\\.com/post/[a-z0-9]+$',
          provider: 'social-clip'
        }
      ]
    })
    expect(custom).toEqual({
      kind: 'plugin',
      provider: 'social-clip',
      rawKey: 'https://social.example.com/post/abc123xyz',
      url: 'https://social.example.com/post/abc123xyz'
    })

    expect(parseSourceUrl('not a url')).toBeNull()
    expect(parseSourceUrl('https://example.com/docs/getting-started')).toBeNull()
  })

  it('fetches public GitHub issue details and comments without requiring authentication', async () => {
    const parsed = parseSourceUrl('https://github.com/vitejs/vite/issues/18000')
    expect(parsed?.kind).toBe('github')
    if (!parsed || parsed.kind !== 'github') return

    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input)
      if (url === 'https://api.github.com/repos/vitejs/vite/issues/18000') {
        return new Response(
          JSON.stringify({
            number: 18000,
            title: 'HMR race condition when CSS module updates rapidly',
            html_url: 'https://github.com/vitejs/vite/issues/18000',
            state: 'open',
            updated_at: '2026-11-10T08:30:00Z',
            body: 'Steps to reproduce:\n1. Edit `a.module.css` twice within 50ms.',
            labels: [{ name: 'bug' }, { name: 'hmr' }],
            user: { login: 'dev-reporter' }
          }),
          { status: 200 }
        )
      }
      if (url.startsWith('https://api.github.com/repos/vitejs/vite/issues/18000/comments')) {
        return new Response(
          JSON.stringify([
            {
              user: { login: 'maintainer' },
              created_at: '2026-11-10T09:15:00Z',
              body: 'Confirmed in `packages/vite/src/node/server/hmr.ts`.'
            }
          ]),
          { status: 200 }
        )
      }
      return new Response('Not Found', { status: 404 })
    })

    const detail = await fetchPublicGithubIssue(parsed, new AbortController().signal, mockFetch)
    expect(detail).toMatchObject({
      key: 'vitejs/vite#18000',
      title: 'HMR race condition when CSS module updates rapidly',
      status: 'open',
      statusCategory: 'todo',
      type: 'Issue'
    })
    expect(detail.markdown).toContain('@dev-reporter')
    expect(detail.markdown).toContain('bug, hmr')
    expect(detail.markdown).toContain('Edit `a.module.css` twice')
    expect(detail.markdown).toContain('packages/vite/src/node/server/hmr.ts')
  })
})
