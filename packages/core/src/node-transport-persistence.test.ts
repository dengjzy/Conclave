import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CapabilityNode } from './capability-node'
import { createCapabilityNodeServer } from './capability-node-http'
import { transcriptFromMetadata, validateWav } from './speech-transcriber'

let directory: string
let node: CapabilityNode | undefined

beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(), 'conclave-capability-node-')) })
afterEach(() => {
  node?.close()
  rmSync(directory, { recursive: true, force: true })
})

function recording(sample = 0): Buffer {
  const wav = Buffer.alloc(46)
  wav.write('RIFF')
  wav.writeUInt32LE(38, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(2, 40)
  wav.writeInt16LE(sample, 44)
  return wav
}

it('rejects truncated or empty WAV data before invoking the recognizer', async () => {
  const recognizer = vi.fn(async () => [])
  node = new CapabilityNode(directory, recognizer)
  const wav = recording()
  wav.writeUInt32LE(12, 40)
  await expect(node.submit(randomUUID(), wav.toString('base64'))).rejects.toMatchObject({ statusCode: 400 })
  expect(recognizer).not.toHaveBeenCalled()
  wav.writeUInt32LE(0, 40)
  expect(() => validateWav(wav.toString('base64'))).toThrow('nonempty')
  wav.writeUInt32LE(0xffffffff, 4)
  wav.writeUInt32LE(0xffffffff, 40)
  expect(validateWav(wav.toString('base64'))).toEqual(wav)
})

it('anchors phrases at audible boundaries, including pauses within an utterance', () => {
  const output = [
    'frame:12 pts_time:0.24', 'lavfi.silence_start=0',
    'frame:36 pts_time:0.72', 'lavfi.silence_end=0.726187',
    'frame:90 pts_time:1.80', 'lavfi.silence_start=1.55',
    'frame:91 pts_time:1.82', 'lavfi.silence_end=1.82',
    'frame:188 pts_time:3.76', 'lavfi.silence_start=3.51556',
    'frame:196 pts_time:3.92', 'lavfi.asr.text=one two three',
    'frame:213 pts_time:4.26', 'lavfi.silence_end=4.263',
    'frame:300 pts_time:6.0', 'lavfi.asr.text=four five'
  ].join('\n')
  expect(transcriptFromMetadata(output)).toEqual([
    { startMs: 726, endMs: 3516, text: 'one two three' },
    { startMs: 4263, endMs: 6000, text: 'four five' }
  ])
})

it('accepts authenticated runs once over HTTP and keeps the completed result after restart', async () => {
  const segments = [{ startMs: 100, endMs: 740, text: 'hello' }]
  const transcribe = vi.fn(async () => segments)
  node = new CapabilityNode(directory, transcribe)
  const server = createCapabilityNodeServer(node, 'test-token')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected TCP listener')
  const id = randomUUID()
  const url = `http://127.0.0.1:${address.port}/runs/${id}`
  const headers = { authorization: 'Bearer test-token', 'content-type': 'application/json' }
  const put = (audio: Buffer, capability = 'audio.transcribe.v1') =>
    fetch(url, { method: 'PUT', headers, body: JSON.stringify({ capability, audioBase64: audio.toString('base64') }) })
  try {
    const wrong = await fetch(url, { headers: { authorization: 'Bearer wrong-token' } })
    expect(wrong.status).toBe(401)
    expect((await put(recording(), 'audio.transcribe.v2')).status).toBe(400)
    const unversioned = await fetch(url, { method: 'PUT', headers, body: JSON.stringify({ audioBase64: recording().toString('base64') }) })
    expect(unversioned.status).toBe(400)
    expect((await fetch(url, { headers })).status).toBe(404)
    expect(transcribe).not.toHaveBeenCalled()
    const sends = await Promise.all([put(recording()), put(recording())])
    expect(sends.map((response) => response.status).sort()).toEqual([200, 202])
    expect(transcribe).toHaveBeenCalledTimes(1)
    expect((await put(recording(42))).status).toBe(409)
    expect(await (await fetch(url, { headers })).json()).toEqual({ status: 'succeeded', segments })
    const oversized = await fetch(url, { method: 'PUT', headers, body: 'x'.repeat(3 * 1024 * 1024) })
    expect(oversized.status).toBe(413)
    expect((await fetch(url, { method: 'PUT', headers, body: '{}' })).status).toBe(400)
  } finally {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
  node.close()
  node = new CapabilityNode(directory, transcribe)
  expect(await node.submit(id, recording().toString('base64'))).toEqual({ status: 'succeeded', segments })
  expect(transcribe).toHaveBeenCalledTimes(1)
})

it('pins a running job to one executor and records interruptions', async () => {
  const transcribe = vi.fn((_audio: Buffer, signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  }))
  node = new CapabilityNode(directory, transcribe)
  const id = randomUUID()
  const wav = recording().toString('base64')
  expect(await node.submit(id, wav)).toEqual({ status: 'running' })
  expect(await node.submit(id, wav)).toEqual({ status: 'running' })
  expect(transcribe).toHaveBeenCalledTimes(1)
  expect(() => new CapabilityNode(directory)).toThrow()
  node.close()
  node = new CapabilityNode(directory, transcribe)
  expect(await node.get(id)).toMatchObject({ status: 'failed', error: expect.stringContaining('interrupted') })
  expect(await node.submit(id, wav)).toMatchObject({ status: 'failed' })
  expect(transcribe).toHaveBeenCalledTimes(1)
})
