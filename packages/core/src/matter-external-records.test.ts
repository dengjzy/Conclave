import { expect, it } from 'vitest'
import { roundtripMatter } from '../test/workflow-roundtrip-fixture'

it('retains source identity and an external key', () => {
  const fields = {
    externalRef: { connectorId: 'tracker', externalKey: 'B-9', url: null, snapshotMarkdown: null, fetchedAt: 100 }
  }
  expect(roundtripMatter(fields)).toMatchObject(fields)
})

it('retains a versioned external Markdown snapshot and URL', () => {
  const fields = {
    externalRef: {
      connectorId: 'docs',
      externalKey: 'draft',
      url: 'https://example.org/draft',
      snapshotMarkdown: '## Draft',
      fetchedAt: 150
    }
  }
  expect(roundtripMatter(fields)).toMatchObject(fields)
})

it('round-trips trusted and imported attachments separately', () => {
  const fields = {
    attachments: [
      { id: 'a1', name: 'hero.jpg', kind: 'image', pathOrDigest: 'a1', byteSize: 200, untrusted: false },
      { id: 'a2', name: 'note.log', kind: 'log', pathOrDigest: 'a2', byteSize: 10, untrusted: true }
    ]
  }
  expect(roundtripMatter(fields)).toMatchObject(fields)
})
