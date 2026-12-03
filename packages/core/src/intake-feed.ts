import { SaxesParser } from 'saxes'
import { z } from 'zod'
import { IntakeEvent, type IntakeSource } from '@conclave/protocol'

const issue = z.object({
  id: z.union([z.string(), z.number()]), title: z.string(), body: z.string().nullish(),
  description: z.string().nullish(), updated_at: z.string().optional(),
  correlationId: z.string().optional(), metadata: z.object({ correlationId: z.string().optional() }).optional()
})

function rss(text: string) {
  const entries: z.infer<typeof IntakeEvent>[] = []
  const parser = new SaxesParser({ xmlns: true })
  let depth = 0
  let entryDepth = 0
  let field = ''
  let values: Record<string, string> = {}
  parser.on('doctype', () => { throw new Error('Feed cannot contain a DTD') })
  parser.on('opentag', tag => {
    depth++
    if (!entryDepth && (tag.local === 'item' || tag.local === 'entry')) {
      entryDepth = depth
      values = {}
    } else if (entryDepth && depth === entryDepth + 1) {
      field = tag.local
      if (field === 'link' && tag.attributes.href) values.link = tag.attributes.href.value
    }
  })
  const append = (value: string) => { if (field) values[field] = (values[field] ?? '') + value }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => {
    if (entryDepth && depth === entryDepth) {
      entries.push(IntakeEvent.parse({ eventId: values.guid || values.id || values.link, title: values.title,
        body: values.description || values.summary || values.content, correlationId: values.correlationId }))
      entryDepth = 0
    }
    if (depth === entryDepth + 1) field = ''
    depth--
  })
  parser.write(text).close()
  return entries
}

export function intakeEvents(kind: IntakeSource['kind'], text: string) {
  if (kind === 'rss') return rss(text)
  return z.array(issue).max(2000).parse(JSON.parse(text)).map(row => IntakeEvent.parse({
    eventId: String(row.id) + (row.updated_at ? '@' + row.updated_at : ''),
    title: row.title, body: row.body ?? row.description ?? undefined,
    correlationId: row.metadata?.correlationId ?? row.correlationId
  }))
}

export async function readIntakeBody(stream: AsyncIterable<Uint8Array>, limit: number): Promise<string> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of stream) {
    bytes += chunk.byteLength
    if (bytes > limit) throw new Error('Source payload exceeds size limit')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}
