// Notifications newer than the list response win, including deletions during a load.
export function replaySummaryChanges<T extends { id: string }>(items: readonly T[], changes: ReadonlyMap<string, T | null>): Record<string, T> {
  const result = Object.fromEntries(items.map((item) => [item.id, item]))
  for (const [id, item] of changes) {
    if (item) result[id] = item
    else delete result[id]
  }
  return result
}
