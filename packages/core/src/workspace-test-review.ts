import type { ChatItem, Terminal } from '@conclave/protocol'

const testCommand = /(?:^\s*|&&\s*)(?:(?:pnpm|npm|yarn|cargo|go|bun)\s+(?:run\s+)?(?:test(?=[:\s]|$)|check\b)|(?:node|deno)\s+(?:--test|test)\b|(?:vitest|jest|pytest|ctest|gradlew\s+test)\b)/i

export function latestWorkspaceCheck(id: string, items: ChatItem[], terminals: Terminal[]) {
  const checks: { command: string; passed: boolean; summary: string; at: number; terminalId?: string }[] = terminals.flatMap(terminal => {
    if (terminal.conversationId !== id || !terminal.exited || terminal.exitCode == null || !terminal.command ||
      (terminal.purpose !== 'check' && !testCommand.test(terminal.command))) return []
    return [{ terminalId: terminal.id, command: terminal.command, passed: terminal.exitCode === 0, summary: `exit ${terminal.exitCode}`, at: terminal.createdAt }]
  })
  for (const item of items) {
    if (item.kind !== 'tool' || !testCommand.test(item.title) || !['failed', 'done'].includes(item.status) || (item.background && !item.execution)) continue
    checks.push({ terminalId: undefined, command: item.title, passed: item.status === 'done' && item.execution?.status !== 'failed' && (item.execution?.exitCode ?? 0) === 0,
      summary: item.output?.trim().slice(-1500) ?? item.status, at: item.at })
  }
  return checks.sort((a, b) => b.at - a.at)[0] ?? null
}
