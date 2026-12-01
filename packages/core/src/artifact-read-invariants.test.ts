import { createHash, randomUUID } from 'node:crypto'
import { Artifact, StepInputBinding, WorkflowDefinition } from '@conclave/protocol'
import { CoreDatabase } from './core-database'
import { readArtifact, readStepRun, readWorkRun } from './run-records'
import { pinDigests, registerOutput, resolveInputs } from './workflow-inputs'
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readAuthorizedFile } from './artifact-file'

let root: string
let project: string
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'conclave-artifacts-'))
  project = path.join(root, 'project')
  await mkdir(project)
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('preserves bytes and authorizes repeated reads through every declared root', async () => {
  for (let i = 0; i < 60; i++) {
    const name = 'report ' + i
    const bytes = Buffer.from([0, i, 255, 13, 10])
    await writeFile(path.join(project, name), bytes)
    expect(await readAuthorizedFile(name, [project])).toEqual(bytes)
    expect(await readAuthorizedFile(path.join(project, name), [root, project])).toEqual(bytes)
    expect(await readAuthorizedFile(path.join('project', name), [root])).toEqual(bytes)
  }
})

it('keeps sibling and external symlink targets outside every authorized root', async () => {
  const outside = path.join(root, 'project-backup')
  await mkdir(outside)
  for (let i = 0; i < 50; i++) {
    const name = 'report ' + i
    const file = path.join(outside, name)
    await writeFile(file, 'private')
    await symlink(file, path.join(project, name), 'file')
    await expect(readAuthorizedFile(name, [project])).rejects.toMatchObject({ reason: 'artifact-outside-workspace' })
    await expect(readAuthorizedFile(file, [project])).rejects.toMatchObject({ reason: 'artifact-outside-workspace' })
    await expect(readAuthorizedFile(path.relative(project, file), [project])).rejects.toMatchObject({
      reason: 'artifact-outside-workspace'
    })
    expect(await readAuthorizedFile(file, [outside])).toEqual(Buffer.from('private'))
  }
})

it('pins the newest receipt per output, producer attempt and parallel lane while keeping all prior revisions readable', () => {
  const store = new CoreDatabase(':memory:')
  const db = store.database()
  const kinds = Artifact.shape.kind.options
  const runId = randomUUID()
  const workflow = WorkflowDefinition.parse({
    id: 'package',
    name: 'Package',
    steps: [
      { kind: 'exec', key: 'build', title: 'Build', exec: { command: ['build'] } },
      {
        kind: 'parallel',
        key: 'pack',
        title: 'Package',
        lanes: [
          { key: 'dev', title: 'Development', agent: {} },
          { key: 'release', title: 'Release', agent: {} }
        ]
      }
    ]
  })
  const producers = [
    { key: 'build', lane: null },
    { key: 'pack', lane: 'dev' },
    { key: 'pack', lane: 'release' }
  ]
  db.prepare(
    `INSERT INTO work_runs(id,space_id,workflow_id,request_id,status,data_json,created_at,updated_at)
    VALUES (?,'default','package','pack-inputs','running',?,1,2)`
  ).run(runId, JSON.stringify({ workflowSnapshot: workflow }))
  const run = readWorkRun(db, runId)
  try {
    for (const producer of producers) {
      for (const attempt of [1, 2, 3]) {
        const stepId = randomUUID()
        db.prepare(
          `INSERT INTO step_runs(id,run_id,space_id,step_key,lane_key,attempt,status,host_node_id)
          VALUES (?,?,'default',?,?,?,'succeeded','local')`
        ).run(stepId, runId, producer.key, producer.lane, attempt)
        const step = readStepRun(db, stepId)
        for (const kind of kinds) {
          const outputName = 'out_' + kind
          const input = StepInputBinding.parse({
            name: 'output',
            fromStep: producer.key,
            fromLane: producer.lane ?? undefined,
            outputName,
            artifactKind: kind
          })
          const pin = [producer.key, producer.lane ?? '_', outputName].join(':')
          expect(resolveInputs(db, runId, [{ ...input, required: false }])).toEqual([])
          expect(() => resolveInputs(db, runId, [input])).toThrow('output')
          let previous: Artifact | undefined
          for (let revision = 1; revision <= 12; revision++) {
            const uri = [producer.key, producer.lane ?? 'single', attempt, outputName, revision].join('/')
            const digest = createHash('sha256').update(uri).digest('hex')
            const receipt = { outputName, kind, title: uri, uriOrPath: uri, digest }
            const artifact = registerOutput(db, run, step, receipt, revision)
            expect(artifact).toMatchObject({ ...receipt, revision, stepRunId: stepId, runId, nodeId: 'local' })
            expect(readArtifact(db, artifact.id)).toEqual(artifact)
            expect(registerOutput(db, run, step, receipt, revision)).toEqual(artifact)
            expect(() => registerOutput(db, run, step, { ...receipt, digest: digest + 'x' }, revision)).toThrow('out_')
            const different = kind === 'json' ? 'file' : 'json'
            expect(() => registerOutput(db, run, step, { ...receipt, kind: different }, revision + 1)).toThrow('out_')
            const bindings = resolveInputs(db, runId, [input])
            expect(bindings).toEqual([{ name: 'output', key: pin, artifact }])
            expect(pinDigests(bindings)).toEqual({ [pin]: digest })
            expect(resolveInputs(db, runId, [{ ...input, required: false, artifactKind: different }])).toEqual([])
            expect(() => resolveInputs(db, runId, [input, input])).toThrow('output')
            if (previous) {
              expect(artifact.id).not.toBe(previous.id)
              expect(readArtifact(db, previous.id)).toEqual(previous)
            }
            previous = artifact
          }
        }
      }
    }
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    store.close()
  }
}, 30000)
