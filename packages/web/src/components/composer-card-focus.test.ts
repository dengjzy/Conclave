import { afterEach, expect, it, vi } from 'vitest'
import { focusComposerOnMouseDown } from './composer-card-focus'

class Target extends EventTarget {
  constructor(private ancestor?: string) { super() }

  closest(selectors: string) {
    return this.ancestor && selectors.split(', ').includes(this.ancestor) ? this : null
  }
}

function press({ button = 0, ancestor, selection = '', compositionStarted = false, inCard = true, defaultPrevented = false }: {
  button?: number
  ancestor?: string
  selection?: string
  compositionStarted?: boolean
  inCard?: boolean
  defaultPrevented?: boolean
} = {}) {
  vi.stubGlobal('Element', Target)
  vi.stubGlobal('window', { getSelection: () => selection })
  const target = new Target(ancestor)
  const preventDefault = vi.fn()
  const focus = vi.fn()
  focusComposerOnMouseDown({ button, target, currentTarget: { contains: () => inCard }, defaultPrevented, preventDefault }, { focus, compositionStarted })
  return { preventDefault, focus }
}

afterEach(() => vi.unstubAllGlobals())

it('prevents the default blur and focuses the editor on a blank left press', () => {
  const { preventDefault, focus } = press()
  expect(preventDefault).toHaveBeenCalledOnce()
  expect(focus).toHaveBeenCalledOnce()
})

it.each(['button', 'a', 'input', 'textarea', 'select', '[role="button"]', '[role="menuitem"]', '[role="option"]', '[contenteditable="true"]', '.cm-editor'])(
  'leaves a press inside %s to the control or editor', (ancestor) => {
    const { preventDefault, focus } = press({ ancestor })
    expect(preventDefault).not.toHaveBeenCalled()
    expect(focus).not.toHaveBeenCalled()
  }
)

it.each([
  ['right button', { button: 2 }],
  ['middle button', { button: 1 }],
  ['active text selection', { selection: 'selected text' }],
  ['IME composition', { compositionStarted: true }],
  ['portaled content', { inCard: false }],
  ['handled press', { defaultPrevented: true }]
] as const)('does not claim a blank press with %s', (_case, options) => {
  const { preventDefault, focus } = press(options)
  expect(preventDefault).not.toHaveBeenCalled()
  expect(focus).not.toHaveBeenCalled()
})
