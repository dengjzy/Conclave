import { expect, it } from 'vitest'
import { roundtripMatter } from '../test/workflow-roundtrip-fixture'

it('persists archived matters in their original stage with their attachments and custom fields', () => {
  const file = { id: 'draft', kind: 'file', name: 'draft.md', pathOrDigest: 'draft.md', byteSize: 12 }
  for (const stage of ['pitch', 'writing', 'proof', 'published']) {
    const result = roundtripMatter({
      stage,
      archivedAt: 1234,
      attachments: [file],
      body: '# Draft',
      customFields: { desk: 'local' }
    })
    expect(result.archivedAt).toBe(1234)
    expect(result.stage).toBe(stage)
    expect(result.attachments[0]).toMatchObject(file)
    expect(result.customFields.desk).toBe('local')
    expect(result.body).toBe('# Draft')
  }
})

it('preserves an external snapshot when the operator toggles triage or archives a matter', () => {
  for (const triage of [false, true]) {
    for (const archivedAt of [null, 17000]) {
      const externalRef = {
        connectorId: 'reports',
        externalKey: 'R01',
        url: null,
        snapshotMarkdown: 'Receipt',
        fetchedAt: 100
      }
      const result = roundtripMatter({ triage, archivedAt, externalRef })
      expect(result.triage).toBe(triage)
      expect(result.archivedAt).toBe(archivedAt)
      expect(result.externalRef).toEqual(externalRef)
      expect(result.spaceId).toBe('studio')
    }
  }
})
