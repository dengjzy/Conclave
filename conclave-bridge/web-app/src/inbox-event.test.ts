import { describe, expect, it } from 'vitest'
import { approvalDecisions, approvalDescription, eventNames, eventPreview, eventQuestions } from './inbox-event'
import type { InboxEvent } from './workbench'

function event(kind: string, data: unknown): InboxEvent {
  return {
    id: 'e1',
    kind,
    title: 'Example event',
    state: 'inbox',
    is_read: 0,
    run_id: null,
    task_id: null,
    created_at: '2026-01-01T00:00:00Z',
    snooze_until: null,
    payload_json: JSON.stringify(data),
  }
}

describe('approval content', () => {
  it.each(['Bash', 'commandExecution'])('shows the %s command and preserves the human description', (tool) => {
    const approval = event('needs_approval', {
      request: { tool, title: 'git status --short', detail: 'Inspect the working tree' },
    })
    expect(eventPreview(approval)).toBe('git status --short')
    expect(approvalDescription(approval)).toBe('Inspect the working tree')
  })
  it('shows the plan itself when the provider asks to run a plan', () => {
    const plan = event('needs_approval', {
      request: { tool: 'ExitPlanMode', title: '计划', detail: 'Check each workspace' },
    })
    expect(eventPreview(plan)).toBe('Check each workspace')
  })
  it('preserves provider choices and only offers session approval when supported', () => {
    const options = (decisions: unknown) => approvalDecisions(event('needs_approval', { request: { decisions } }))
    expect(options(['deny', 'allowForSession', 'allow', 'allow', 'unknown'])).toEqual([
      'allow',
      'allowForSession',
      'deny',
    ])
    expect(options(['deny'])).toEqual(['deny'])
    expect(options([])).toEqual([])
    expect(options(null)).toEqual(['allow', 'deny'])
  })
})

describe('attention previews', () => {
  it('reads protocol questions, ignores incomplete entries and preserves stable answer ids', () => {
    const question = event('needs_question', {
      request: {
        questions: [
          null,
          {
            id: 'colour',
            question: 'Which colour?',
            options: [null, { id: 'green', label: 'Green', description: null }],
          },
        ],
      },
    })
    expect(eventPreview(question)).toBe('Which colour?')
    expect(eventQuestions(question)).toMatchObject([{ id: 'colour', options: [{ id: 'green', label: 'Green' }] }])
    expect(eventPreview(event('needs_question', { questions: [{ id: 'q', text: 'Continue?' }] }))).toBe(
      'Continue?',
    )
  })
  it('reads failure messages and recovers from absent or unreadable payloads', () => {
    expect(eventPreview(event('run_failed', { error: 'Agent exited with code 1' }))).toBe(
      'Agent exited with code 1',
    )
    expect(eventPreview(event('autopilot_disabled', { error: 'missing.md' }))).toBe('missing.md')
    expect(eventPreview(event('unblocked', null))).toContain('放行')
    const incomplete = event('needs_approval', { request: null })
    expect(eventPreview(incomplete)).toBe('Example event')
    expect(eventQuestions({ ...incomplete, payload_json: '{' })).toEqual([])
  })
  it('provides localized labels for every backend inbox event kind', () => {
    for (const kind of [
      'in_review',
      'review_completed',
      'distill_completed',
      'draft_completed',
      'council_completed',
      'unblocked',
      'needs_approval',
      'needs_question',
      'run_failed',
      'task_created',
      'external_imported',
      'autopilot_disabled',
    ]) {
      expect(eventNames[kind]).toBeTruthy()
      expect(eventNames[kind]).not.toBe(kind)
    }
  })
})
