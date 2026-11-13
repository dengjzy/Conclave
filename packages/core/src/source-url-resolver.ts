import { z } from 'zod'
import type { WorkbenchUrlMatcher } from '@conclave/protocol'
import { SourceError } from './source-error'
import type { SourceIssueDetail } from './source-provider'

export type ParsedSourceUrl =
  | {
      kind: 'github'
      provider: 'github'
      host: string
      owner: string
      repo: string
      number: number
      isPull: boolean
      key: string
      url: string
    }
  | {
      kind: 'gitlab'
      provider: 'gitlab'
      host: string
      projectPath: string
      iid: number
      isMergeRequest: boolean
      key: string
      url: string
    }
  | {
      kind: 'jira'
      provider: 'jira'
      host: string
      site: string
      key: string
      url: string
    }
  | {
      kind: 'plugin'
      provider: string
      rawKey: string
      url: string
    }

const GithubIssueApi = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  html_url: z.string().url(),
  state: z.string(),
  draft: z.boolean().optional(),
  updated_at: z.string().optional(),
  body: z.string().nullable().optional(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])).default([]),
  pull_request: z.object({ merged_at: z.string().nullable().optional() }).passthrough().optional(),
  user: z.object({ login: z.string() }).nullable().optional()
})

const GithubCommentApi = z.object({
  user: z.object({ login: z.string() }).nullable().optional(),
  created_at: z.string().optional(),
  body: z.string().nullable().optional()
})

export function parseSourceUrl(
  rawUrl: string,
  options: {
    githubHosts?: readonly string[]
    gitlabHosts?: readonly string[]
    jiraHosts?: readonly string[]
    pluginMatchers?: readonly WorkbenchUrlMatcher[]
  } = {}
): ParsedSourceUrl | null {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  const host = parsed.host.toLowerCase()
  const hostname = parsed.hostname.toLowerCase()
  const pathname = parsed.pathname

  // 1. GitLab Issue / Merge Request (`/<group>/<project>/-/(issues|merge_requests)/<iid>`)
  const gitlabMatch = /^\/([A-Za-z0-9_./-]+?)\/-\/(issues|merge_requests)\/(\d+)(?:\/.*)?$/.exec(pathname)
  if (gitlabMatch) {
    const projectPath = gitlabMatch[1]!
    const isMergeRequest = gitlabMatch[2] === 'merge_requests'
    const iid = Number(gitlabMatch[3])
    const separator = isMergeRequest ? '!' : '#'
    return {
      kind: 'gitlab',
      provider: 'gitlab',
      host,
      projectPath,
      iid,
      isMergeRequest,
      key: `${projectPath}${separator}${iid}`,
      url: parsed.href
    }
  }

  // 2. Jira Issue (`/browse/<PROJ-123>`)
  const jiraMatch = /^\/browse\/([A-Z][A-Z0-9_]*-\d+)(?:\/.*)?$/i.exec(pathname)
  if (jiraMatch) {
    const key = jiraMatch[1]!.toUpperCase()
    return {
      kind: 'jira',
      provider: 'jira',
      host,
      site: `${parsed.protocol}//${parsed.host}`,
      key,
      url: parsed.href
    }
  }

  // 3. GitHub Issue / Pull Request (`/<owner>/<repo>/(issues|pull)/<number>`)
  const ghHosts = new Set(['github.com', 'www.github.com', ...(options.githubHosts ?? []).map((h) => h.toLowerCase())])
  const ghMatch = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(issues|pull)\/(\d+)(?:\/.*)?$/.exec(pathname)
  if (ghMatch && (ghHosts.has(hostname) || ghHosts.has(host) || hostname.includes('github'))) {
    const owner = ghMatch[1]!
    const repo = ghMatch[2]!
    const isPull = ghMatch[3] === 'pull'
    const number = Number(ghMatch[4])
    const normalizedHost = hostname === 'www.github.com' ? 'github.com' : host
    return {
      kind: 'github',
      provider: 'github',
      host: normalizedHost,
      owner,
      repo,
      number,
      isPull,
      key: `${owner}/${repo}#${number}`,
      url: parsed.href
    }
  }

  // 4. Plugin-contributed URL matchers
  for (const matcher of options.pluginMatchers ?? []) {
    if (!matcher.provider) continue
    try {
      const regex = new RegExp(matcher.pattern, 'i')
      if (regex.test(rawUrl.trim())) {
        return {
          kind: 'plugin',
          provider: matcher.provider,
          rawKey: rawUrl.trim(),
          url: parsed.href
        }
      }
    } catch {
      // Ignore invalid plugin regex rather than failing built-in resolution.
    }
  }

  return null
}

// Public unauthenticated fallback for github.com so pasting a public GitHub issue/PR URL works out of the box.
export async function fetchPublicGithubIssue(
  parsed: Extract<ParsedSourceUrl, { kind: 'github' }>,
  signal: AbortSignal,
  http: typeof fetch = fetch
): Promise<SourceIssueDetail> {
  if (parsed.host !== 'github.com') {
    throw new SourceError('not-configured', `请先在事项渠道中配置并登录企业 GitHub（${parsed.host}）`)
  }
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Conclave-Workbench'
  }
  const baseUrl = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/issues/${parsed.number}`
  let response: Response
  try {
    response = await http(baseUrl, { headers, signal })
  } catch (error) {
    throw new SourceError('request-failed', `无法连接 GitHub：${error instanceof Error ? error.message : String(error)}`)
  }
  if (response.status === 404) {
    throw new SourceError('not-found', `找不到公开单据 ${parsed.key}（若是私有仓库，请先在 GitHub 渠道登录或使用 gh auth login）`)
  }
  if (response.status === 401 || response.status === 403) {
    throw new SourceError('auth-failed', `访问 ${parsed.key} 受限（私有仓库或触发匿名限流，请先登录 GitHub 渠道）`)
  }
  if (!response.ok) {
    throw new SourceError('request-failed', `GitHub 返回 HTTP ${response.status}`)
  }

  const item = GithubIssueApi.parse(await response.json())
  let comments: z.infer<typeof GithubCommentApi>[] = []
  try {
    const commentsRes = await http(`${baseUrl}/comments?per_page=30`, { headers, signal })
    if (commentsRes.ok) {
      comments = z.array(GithubCommentApi).parse(await commentsRes.json())
    }
  } catch {
    // Comments are supplemental; keep the issue body if comments fail.
  }

  const isPr = Boolean(item.pull_request) || parsed.isPull
  const statusCategory = item.state === 'closed' ? 'done' : item.draft ? 'todo' : 'todo'
  const labelNames = item.labels.map((l) => (typeof l === 'string' ? l : l.name))
  const lines: string[] = [
    `# ${item.title} (${parsed.key})`,
    '',
    `- **类型**: ${isPr ? 'Pull Request' : 'Issue'}`,
    `- **状态**: ${item.state}${item.draft ? ' (draft)' : ''}`,
    ...(item.user?.login ? [`- **作者**: @${item.user.login}`] : []),
    ...(labelNames.length > 0 ? [`- **标签**: ${labelNames.join(', ')}`] : []),
    `- **链接**: ${item.html_url}`,
    '',
    '## 内容描述',
    '',
    item.body?.trim() || '_(无正文描述)_'
  ]

  if (comments.length > 0) {
    lines.push('', `## 讨论评论 (${comments.length})`, '')
    for (const comment of comments) {
      if (!comment.body?.trim()) continue
      const who = comment.user?.login ? `@${comment.user.login}` : '匿名'
      const when = comment.created_at ? ` · ${comment.created_at.slice(0, 10)}` : ''
      lines.push(`### ${who}${when}`, '', comment.body.trim(), '')
    }
  }

  return {
    key: parsed.key,
    title: item.title.slice(0, 200),
    url: item.html_url,
    status: item.state,
    statusCategory,
    type: isPr ? 'Pull Request' : 'Issue',
    priority: null,
    updatedAt: item.updated_at ? Date.parse(item.updated_at) || null : null,
    markdown: lines.join('\n').slice(0, 50_000)
  }
}
