import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

export async function verifyKnowledge({ api, box, fixture, out, rpc, until, restart }) {
  await rpc.call('system.setChatSettings', { maxConcurrentAgents: 40, agentConcurrency: { claude: 40 } })
  const repo = join(box.sampleRepo, 'vault-sample')
  await mkdir(repo)
  const git = (...args) => exec('git', ['-C', repo, ...args]).then(result => result.stdout.trim())
  await git('init', '-b', 'main')
  await git('-c', 'user.name=Sandbox', '-c', 'user.email=sandbox@example.test', 'commit', '--allow-empty', '-m', 'baseline')
  const { project } = await api('projects', { name: 'Vault sample', projectDir: repo })
  const vaultPath = 'projects/' + project.id + '/vault'
  const getVault = () => api(vaultPath)
  const reply = (text, used) => writeFile(fixture, JSON.stringify({ text, assistantUsage: { input_tokens: used, cache_read_input_tokens: 0 } }))
  const runs = async id => (await api('tasks/' + id + '/runs')).runs
  const reviewed = id => until('accepted turn ' + id, async () => (await api('tasks')).tasks.find(t => t.id === id && t.status === 'in_review'))
  const task = async title => {
    const { task } = await api('tasks', { title, projectDir: repo, nodeId: 'local', agent: 'claude', useWorktree: true })
    assert.equal(task.project_id, project.id)
    return task
  }
  const complete = async (id, line) => until('completed run ' + line, async () => (await runs(id)).find(run => run.line_id === line && run.status === 'completed'))
  const trigger = (id, action, input = {}) => api('tasks/' + id + '/' + action, input)
  const settings = (await api('fresh-resume/settings')).settings
  assert.equal(settings.autoFreshResume, false)
  assert.equal(settings.thresholdTokens, 512000)
  const first = await task('Primary colour')
  const question = 'Which colour should primary actions use?'
  const requestId = 'phase4-colour'
  await writeFile(fixture, JSON.stringify({ text: 'Use green for primary actions.', assistantUsage: { input_tokens: 520123 }, waitForRequest: requestId,
    frames: [{ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: requestId,
      input: { questions: [{ question, header: 'Colour', multiSelect: false, options: [{ label: 'Green', description: 'Primary' }, { label: 'Amber', description: 'Warning' }] }] } } }] }))
  const { lineId } = await trigger(first.id, 'dispatch')
  const event = await until('question', async () => (await api('inbox')).events.find(item => item.kind === 'needs_question' && item.task_id === first.id))
  const q = JSON.parse(event.payload_json).request.questions[0]
  await api('inbox/' + event.id + '/respond', { decision: 'allow', answers: { [q.id]: ['Green'] } })
  await until('recorded decision', async () => (await getVault()).files.find(f => f.path === 'lines/' + first.id + '.md' && f.content.includes(question + ' — Green') && f.content.includes('Decided by you')))
  await reply('Use green for primary actions.', 520123)
  await reviewed(first.id)
  await trigger(first.id, 'feedback', { note: 'Document this decision.' })
  await until('same Line completed feedback', async () => {
    const run = (await runs(first.id))[0]
    return run.status === 'completed' && JSON.parse(run.usage_json).turns >= 2
  })
  assert.equal((await runs(first.id)).length, 1)
  await reply('Carried the project context into the new Line.', 1500)
  const { lineId: manual } = await trigger(first.id, 'fresh-resume', { note: 'Continue the colour decision.' })
  assert.notEqual(manual, lineId)
  const newLine = await rpc.call('conversations.get', { id: manual })
  const previous = await rpc.call('conversations.get', { id: lineId })
  assert.equal(newLine.workspacePath, previous.workspacePath)
  assert.notEqual(newLine.workspacePath, repo)
  const mountedVault = (await getVault()).root
  assert.ok(newLine.referencePaths.includes(mountedVault))
  assert.ok(previous.referencePaths.includes(mountedVault))
  const initial = newLine.initialMessage.text
  for (const content of ['MEMORY.md', 'understanding.md', 'Line index:']) assert.ok(initial.includes(content))
  await complete(first.id, manual)
  await trigger(first.id, 'approve')
  await reply('Green is the project primary colour.', 1300)
  await trigger(first.id, 'distill', { topic: 'general' })
  await until('first distillation', async () => (await getVault()).files.find(f => f.path === 'topics/general.md' && f.content.includes('Green is')))
  await api(vaultPath, { autoDistill: true }, 'PATCH')
  const second = await task('Warning colour')
  await reply('Warn with amber.', 513123)
  const { lineId: beforeSwitch } = await trigger(second.id, 'dispatch')
  await reviewed(second.id)
  await api('fresh-resume/settings', { autoFreshResume: true }, 'PATCH')
  await reply('Amber is the project warning colour.', 3000)
  await trigger(second.id, 'send-fixes', { note: 'Record the warning colour.' })
  const switched = await until('automatic fresh Line', async () => (await runs(second.id)).find(r => r.line_id !== beforeSwitch && r.status === 'completed' && r.saved_tokens_est != null))
  assert.equal(switched.saved_tokens_est, 510123)
  await trigger(second.id, 'approve')
  await until('automatic distill', async () => (await getVault()).files.find(f => f.path === 'topics/general.md' && f.content.includes('Amber')))
  const accumulated = (await getVault()).files.find(f => f.path === 'topics/general.md').content
  assert.ok(accumulated.includes('Green is') && accumulated.includes('Amber'))
  await trigger(first.id, 'archive')
  await api('runs/' + switched.id + '/rating', { rating: 4 }, 'PUT')
  if (restart) await restart()
  const vault = await getVault()
  assert.ok(vault.files.find(f => f.path === 'archive/lines/' + first.id + '.md'))
  assert.equal(await git('status', '--porcelain=v1', '--untracked-files=all'), '')
  assert.ok(vault.root.startsWith(join(box.scratchDir, 'vaults') + '/'))
  assert.equal((await readFile(join(vault.root, 'MEMORY.md'), 'utf8')).trim(), '# Memory')
  await api(vaultPath, { autoDistill: false }, 'PATCH')
  const parent = await task('Context continuity graph')
  const child = async (title, stage) => (await api('tasks', { title, parentId: parent.id, agent: 'claude', status: 'todo', stage })).task
  const upstream = await child('Context plan', 1)
  const downstream = await child('Context implementation', 2)
  await reply('Plan the same topic.', 500)
  await trigger(upstream.id, 'release')
  await reviewed(upstream.id)
  await trigger(upstream.id, 'approve')
  await reply('Check the implementation against the plan.', 513000)
  await trigger(downstream.id, 'release')
  await reviewed(downstream.id)
  const [original] = await runs(downstream.id)
  await reply('Rechecked the implementation.', 2000)
  await trigger(downstream.id, 'rework', { note: 'Recheck the plan.' })
  const reworked = await until('fresh rework at a stage boundary', async () => (await runs(downstream.id)).find(run => run.saved_tokens_est === 511000))
  assert.equal((await runs(upstream.id)).length, 1)
  assert.equal(reworked.workspace_path, original.workspace_path)
  const resumed = await rpc.call('conversations.get', { id: reworked.line_id })
  assert.ok(resumed.referencePaths.includes(mountedVault))
  assert.ok(resumed.referencePaths.some(path => path.endsWith('.md')))
  assert.ok(resumed.initialMessage.text.includes('Recheck the plan.'))
  assert.ok(resumed.initialMessage.text.includes('Upstream: Context plan'))
  assert.equal(await git('status', '--porcelain=v1', '--untracked-files=all'), '')
  const stats = await api('stats')
  const group = stats.groups.find(group => group.role === 'implement' && group.agent === 'claude' && group.averageRating === 4)
  assert.ok(group && group.savedTokensEst >= 510123)
  const evidence = { reworkedLine: reworked.line_id, reworkSaved: reworked.saved_tokens_est, reworkReferences: resumed.referencePaths, projectId: project.id, cleanRepository: repo, gitStatus: '', vaultRoot: vault.root,
    files: vault.files.map(f => f.path), freshWorkspace: newLine.workspacePath, referencePaths: newLine.referencePaths, manualLine: manual, previousLine: beforeSwitch, switched, stats: group }
  await writeFile(join(out, 'knowledge-result.json'), JSON.stringify(evidence, null, 2))
  return evidence
}
