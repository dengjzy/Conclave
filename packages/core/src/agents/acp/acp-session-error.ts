const retryable = /\b(?:time[ -]?out|timed\s+out|ETIMEDOUT|cancel(?:l?ed|l?ation)?|abort(?:ed|error)?|401|unauthorized|token\s+expired|auth(?:entication|orization)\s+(?:expired|required|failed)|ECONNREFUSED|ECONNRESET|ENOTFOUND)\b/i
const otherSubject = /\b(?:invalid\s+token|session(?:\s*id)?\s+(?:parameters?|params?|options?|config(?:uration)?|capabilit(?:y|ies)|not\s+ready))\b/i
const missing = /\b(?:invalid\s+session\s*id(?:entifier)?|unknown\s+session(?:\s*id)?|no\s+session(?:\s*id)?\s+found)\b/i
const missingWithId = /\bsession(?:\s*id)?(?:(?:\s+|\s*[:=]\s*)(?:with\s+id\s+)?(?:"[^"\r\n]+"|'[^'\r\n]+'|[\w-]+))?\s+(?:not\s+found|does\s+not\s+exist)\b/i

export function isSessionUnavailable(error: unknown): boolean {
  if (!(error instanceof Error) || !error.message.trim()) return false
  const code = 'code' in error ? error.code : undefined
  const context = `${error.name} ${typeof code === 'string' || typeof code === 'number' ? code : ''} ${error.message}`
  return !retryable.test(context) && !otherSubject.test(context) && (missing.test(error.message) || missingWithId.test(error.message))
}
