import { z } from 'zod'

export const LineOrigin = z.object({
  source: z.string().min(1).max(300),
  externalId: z.string().min(1).max(300).optional(),
  url: z.string().url().optional(),
  label: z.string().min(1).max(300).optional(),
  nodeId: z.string().min(1).max(120).optional()
})
export type LineOrigin = z.infer<typeof LineOrigin>
