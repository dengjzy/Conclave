import { gitOrNull } from './git-changes'
import { Rejection } from './rejection'
import { execFileAsync } from './hidden-exec'


// A fetch stuck on the network or a credential prompt must not hold a task's start for long.
const FETCH_TIMEOUT_MS = 20_000
// After what origin/HEAD names, the usual names for origin's default branch, in this order.
const DEFAULT_BRANCHES = ['refs/remotes/origin/main', 'refs/remotes/origin/master']

async function commitOf(dir: string, ref: string): Promise<string | null> {
  return gitOrNull(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
}

// Origin's default branch by its full name, from what the repo already knows of origin.
export async function originDefault(dir: string): Promise<string | null> {
  const head = await gitOrNull(dir, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])
  for (const ref of [head, ...DEFAULT_BRANCHES]) {
    if (ref && (await commitOf(dir, ref))) return ref
  }
  return null
}

function shortName(ref: string): string {
  return ref.replace(/^refs\/(heads|remotes)\//, '')
}

// Brings one remote-tracking branch up to date, and nothing else: no tags, no other branches. The
// remote must be one the repo has, and `--` keeps git from reading it as an option.
async function fetched(dir: string, ref: string): Promise<boolean> {
  const [remote, ...rest] = shortName(ref).split('/')
  const branch = rest.join('/')
  const remotes = (await gitOrNull(dir, ['remote']))?.split('\n') ?? []
  if (!remote || !branch || !remotes.includes(remote)) return false
  try {
    await execFileAsync('git', ['-C', dir, 'fetch', '--no-tags', '--quiet', '--', remote, `+refs/heads/${branch}:${ref}`], {
      timeout: FETCH_TIMEOUT_MS,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    })
    return true
  } catch {
    return false
  }
}

// A remote selection uses its local tracking commit if the remote is unavailable.
export async function resolveStart(dir: string, ref: string): Promise<string> {
  const known = await commitOf(dir, ref)
  if (!known) throw new Rejection('start-not-found', `${shortName(ref)} is not a commit in ${dir}`)
  if (ref.startsWith('refs/remotes/') && await fetched(dir, ref)) return (await commitOf(dir, ref)) ?? known
  return known
}
