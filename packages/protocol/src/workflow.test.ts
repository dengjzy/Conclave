import { describe, expect, it } from 'vitest'
import { WorkflowDefinition } from './workflow'

const lane = (key: string) => ({ key, title: key, agent: {} })
const input = { name: 'fw', fromStep: 'build', fromLane: 'dev', outputName: 'fw_image', artifactKind: 'file' }
const build = { kind: 'parallel', key: 'build', title: 'Build', lanes: [lane('dev'), lane('qa')] }
const gate = {
  kind: 'gate',
  key: 'approve',
  title: 'Approve',
  gate: { prompt: 'Approve the image?', pinInputs: [input] }
}
const flash = {
  kind: 'exec',
  key: 'flash',
  title: 'Flash',
  exec: { capabilityId: 'flash', inputs: [input], requiresGates: ['approve'] }
}
const workflow = (steps: unknown[]) => WorkflowDefinition.safeParse({ id: 'firmware', name: 'Firmware', steps })
describe('Phase A workflow contract', () => {
  it('binds the gate to the earlier lane, output name and artifact kind', () => {
    expect(workflow([build, gate, flash]).success).toBe(true)
    for (const binding of [
      [],
      [{ ...input, fromLane: 'qa' }],
      [{ ...input, outputName: 'log' }],
      [{ ...input, artifactKind: 'report' }]
    ]) {
      expect(workflow([build, gate, { ...flash, exec: { ...flash.exec, inputs: binding } }]).success).toBe(false)
    }
    expect(
      workflow([build, { ...gate, gate: { ...gate.gate, pinInputs: [{ ...input, fromLane: 'absent' }] } }]).success
    ).toBe(false)
    expect(workflow([flash, gate, build]).success).toBe(false)
  })

  it('permits a bounded rollback and rejects a forward jump across approval', () => {
    expect(workflow([build, gate, { ...flash, onFailStep: 'build', maxRetries: 2 }]).success).toBe(true)
    expect(workflow([build, gate, { ...flash, onFailStep: 'build' }]).success).toBe(false)
    expect(workflow([{ ...build, onFailStep: 'flash', maxRetries: 1 }, gate, flash]).success).toBe(false)
  })
})
