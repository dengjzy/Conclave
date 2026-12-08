import { homedir } from 'node:os'
import { sanitizeWireLogText, WireDirection, type AgentKind } from '@conclave/protocol'
import { z } from 'zod'
import { adapterOf } from './agents'
import type { ChatDriver } from './chat-driver'

const WireEntry = z.object({ at: z.number(), dir: WireDirection, text: z.string() })
const RecordedFrame = z.object({ at: z.number().optional(), dir: z.enum(['in', 'out']), frame: z.unknown(), ref: z.string().optional() })
const Fields = z.looseObject({})
const fieldsOf = (value: unknown) => Fields.safeParse(value).data
const nameOf = (value: unknown) => typeof value === 'string' && value.length ? value : null

function frameNames(frame: Record<string, unknown>): string[] {
  const params = fieldsOf(frame.params)
  const topic = fieldsOf(fieldsOf(params?.frame)?.payload)
  const deltas = Array.isArray(topic?.deltas) ? topic.deltas : []
  return [
    frame.type ?? frame.method ?? (frame.id !== undefined && ('result' in frame || 'error' in frame) ? 'response' : null),
    frame.subtype,
    fieldsOf(frame.event)?.type,
    fieldsOf(frame.assistantMessageEvent)?.type,
    fieldsOf(frame.request)?.subtype,
    fieldsOf(params?.update)?.sessionUpdate,
    fieldsOf(params?.item)?.type,
    topic?.kind,
    ...deltas.flatMap((delta: unknown) => {
      const entry = fieldsOf(delta)
      return [entry?.op, fieldsOf(entry?.row)?.kind]
    })
  ].flatMap((value) => {
    const name = nameOf(value)
    return name ? [name] : []
  })
}

export function inspectDriverFrames(agent: AgentKind, frames: readonly unknown[], cwd = process.cwd()): {
  agent: AgentKind
  totalFrames: number
  recognizedFrames: number
  unknownFrames: Array<{ index: number; summary: string }>
  errors: string[]
  observedTypes: string[]
} {
  let recognizedFrames = 0
  const unknownFrames: Array<{ index: number; summary: string }> = []
  const errors: string[] = []
  const observedTypes = new Set<string>()
  const report = () => ({ agent, totalFrames: frames.length, recognizedFrames, unknownFrames, errors, observedTypes: [...observedTypes] })
  const home = homedir()
  const clean = (text: string) => sanitizeWireLogText(text, home).replace(/[\r\n\t]/g, ' ').slice(0, 240)
  const errorText = (error: unknown) => error instanceof Error ? clean(error.message) : 'unknown driver error'
  let driver: ChatDriver
  try {
    driver = adapterOf(agent).createDriver('wire-drift', { cwd, extraDirs: [], resume: null })
  } catch (error) {
    errors.push(`Could not create driver: ${errorText(error)}`)
    return report()
  }

  for (const [index, entry] of frames.entries()) {
    try {
      let input = entry
      if (typeof entry === 'string') {
        try {
          input = JSON.parse(entry)
        } catch {
          unknownFrames.push({ index, summary: 'Non-JSON frame' })
          continue
        }
      }
      const fields = fieldsOf(input)
      const wrapped = fields && typeof fields.type !== 'string' && typeof fields.method !== 'string'
      const wire = wrapped ? WireEntry.safeParse(fields).data : undefined
      const recorded = wrapped && fields && 'frame' in fields ? RecordedFrame.safeParse(fields).data : undefined
      let frame: unknown = recorded ? recorded.frame : input
      let dir = recorded?.dir ?? 'in'
      if (wire) {
        // Process records in Wire Log are context for the frame sequence.
        if (wire.dir !== 'stdin' && wire.dir !== 'stdout') {
          recognizedFrames++
          continue
        }
        dir = wire.dir === 'stdin' ? 'out' : 'in'
        try {
          const parsed: unknown = JSON.parse(wire.text)
          frame = dir === 'out' && !fieldsOf(parsed) ? wire.text : parsed
        } catch {
          if (dir === 'in') {
            unknownFrames.push({ index, summary: 'Non-JSON stdout line' })
            continue
          }
          frame = wire.text
        }
      }
      const payload = fieldsOf(frame)
      if (!payload && dir === 'in') {
        unknownFrames.push({ index, summary: 'Expected a JSON object' })
        continue
      }
      const names = payload ? frameNames(payload).map(clean) : []
      for (const name of names) observedTypes.add(name)
      const at = wire?.at ?? recorded?.at ?? index
      let accepted: false | void
      if (dir === 'out') {
        // The user-message reference lives in the chat log, outside the raw wire capture.
        accepted = driver.apply({ dir, at, frame, ref: recorded?.ref ?? `wire:${index}` })
      } else {
        accepted = driver.apply({ dir, at, frame })
        driver.logged(frame, true)
      }
      if (accepted === false) unknownFrames.push({ index, summary: names.length ? names.join(' / ').slice(0, 240) : 'Unrecognized frame envelope' })
      else recognizedFrames++
      driver.takeMessages()
    } catch (error) {
      errors.push(`Frame ${index}: ${errorText(error)}`)
    }
  }
  return report()
}
