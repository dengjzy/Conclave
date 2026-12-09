import { describe, expect, it } from 'vitest'
import { OutputBuffer } from './output-buffer'

describe('OutputBuffer', () => {
  it('appends and snapshots within limit', () => {
    const buf = new OutputBuffer(20)
    buf.append('hello ')
    buf.append('world')
    expect(buf.snapshot().buffer).toBe('hello world')
    expect(buf.endOffset).toBe(11)
  })

  it('drops older chunks when limit is exceeded', () => {
    const buf = new OutputBuffer(10)
    buf.append('12345678')
    buf.append('90abcdef')
    const snap = buf.snapshot()
    expect(snap.buffer.length).toBeLessThanOrEqual(10)
    expect(snap.buffer).toBe('7890abcdef')
  })

  it('avoids cutting in middle of surrogate pair', () => {
    const buf = new OutputBuffer(3)
    expect(buf.append('中👋')).toBe(0)
    expect(buf.append('ab')).toBe(3)
    expect(buf.snapshot()).toEqual({ buffer: 'ab', bufferStart: 3, endOffset: 5 })
  })

  it('truncates a UTF-8 tail without splitting Chinese or emoji across writes', () => {
    const buf = new OutputBuffer(5)
    expect(buf.append('头🙂')).toBe(0)
    expect(buf.append('中🚀尾')).toBe(3)
    expect(buf.snapshot()).toEqual({ buffer: '中🚀尾', bufferStart: 3, endOffset: 7 })
    expect(buf.append('界')).toBe(7)
    expect(buf.snapshot()).toEqual({ buffer: '中🚀尾界', bufferStart: 3, endOffset: 8 })
    expect(buf.append('末')).toBe(8)
    expect(buf.snapshot()).toEqual({ buffer: '🚀尾界末', bufferStart: 4, endOffset: 9 })
  })

  it('extracts metric score, goal reached, and tail lines', () => {
    const buf = new OutputBuffer(1000)
    buf.append('line 1\nline 2\nMETRIC_SCORE=85.5\nline 3\nGOAL_REACHED=true\nfinal line\n')
    const digest = buf.extractDigest(3)
    expect(digest.metricScore).toBe(85.5)
    expect(digest.goalReached).toBe(true)
    expect(digest.tailText).toContain('final line')
  })
})
