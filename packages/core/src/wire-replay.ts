import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { WireDirection } from '@conclave/protocol'
import { writePrivateJson, type DaemonMethod, type DaemonParams, type DaemonResult } from '@conclave/protocol/node'
import { PI_CONFIG_ENV } from './agents/pi/pi-extension'
import { fakeChatDaemon } from './fake-chat-agent'

const WireLine = z.object({
  at: z.number(),
  dir: WireDirection,
  text: z.string()
})

const JsonObject = z.record(z.string(), z.unknown())

export type ReplayStep = {
  expected: Record<string, unknown>
  responses: Array<Record<string, unknown>>
}

export type ParsedReplayFixture = {
  prelude: Array<Record<string, unknown>>
  steps: ReplayStep[]
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JsonObject.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function parseWireReplayFixture(filePath: string): ParsedReplayFixture {
  const raw = readFileSync(filePath, 'utf8')
  const prelude: Array<Record<string, unknown>> = []
  const steps: ReplayStep[] = []
  let current: ReplayStep | null = null

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    const entry = WireLine.parse(JSON.parse(line))
    const frame = parseJsonObject(entry.text)
    if (!frame) continue
    if (entry.dir === 'stdin') {
      current = { expected: frame, responses: [] }
      steps.push(current)
    } else if (entry.dir === 'stdout') {
      if (current) current.responses.push(frame)
      else prelude.push(frame)
    }
  }

  return { prelude, steps }
}

function matchOutbound(expected: Record<string, unknown>, outbound: Record<string, unknown>): boolean {
  if (typeof expected.method === 'string' || typeof outbound.method === 'string') {
    return expected.method === outbound.method
  }
  if (typeof expected.type === 'string' || typeof outbound.type === 'string') {
    return expected.type === outbound.type
  }
  return false
}

function rewriteFrameIds(
  frame: Record<string, unknown>,
  recordedId: unknown,
  liveId: unknown,
  sessionMap: Map<string, string>
): Record<string, unknown> {
  const cloned = JsonObject.parse(JSON.parse(JSON.stringify(frame)))
  if (recordedId !== undefined && liveId !== undefined && cloned.id === recordedId) {
    cloned.id = liveId
  }
  if (sessionMap.size > 0 && typeof cloned.params === 'object' && cloned.params !== null) {
    const params = JsonObject.safeParse(cloned.params).data
    if (params && typeof params.sessionId === 'string' && sessionMap.has(params.sessionId)) {
      params.sessionId = sessionMap.get(params.sessionId)
      cloned.params = params
    }
  }
  return cloned
}

// Replays real recorded WireLog JSONL fixtures through fakeChatDaemon so ChatHost, drivers,
// ConversationService, and FlowService execute against authentic provider wire transcripts.
export function wireReplayDaemon(fixtures: readonly ParsedReplayFixture[]) {
  const fake = fakeChatDaemon()
  fake.answerInit = false
  const sessionCursors = new Map<string, { fixtureIndex: number; stepIndex: number; sessionMap: Map<string, string> }>()

  const originalRequest = fake.request
  let spawnCounter = 0

  fake.request = async <M extends DaemonMethod>(method: M, params: DaemonParams<M>): Promise<DaemonResult<M>> => {
    if (method === 'spawnPipe') {
      const spawnParams = z.custom<DaemonParams<'spawnPipe'>>().parse(params)
      const rawPiConfig = spawnParams.env?.[PI_CONFIG_ENV]
      if (rawPiConfig) {
        const piCfg = z.object({ servers: z.object({ conclave: z.object({ args: z.array(z.string()) }) }).optional() }).safeParse(JSON.parse(rawPiConfig))
        const args = piCfg.success ? piCfg.data.servers?.conclave?.args : undefined
        const idx = args ? args.indexOf('--ready-file') : -1
        if (args && idx >= 0 && args[idx + 1]) {
          await writePrivateJson(args[idx + 1]!, { ready: true })
        }
      }
      const spawned = await originalRequest('spawnPipe', spawnParams)
      const fixtureIndex = Math.min(spawnCounter, fixtures.length - 1)
      spawnCounter += 1
      const fixture = fixtures[fixtureIndex]
      const cursor = { fixtureIndex, stepIndex: 0, sessionMap: new Map<string, string>() }
      sessionCursors.set(spawned.sessionId, cursor)
      if (fixture && fixture.prelude.length > 0) {
        queueMicrotask(() => {
          for (const frame of fixture.prelude) {
            fake.emit(spawned.sessionId, frame)
          }
        })
      }
      return z.custom<DaemonResult<M>>().parse(spawned)
    }

    if (method === 'write') {
      const { sessionId, data } = z.object({ sessionId: z.string(), data: z.string() }).parse(params)
      const cursor = sessionCursors.get(sessionId)
      const fixture = cursor ? fixtures[cursor.fixtureIndex] : undefined
      for (const rawLine of data.split('\n').filter(Boolean)) {
        const parsed = parseJsonObject(rawLine)
        if (!parsed) continue
        fake.writes.push({ sessionId, frame: parsed })
        if (!cursor || !fixture) continue

        const nextStep = fixture.steps[cursor.stepIndex]
        if (nextStep && matchOutbound(nextStep.expected, parsed)) {
          cursor.stepIndex += 1
          const recordedId = nextStep.expected.id
          const liveId = parsed.id
          queueMicrotask(() => {
            for (const frame of nextStep.responses) {
              fake.emit(sessionId, rewriteFrameIds(frame, recordedId, liveId, cursor.sessionMap))
            }
          })
          continue
        }

        // Acknowledge optional runtime configuration updates (mode/thinking) that a live stage may
        // send between handshake and prompt without breaking deterministic step alignment.
        if (typeof parsed.method === 'string' && parsed.method.startsWith('session/set_')) {
          queueMicrotask(() => {
            fake.emit(sessionId, { jsonrpc: '2.0', id: parsed.id, result: {} })
          })
          continue
        }
        if (typeof parsed.type === 'string' && (parsed.type === 'set_model' || parsed.type === 'set_thinking_level')) {
          queueMicrotask(() => {
            fake.emit(sessionId, { type: 'response', id: parsed.id, command: parsed.type, success: true })
          })
        }
      }
      return z.custom<DaemonResult<M>>().parse({ ok: true })
    }

    return originalRequest(method, params)
  }

  return fake
}
