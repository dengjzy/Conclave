import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseTaskDraft } from '../src/task-draft.mjs'

test('only the task title and body from a structured reply enter the board', () => {
  assert.deepEqual(parseTaskDraft('{"title":" Notes ","description":"Read me","permissionMode":"bypassPermissions","projectDir":"/elsewhere"}'),
    {title:'Notes',description:'Read me'})
  for (const text of ['', '{}', '[]', '{"title":12}', 'ordinary prose']) {
    assert.throws(()=>parseTaskDraft(text), error=>error.status === 422)
  }
})
