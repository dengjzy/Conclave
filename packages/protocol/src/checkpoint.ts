import { z } from 'zod'

export const TurnCheckpoint = z.object({
  id: z.string(),
  conversationId: z.string(),
  stageId: z.string(),
  turnItemId: z.string(),
  repoPath: z.string(),
  ref: z.string(),
  commit: z.string(),
  previousRef: z.string().nullable(),
  createdAt: z.number()
})
export type TurnCheckpoint = z.infer<typeof TurnCheckpoint>
