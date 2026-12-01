import type { UploadOwner } from './attachment-uploads'

export function fakeConnection(): UploadOwner & { close(): void } {
  const listeners = new Set<() => void>()
  return {
    onClose(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close() { for (const listener of listeners) listener() }
  }
}
