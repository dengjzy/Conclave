import { z } from 'zod'

export const CheckStatus = z.enum(['pass', 'fail', 'blocked', 'skipped'])
export type CheckStatus = z.infer<typeof CheckStatus>

// One check's outcome. `failures` are the lines a person or an agent can act on; `tail` keeps the
// end of the output the terminal showed, which may be longer than the failures.
export const CheckResult = z.object({
  repo: z.string(),
  command: z.string(),
  // Optional checks still report their result but do not block a hand-in.
  required: z.boolean().optional(),
  status: CheckStatus,
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
  tail: z.string().default(''),
  // Stable across runs: the repo, command, exit code and output, without a terminal's own id.
  // A baseline keeps these, not the human-readable failures below.
  signature: z.string().default(''),
  failures: z.array(z.string()).default([]),
  flaky: z.boolean().default(false)
})
export type CheckResult = z.infer<typeof CheckResult>
