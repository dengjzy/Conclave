import { execFile } from 'node:child_process'
import { AudioWavBase64, type TranscriptSegment } from '@conclave/protocol'

export function validateWav(audioBase64: string): Buffer {
  if (!AudioWavBase64.safeParse(audioBase64).success) throw new Error('Expected a base64 WAV file of at most 2 MiB')
  const wav = Buffer.from(audioBase64, 'base64')
  const riffSize = wav.readUInt32LE(4)
  // Recorders writing to a pipe may leave the RIFF and final data chunk lengths unknown.
  const end = riffSize === 0xffffffff ? wav.length : riffSize + 8
  if (end > wav.length) throw new Error('Truncated WAV file')
  let hasFormat = false
  let hasAudio = false
  for (let offset = 12; offset + 8 <= end;) {
    const tag = wav.toString('ascii', offset, offset + 4)
    const declaredSize = wav.readUInt32LE(offset + 4)
    const start = offset + 8
    const size = tag === 'data' && declaredSize === 0xffffffff ? end - start : declaredSize
    if (start + size > end) throw new Error('Truncated WAV chunk')
    if (tag === 'fmt ' && size >= 16) {
      hasFormat = wav.readUInt16LE(start) > 0 && wav.readUInt16LE(start + 2) > 0 &&
        wav.readUInt32LE(start + 4) > 0 && wav.readUInt16LE(start + 12) > 0
    }
    if (tag === 'data' && size > 0 && hasFormat) hasAudio = true
    offset = start + size + size % 2
  }
  if (!hasFormat || !hasAudio) throw new Error('WAV needs a format header followed by nonempty audio data')
  return wav
}

const metadataFilter = [
  'aformat=sample_fmts=s16:sample_rates=16000:channel_layouts=mono',
  // PocketSphinx emits an utterance on the first quiet frames after speech, including at EOF.
  'apad=pad_dur=1.5', 'asetnsamples=n=320', 'silencedetect=n=-45dB:d=0.25',
  'asr', 'ametadata=mode=print:file=-'
].join(',')

export function transcriptFromMetadata(output: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = []
  let frameMs = 0
  let startMs = 0
  let quietSince: number | null = null
  for (const line of output.split(/\r?\n/)) {
    const frame = /\bpts_time:([\d.e+-]+)/.exec(line)
    if (frame?.[1]) frameMs = Math.round(Number(frame[1]) * 1000)
    if (line.startsWith('lavfi.silence_start=')) {
      quietSince = Math.round(Number(line.slice('lavfi.silence_start='.length)) * 1000)
    } else if (line.startsWith('lavfi.silence_end=')) {
      if (quietSince !== null && quietSince <= startMs) {
        startMs = Math.round(Number(line.slice('lavfi.silence_end='.length)) * 1000)
      }
      quietSince = null
    } else if (line.startsWith('lavfi.asr.text=')) {
      const text = line.slice('lavfi.asr.text='.length).trim()
      const endMs = Math.max(startMs, quietSince ?? frameMs)
      if (text) segments.push({ startMs, endMs, text })
      startMs = endMs
    }
  }
  return segments
}

export async function transcribeSpeech(wav: Buffer, signal: AbortSignal): Promise<TranscriptSegment[]> {
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile('ffmpeg', [
      '-hide_banner', '-v', 'error', '-nostdin', '-protocol_whitelist', 'pipe',
      '-f', 'wav', '-i', 'pipe:0', '-map', '0:a:0', '-af', metadataFilter, '-f', 'null', '-'
    ], { signal, timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (!error) resolve(stdout)
      else if (error.code === 'ENOENT') reject(new Error('Install FFmpeg with the PocketSphinx asr filter and English model'))
      else if (error.killed) reject(new Error('Speech recognition stopped before it finished'))
      else reject(new Error(stderr.trim().slice(-600) || 'FFmpeg could not transcribe this WAV'))
    })
    // FFmpeg can reject the input and close its pipe before Node finishes writing.
    child.stdin?.on('error', () => {})
    child.stdin?.end(wav)
  })
  const segments = transcriptFromMetadata(output)
  if (!segments.length) throw new Error('No English speech recognized in the recording')
  return segments
}
