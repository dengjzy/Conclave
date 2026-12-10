import type { EditorView } from '@codemirror/view'

type CardMouseDown = {
  button: number
  target: EventTarget
  currentTarget: Pick<Element, 'contains'>
  defaultPrevented: boolean
  preventDefault(): void
}

const interactive = 'button, a, input, textarea, select, [role="button"], [role="menuitem"], [role="option"], [contenteditable="true"], .cm-editor'

export function focusComposerOnMouseDown(event: CardMouseDown, editor: Pick<EditorView, 'focus' | 'compositionStarted'> | null) {
  if (event.button !== 0 || event.defaultPrevented || !editor || editor.compositionStarted) return
  const { target, currentTarget } = event
  if (!(target instanceof Element) || !currentTarget.contains(target) || target.closest(interactive)) return
  if (window.getSelection()?.toString()) return
  event.preventDefault()
  editor.focus()
}
