import { describe, expect, it } from 'vitest'
import { AudioWavBase64, MAX_WORKBENCH_AUDIO_BYTES, NodeRunResult } from './capability-run'
import { WorkbenchContribution } from './workbench'
import { PluginManifest } from './plugin'

function recording(bytes: number): string {
  const data = Buffer.alloc(bytes)
  data.write('RIFF')
  data.writeUInt32LE(bytes - 8, 4)
  data.write('WAVE', 8)
  return data.toString('base64')
}

describe('workbench capability contracts', () => {
  it('accepts existing templates and rejects ambiguous actions', () => {
    const template = { templateId: 'research', name: 'Research' }
    expect(WorkbenchContribution.parse(template).capabilityActions).toBeUndefined()
    const action = { id: 'notes', title: 'Transcribe', capability: 'audio.transcribe.v1' }
    expect(WorkbenchContribution.parse({ ...template, capabilityActions: [action] }).capabilityActions).toEqual([action])
    expect(WorkbenchContribution.safeParse({ ...template, capabilityActions: [action, action] }).success).toBe(false)
  })

  it('validates independent extensions and hybrids through the public manifest contract', () => {
    const manifest = { id: 'studio.transcription', version: '1.0.0', engines: { conclave: '*' } }
    const workflow = { id: 'notes', name: 'Prepare notes', promptTemplate: '{{title}}' }
    const action = { id: 'recording', title: 'Transcribe', capability: 'audio.transcribe.v1' }
    const extension = { name: 'Notes', workflows: [workflow], capabilityActions: [action] }
    const parse = (contributes: unknown) => PluginManifest.safeParse({ ...manifest, contributes }).success
    expect(parse({ workbenchExtension: extension })).toBe(true)
    const workbench = { templateId: 'studio', name: 'Studio', presentation: { home: 'editorial', itemsView: 'list' } }
    expect(parse({ workbench, workbenchExtension: extension })).toBe(true)
    expect(parse({ workbench: { ...workbench, presentation: { itemsView: 'unknown' } } })).toBe(false)
    expect(parse({ workbenchExtension: { name: 'Empty' } })).toBe(false)
    expect(parse({ workbenchExtension: { ...extension, capabilityActions: [{ ...action, id: workflow.id }] } })).toBe(false)
  })

  it('checks the WAV signature and decoded byte limit before dispatch', () => {
    expect(AudioWavBase64.safeParse(recording(MAX_WORKBENCH_AUDIO_BYTES)).success).toBe(true)
    expect(AudioWavBase64.safeParse(recording(MAX_WORKBENCH_AUDIO_BYTES + 1)).success).toBe(false)
    expect(AudioWavBase64.safeParse(Buffer.alloc(120).toString('base64')).success).toBe(false)
    expect(AudioWavBase64.safeParse('A'.repeat(57) + '===').success).toBe(false)
  })

  it('validates the transcript and time ordering returned by a node', () => {
    const first = { startMs: 100, endMs: 900, text: 'one' }
    const second = { startMs: 1100, endMs: 1800, text: 'two' }
    const result = { status: 'succeeded', segments: [first, second] }
    expect(NodeRunResult.parse(result)).toEqual(result)
    expect(NodeRunResult.safeParse({ ...result, segments: [second, first] }).success).toBe(false)
    expect(NodeRunResult.safeParse({ ...result, segments: [{ ...first, endMs: 20 }] }).success).toBe(false)
    expect(NodeRunResult.safeParse({ status: 'failed' }).success).toBe(false)
  })
})
