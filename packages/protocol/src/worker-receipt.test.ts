import { expect, it } from 'vitest'
import { WorkerReceipt, WorkerOutput } from './node-worker'

const output = { outputName: 'report', kind: 'report', title: 'Result', uriOrPath: '/output', digest: 'a'.repeat(64) }
it('requires the complete SHA-256 digest of each worker output', () => {
  expect(WorkerOutput.parse(output).digest).toHaveLength(64)
  expect(WorkerOutput.safeParse({ ...output, digest: 'a'.repeat(63) }).success).toBe(false)
})
it('keeps pending and failed receipts readable without outputs', () => {
  expect(WorkerReceipt.parse({ status: 'running' }).outputs).toEqual([])
  expect(WorkerReceipt.parse({ status: 'failed', error: 'offline' }).error).toBe('offline')
})
it('rejects an incomplete output before acknowledging success', () => {
  expect(WorkerReceipt.safeParse({ status: 'succeeded', outputs: [{ ...output, uriOrPath: '' }] }).success).toBe(false)
  expect(WorkerReceipt.parse({ status: 'succeeded', outputs: [output] }).outputs).toEqual([output])
})
