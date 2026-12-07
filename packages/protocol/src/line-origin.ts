import { z } from 'zod'

export const LineOrigin = z.object({
  source: z.string().min(1).max(300),
  externalId: z.string().min(1).max(300).optional(),
  url: z.string().url().optional()
})
export type LineOrigin = z.infer<typeof LineOrigin>
