import { z } from 'zod'
import { ChatImage, ChatReference } from '@conclave/protocol'
import type { MentionedText } from './chat-mentions'

// Unsent input belongs to the conversation it was written in. The new-conversation page has its
// own slot. Kept locally so changing pages, closing the window, or a renderer reload loses none of
// what the user has typed or attached; a successful send removes it. Images are kept by their ids
// in core's attachment store, which holds them already once uploaded.

// Drafts kept before images were have none.
const Draft = z.object({ text: z.string(), mentions: z.array(ChatReference), images: z.array(ChatImage).default([]) }).refine(
  (draft) => draft.mentions.every((mention) => mention.start <= mention.end && mention.end <= draft.text.length)
)
const Drafts = z.record(z.string(), Draft)

const STORAGE_KEY = 'conclave.composer-drafts'
const NEW_CONVERSATION = 'new-conversation'
export type ComposerDraft = MentionedText & { images: readonly ChatImage[] }

export const EMPTY_DRAFT: ComposerDraft = { text: '', mentions: [], images: [] }

function keyOf(conversationId: string | null): string {
  return conversationId === null ? NEW_CONVERSATION : `conversation:${conversationId}`
}

function load(): Record<string, ComposerDraft> {
  try {
    const parsed = Drafts.safeParse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'))
    return parsed.success ? parsed.data : {}
  } catch {
    return {}
  }
}

let drafts = load()

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts))
  } catch {
    // Storage full or blocked: the in-memory draft still survives page changes in this window.
  }
}

export function composerDraft(conversationId: string | null, seed?: string): ComposerDraft {
  return drafts[keyOf(conversationId)] ?? (seed === undefined ? EMPTY_DRAFT : { ...EMPTY_DRAFT, text: seed })
}

export function saveComposerDraft(conversationId: string | null, value: ComposerDraft, keepEmpty = false): void {
  const key = keyOf(conversationId)
  if (!keepEmpty && value.text === '' && value.images.length === 0) {
    const { [key]: _removed, ...rest } = drafts
    drafts = rest
  } else {
    drafts = { ...drafts, [key]: value }
  }
  persist()
}

export function appendDraftText(current: string, text: string): string {
  const addition = text.trim()
  if (!addition || current.includes(addition)) return current
  return current + (current ? '\n\n' : '') + text
}

// Append without replacing the user's current input, whether its composer is mounted or not.
const appenders = new Map<string, Set<(text: string) => void>>()
export function subscribeDraftAppend(id: string, append: (text: string) => void): () => void {
  const listeners = appenders.get(id) ?? new Set()
  listeners.add(append)
  appenders.set(id, listeners)
  return () => { listeners.delete(append); if (listeners.size === 0) appenders.delete(id) }
}
export function appendDraft(id: string, text: string, seed?: string): void {
  const listeners = appenders.get(id)
  if (listeners?.size) { listeners.forEach((listener) => listener(text)); return }
  const current = composerDraft(id, seed)
  const next = appendDraftText(current.text, text)
  if (next !== current.text) saveComposerDraft(id, { ...current, text: next })
}
