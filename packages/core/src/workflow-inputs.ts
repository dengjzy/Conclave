import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Artifact, StepInputBinding, StepRun, WorkRun } from '@conclave/protocol'
import { Rejection } from './rejection'
import { currentSteps, readArtifact } from './run-records'

export type BoundInput = { key: string; name: string; artifact: Artifact }

export function resolveInputs(db: DatabaseSync, runId: string, bindings: readonly StepInputBinding[]): BoundInput[] {
  const result: BoundInput[] = []
  for (const binding of bindings) {
    const rows = db
      .prepare(
        `WITH producers AS (
      SELECT id,lane_key FROM step_runs s WHERE run_id=? AND step_key=? AND (? IS NULL OR lane_key=?)
      AND attempt=(SELECT MAX(attempt) FROM step_runs WHERE run_id=s.run_id AND step_key=s.step_key AND lane_key IS s.lane_key)
    ) SELECT a.id,a.kind,p.lane_key,a.output_name FROM artifacts a JOIN producers p ON p.id=a.step_run_id
      WHERE (? IS NULL OR output_name=?) AND revision=(SELECT MAX(revision) FROM artifacts
        WHERE step_run_id=a.step_run_id AND output_name=a.output_name)
      ORDER BY p.lane_key,a.output_name`
      )
      .all(
        runId,
        binding.fromStep,
        binding.fromLane ?? null,
        binding.fromLane ?? null,
        binding.outputName ?? null,
        binding.outputName ?? null
      )
    const candidates = rows.filter((row) => !binding.artifactKind || binding.artifactKind === row.kind)
    if (candidates.length > 1) throw new Rejection('ambiguous-step-input', binding.name)
    const row = candidates[0]
    if (!row) {
      if (binding.required) throw new Rejection('missing-step-input', binding.name)
      continue
    }
    const artifact = readArtifact(db, String(row.id))
    if (result.some((input) => input.name === binding.name)) throw new Rejection('ambiguous-step-input', binding.name)
    result.push({
      name: binding.name,
      artifact,
      key: `${binding.fromStep}:${row.lane_key ?? '_'}:${artifact.outputName}`
    })
  }
  return result
}

export function pinDigests(inputs: BoundInput[]): Record<string, string> {
  return Object.fromEntries(
    inputs.map(({ key, artifact }) => {
      if (!artifact.digest) throw new Rejection('missing-artifact-digest', key)
      return [key, artifact.digest]
    })
  )
}

export function protectedInputs(db: DatabaseSync, run: WorkRun, gates: string[], inputs: BoundInput[]): Set<string> {
  const pinned = new Set<string>()
  const steps = currentSteps(db, run.id)
  for (const key of gates) {
    const gate = steps.find((s) => s.stepKey === key)
    if (gate?.status !== 'succeeded') throw new Rejection('gate-not-approved', key)
    const definition = run.workflowSnapshot.steps.find((s) => s.key === key)
    if (definition?.kind !== 'gate') throw new Rejection('gate-not-approved', key)
    const current = pinDigests(resolveInputs(db, run.id, definition.gate.pinInputs))
    if (
      Object.keys(current).length !== Object.keys(gate.approvedGateDigests).length ||
      Object.entries(current).some(([pin, digest]) => gate.approvedGateDigests[pin] !== digest)
    )
      throw new Rejection('unpinned-protected-input', key)
    for (const [pin, digest] of Object.entries(gate.approvedGateDigests)) {
      const matches = inputs.filter((input) => input.key === pin)
      if (!matches.length || !matches.every((input) => input.artifact.digest === digest))
        throw new Rejection('unpinned-protected-input', pin)
      matches.forEach((input) => pinned.add(input.name))
    }
  }
  return pinned
}

export type ReceiptOutput = Pick<Artifact, 'outputName' | 'kind' | 'uriOrPath' | 'title' | 'digest'>

export function registerOutput(
  db: DatabaseSync,
  run: WorkRun,
  step: StepRun,
  output: ReceiptOutput,
  revision = 1,
  nodeId = step.hostNodeId
): Artifact {
  const latest = db
    .prepare('SELECT id, kind FROM artifacts WHERE step_run_id=? AND output_name=? ORDER BY revision DESC LIMIT 1')
    .get(step.id, output.outputName)
  if (latest && latest.kind !== output.kind) throw new Rejection('artifact-output-kind-mismatch', output.outputName)
  const existing = db
    .prepare('SELECT id,digest FROM artifacts WHERE step_run_id=? AND output_name=? AND revision=?')
    .get(step.id, output.outputName, revision)
  if (existing) {
    if (existing.digest !== output.digest) throw new Rejection('artifact-output-conflict', output.outputName)
    return readArtifact(db, String(existing.id))
  }
  const id = randomUUID()
  db.prepare(
    `INSERT INTO artifacts (id,space_id,matter_id,run_id,step_run_id,node_id,output_name,revision,kind,title,uri_or_path,digest,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    run.spaceId,
    run.matterId,
    run.id,
    step.id,
    nodeId,
    output.outputName,
    revision,
    output.kind,
    output.title,
    output.uriOrPath,
    output.digest,
    Date.now()
  )
  return readArtifact(db, id)
}

type DispatchInputs = ReadonlyMap<string, string>
const inputToken = /\{\{inputs\.([a-z][a-zA-Z0-9_]*)\.uriOrPath\}\}/g

export function renderInputText(text: string, paths: DispatchInputs, used: Set<string>): string {
  return text.replace(inputToken, (_, name: string) => {
    const path = paths.get(name)
    if (!path) throw new Rejection('missing-step-input', name)
    used.add(name)
    return path
  })
}

export function validateProtectedInstruction(text: string) {
  const literal = text.replace(inputToken, '')
  // Paths in free-text instructions may be quoted or embedded in a command argument.
  if (
    /(?:^|[\s="'(:])(?:[/~\\]|\.{1,2}[/\\]|[a-z]:[/\\])|\b[^\s]*[\/\\][^\s]*|\b[\w-]+\.(?:bin|img|rom|hex|elf|tgz|zip|json|txt|log|tar|fw)\b/i.test(
      literal
    )
  )
    throw new Rejection('unpinned-protected-input')
}

export function renderParameters(
  params: Record<string, unknown>,
  paths: DispatchInputs,
  protectedOperation: boolean,
  used: Set<string>
): Record<string, unknown> {
  function render(value: unknown, key: string): unknown {
    if (typeof value === 'string') {
      // Selector tokens carry no file path. Opaque string fields must use a bound artifact.
      const selector = ['action', 'mode', 'format', 'state'].includes(key) && /^[a-z][a-z0-9_-]*$/i.test(value)
      if (protectedOperation && !selector && !/^\{\{inputs\.[a-z][a-zA-Z0-9_]*\.uriOrPath\}\}$/.test(value))
        throw new Rejection('unpinned-protected-input')
      return renderInputText(value, paths, used)
    }
    if (Array.isArray(value)) return value.map((entry) => render(entry, key))
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, render(v, k)]))
    return value
  }
  return Object.fromEntries(Object.entries(params).map(([k, v]) => [k, render(v, k)]))
}
