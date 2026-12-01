import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import app from '../../../package.json' with { type: 'json' }
import { PluginService } from './plugin-service'
import { SourceConfigStore } from './source-config'

function git(cwd: string, args: readonly string[]): void {
  execFileSync('git', ['-C', cwd, ...args], {
    stdio: 'ignore',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Plugin Author',
      GIT_AUTHOR_EMAIL: 'plugin@example.com',
      GIT_COMMITTER_NAME: 'Plugin Author',
      GIT_COMMITTER_EMAIL: 'plugin@example.com'
    }
  })
}

describe('Git repository workbench plugins', () => {
  let root: string
  let plugins: PluginService

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'conclave-plugin-git-'))
    const config = new SourceConfigStore(path.join(root, 'sources.json'))
    await config.load()
    plugins = new PluginService(path.join(root, 'plugins'), app.version, config)
    await plugins.load()
  })

  afterEach(async () => {
    await plugins.close()
    await rm(root, { recursive: true, force: true })
  })

  it('clones a workbench-only plugin from a Git repo, strips dev files, registers its template, and reloads updates', async () => {
    const repoDir = path.join(root, 'private-workbench-repo')
    await mkdir(path.join(repoDir, 'skills'), { recursive: true })
    await mkdir(path.join(repoDir, 'src'), { recursive: true })

    const makeManifest = (version: string, workflowName: string) => ({
      manifestVersion: 1,
      id: 'private.creator-workbench',
      name: 'Creator Studio Workbench',
      version,
      engines: { conclave: `>=0.1.0` },
      contributes: {
        sources: [],
        workbench: {
          templateId: 'creator.studio',
          name: '自媒体内容工作台',
          nameEn: 'Creator Studio',
          description: '选题池、链接拆解与多平台发布台账',
          defaultTarget: 'directory',
          fields: [
            { key: 'platform', label: '目标平台', type: 'select', options: [{ value: 'video', label: '短视频' }] }
          ],
          urlMatchers: [
            {
              id: 'github-inspiration',
              label: 'GitHub Trending Issue',
              pattern: '^https://github\\.com/[^/]+/[^/]+/issues/\\d+$',
              provider: 'github'
            }
          ],
          workflows: [
            {
              id: 'draft-outline',
              name: workflowName,
              promptTemplate: '请围绕 {{title}} 提炼三段式脚本大纲。',
              defaultMode: 'plan'
            }
          ],
          publishers: [{ id: 'video-channel', name: '视频号' }],
          skillPaths: ['skills/script-guide.md']
        }
      }
    })

    await writeFile(path.join(repoDir, 'manifest.json'), JSON.stringify(makeManifest('1.0.0', '生成脚本大纲'), null, 2))
    await writeFile(path.join(repoDir, 'skills/script-guide.md'), '# Script Guide\nKeep hooks under 5 seconds.\n')
    // Dev files that exist in real private plugin repos and must be ignored during staging:
    await writeFile(path.join(repoDir, 'src/authoring.ts'), 'export const devOnly = true\n')
    await writeFile(path.join(repoDir, 'tsconfig.json'), '{"compilerOptions":{}}\n')
    await writeFile(path.join(repoDir, '.gitignore'), 'node_modules\n')

    git(repoDir, ['init', '-b', 'main'])
    git(repoDir, ['add', '.'])
    git(repoDir, ['commit', '-m', 'feat: initial creator workbench'])

    const installed = await plugins.install({ kind: 'git', url: repoDir })
    expect(installed).toMatchObject({
      id: 'private.creator-workbench',
      version: '1.0.0',
      enabled: true,
      problem: null,
      origin: { kind: 'git', url: repoDir }
    })

    // Dev files and .git are stripped from the installed plugin directory.
    const installedDir = path.join(root, 'plugins/private.creator-workbench/1.0.0')
    expect(existsSync(path.join(installedDir, 'skills/script-guide.md'))).toBe(true)
    expect(existsSync(path.join(installedDir, 'src'))).toBe(false)
    expect(existsSync(path.join(installedDir, '.git'))).toBe(false)

    const template = plugins.list()[0]?.workbench
    expect(template?.templateId).toBe('creator.studio')
    expect(template?.workflows[0]?.name).toBe('生成脚本大纲')

    // Commit an in-place change to the private Git repo and reload without changing version or bumping version.
    await writeFile(path.join(repoDir, 'manifest.json'), JSON.stringify(makeManifest('1.0.0', '生成爆款分镜脚本'), null, 2))
    git(repoDir, ['add', 'manifest.json'])
    git(repoDir, ['commit', '-m', 'feat: refine workflow prompt'])

    const reloaded = await plugins.reload('private.creator-workbench')
    expect(reloaded.problem).toBeNull()
    expect(plugins.list()[0]?.workbench?.workflows[0]?.name).toBe('生成爆款分镜脚本')
  })
})
