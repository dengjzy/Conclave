import { matter, resource } from '../test/workbench-fixture'
import { expect, it } from 'vitest'
import { MatterInput } from '@conclave/protocol'

it('does not persist a whitespace-only title', () => {
  const original = matter
  const invalid = MatterInput.safeParse({ ...original, title: '  ' })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('title')
  const corrected = MatterInput.parse({ ...original, title: 'Release candidate' })
  expect(corrected).toMatchObject({ title: 'Release candidate' })
})

it('protects stored bodies from oversize input', () => {
  const original = matter
  const invalid = MatterInput.safeParse({ ...original, body: 'a'.repeat(100001) })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('body')
  const corrected = MatterInput.parse({ ...original, body: 'a'.repeat(100000) })
  expect(corrected).toMatchObject({ body: 'a'.repeat(100000) })
})

it('limits external snapshot sizes', () => {
  const original = matter
  const invalid = MatterInput.safeParse({ ...original, externalRef: { connectorId: 'db', externalKey: '1', url: null, snapshotMarkdown: 'q'.repeat(50001), fetchedAt: 1 } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('externalRef.snapshotMarkdown')
  const corrected = MatterInput.parse({ ...original, externalRef: { connectorId: 'db', externalKey: '1', url: null, snapshotMarkdown: 'Fetched', fetchedAt: 1 } })
  expect(corrected).toMatchObject({ externalRef: { connectorId: 'db', externalKey: '1', url: null, snapshotMarkdown: 'Fetched', fetchedAt: 1 } })
})

it('preserves existing associations when editing fields', () => {
  const original = matter
  const invalid = MatterInput.safeParse({ ...original, customFields: { tag: [1] } })
  expect(invalid.success).toBe(false)
  expect(invalid.error?.issues[0]?.path.join('.')).toBe('customFields.tag')
  const corrected = MatterInput.parse({ ...original, customFields: { tag: 'Team' }, resourceIds: [resource.id] })
  expect(corrected).toMatchObject({ customFields: { tag: 'Team' }, resourceIds: [resource.id] })
})
