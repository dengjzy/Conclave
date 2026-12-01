#!/usr/bin/env node
// What a generation did to the test suite. Tests may be edited when the change needs it, so this
// reports rather than forbids — but a suite that silently gets smaller, skips more, adds
// assertionless tests, or adds internal relative mocks is how an agent passes its own work,
// and that is a failed gate.
//
//   node scripts/self-test-policy.mjs --base <sha> [--candidate <ref>] [--json]
//
// Fails when a test file is deleted, loses tests, gains skips/todos, introduces an it/test block
// with zero expect/assert calls, or increases internal relative vi.mock count vs --base.
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { workspaceTestExclude, workspaceTestInclude } from './test-discovery.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

const SKIPS = /\b(?:it|test|describe)\s*\.\s*(?:skip|todo)\s*(?:\.\s*(?:each|for)\s*)?\(/g
const RELATIVE_MOCKS = /\bvi\.(?:mock|doMock)\s*\(\s*(?:import\s*\(\s*)?['"]\.\.?\//g
const ASSERTIONS = /\b(?:expect|assert)(?:\s*\(|\.)/

const REGEX_PREV_KEYWORDS = new Set(['return', 'throw', 'case', 'in', 'instanceof', 'typeof', 'void', 'delete', 'new', 'else', 'await', 'yield'])

function scanJs(source, onToken) {
  let i = 0
  let prevTokenKind = 'punct'
  let prevWord = ''
  const len = source.length
  while (i < len) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { i++; continue }
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i + 2)
      i = end < 0 ? len : end + 1
      continue
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end < 0 ? len : end + 2
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const start = i
      i = skipString(source, i)
      if (onToken) onToken('string', source.slice(start, i), start, i)
      prevTokenKind = 'literal'
      prevWord = ''
      continue
    }
    if (ch === '/' && (prevTokenKind === 'punct' || REGEX_PREV_KEYWORDS.has(prevWord))) {
      const start = i
      i = skipRegex(source, i)
      if (onToken) onToken('regex', source.slice(start, i), start, i)
      prevTokenKind = 'literal'
      prevWord = ''
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i
      while (i < len && /[A-Za-z0-9_$]/.test(source[i])) i++
      const word = source.slice(start, i)
      if (onToken) onToken('word', word, start, i)
      prevTokenKind = 'word'
      prevWord = word
      continue
    }
    if (/[0-9]/.test(ch)) {
      const start = i
      while (i < len && /[0-9A-Za-z_.]/.test(source[i])) i++
      if (onToken) onToken('number', source.slice(start, i), start, i)
      prevTokenKind = 'literal'
      prevWord = ''
      continue
    }
    if (onToken) onToken('punct', ch, i, i + 1)
    if (ch === ')' || ch === ']') { prevTokenKind = 'close' }
    else if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) { i++; prevTokenKind = 'close' }
    else { prevTokenKind = 'punct' }
    prevWord = ''
    i++
  }
}

function skipString(source, start) {
  const quote = source[start]
  let i = start + 1
  while (i < source.length) {
    const ch = source[i]
    if (ch === '\\') { i += 2; continue }
    if (quote === '`' && ch === '$' && source[i + 1] === '{') {
      i = skipBalanced(source, i + 1, '{', '}')
      continue
    }
    if (ch === quote) return i + 1
    i++
  }
  return source.length
}

function skipRegex(source, start) {
  let i = start + 1
  let inClass = false
  while (i < source.length) {
    const ch = source[i]
    if (ch === '\\') { i += 2; continue }
    if (ch === '[') { inClass = true; i++; continue }
    if (ch === ']' && inClass) { inClass = false; i++; continue }
    if (ch === '/' && !inClass) {
      i++
      while (i < source.length && /[A-Za-z]/.test(source[i])) i++
      return i
    }
    if (ch === '\n') return i
    i++
  }
  return source.length
}

function skipBalanced(source, start, openChar, closeChar) {
  let i = start
  let depth = 0
  let prevTokenKind = 'punct'
  let prevWord = ''
  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { i++; continue }
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i + 2)
      i = end < 0 ? source.length : end + 1
      continue
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end < 0 ? source.length : end + 2
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      i = skipString(source, i)
      prevTokenKind = 'literal'; prevWord = ''
      continue
    }
    if (ch === '/' && (prevTokenKind === 'punct' || REGEX_PREV_KEYWORDS.has(prevWord))) {
      i = skipRegex(source, i)
      prevTokenKind = 'literal'; prevWord = ''
      continue
    }
    if (ch === openChar) {
      depth++
      prevTokenKind = 'punct'; prevWord = ''
      i++; continue
    }
    if (ch === closeChar) {
      depth--
      i++
      if (depth === 0) return i
      prevTokenKind = 'close'; prevWord = ''
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const wStart = i
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) i++
      prevTokenKind = 'word'; prevWord = source.slice(wStart, i)
      continue
    }
    if (/[0-9]/.test(ch)) {
      while (i < source.length && /[0-9A-Za-z_.]/.test(source[i])) i++
      prevTokenKind = 'literal'; prevWord = ''
      continue
    }
    if (ch === ')' || ch === ']') prevTokenKind = 'close'
    else prevTokenKind = 'punct'
    prevWord = ''
    i++
  }
  return source.length
}

function skipWsAndComments(source, index) {
  let i = index
  while (i < source.length) {
    const ch = source[i]
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { i++; continue }
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i + 2)
      i = end < 0 ? source.length : end + 1
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end < 0 ? source.length : end + 2
      continue
    }
    break
  }
  return i
}

function stripNonCode(source) {
  let out = ''
  scanJs(source, (kind, value) => {
    if (kind === 'word' || kind === 'number') out += ` ${value} `
    else if (kind === 'punct') out += value
    else out += ' '
  })
  return out
}

export function extractTestBlocks(source) {
  const blocks = []
  let prevCharNonWs = ''
  scanJs(source, (kind, value, start, end) => {
    if (kind !== 'word') {
      prevCharNonWs = value.slice(-1)
      return
    }
    if ((value === 'it' || value === 'test') && prevCharNonWs !== '.') {
      let cursor = skipWsAndComments(source, end)
      let modifier = ''
      if (source[cursor] === '.') {
        cursor = skipWsAndComments(source, cursor + 1)
        const mStart = cursor
        while (cursor < source.length && /[A-Za-z0-9_$]/.test(source[cursor])) cursor++
        modifier = source.slice(mStart, cursor)
        cursor = skipWsAndComments(source, cursor)
      }
      if (modifier === 'skip' || modifier === 'todo') {
        prevCharNonWs = value.slice(-1)
        return
      }
      if (modifier === 'each' || modifier === 'for' || modifier === 'skipIf' || modifier === 'runIf') {
        if (source[cursor] === '`') cursor = skipString(source, cursor)
        else if (source[cursor] === '(') cursor = skipBalanced(source, cursor, '(', ')')
        cursor = skipWsAndComments(source, cursor)
      }
      if (source[cursor] === '(') {
        const callEnd = skipBalanced(source, cursor, '(', ')')
        blocks.push(source.slice(start, callEnd))
      }
    }
    prevCharNonWs = value.slice(-1)
  })
  return blocks
}

export function analyzeTestSource(source) {
  const blocks = extractTestBlocks(source)
  const strippedAll = stripNonCode(source)
  const skips = (strippedAll.match(SKIPS) ?? []).length
  const codeWithoutComments = stripCommentsOnly(source)
  const relativeMocks = (codeWithoutComments.match(RELATIVE_MOCKS) ?? []).length
  let assertionless = 0
  for (const block of blocks) {
    if (!ASSERTIONS.test(stripNonCode(block))) assertionless++
  }
  return { tests: blocks.length + skips, skips, assertionless, relativeMocks }
}

function stripCommentsOnly(source) {
  let out = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i + 2)
      i = end < 0 ? source.length : end
      continue
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end < 0 ? source.length : end + 2
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const end = skipString(source, i)
      out += source.slice(i, end)
      i = end
      continue
    }
    out += ch
    i++
  }
  return out
}

export function evaluateTestPolicy(entries) {
  const report = []
  const failures = []
  for (const { status, file, beforeText, afterText } of entries) {
    const before = beforeText !== null ? analyzeTestSource(beforeText) : null
    const after = afterText !== null ? analyzeTestSource(afterText) : null
    const entry = { file, status, before, after }
    report.push(entry)
    if (status === 'D') { failures.push(`${file} was deleted`); continue }
    if (after) {
      const prevTests = before?.tests ?? 0
      const prevSkips = before?.skips ?? 0
      const prevAssertionless = before?.assertionless ?? 0
      const prevRelativeMocks = before?.relativeMocks ?? 0
      if (before && after.tests < prevTests) failures.push(`${file}: ${prevTests} → ${after.tests} tests`)
      if (after.skips > prevSkips) failures.push(`${file}: ${prevSkips} → ${after.skips} skipped`)
      if (after.assertionless > prevAssertionless) {
        failures.push(`${file}: introduced ${after.assertionless - prevAssertionless} it/test block(s) with zero expect/assert calls`)
      }
      if (after.relativeMocks > prevRelativeMocks) {
        failures.push(`${file}: internal relative vi.mock count increased (${prevRelativeMocks} → ${after.relativeMocks})`)
      }
    }
  }
  return { report, failures }
}

// A suite can be moved in one commit and completely rewritten in the next. A diff of
// the endpoints alone then reports a deletion. Follow actual Git renames through history.
export function testChanges(base, candidate, root = ROOT) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const range = `${base}..${candidate}`
  const specs = ['--', '*.test.ts', '*.test.tsx']
  const lines = (text) => text.trimEnd().split('\n').filter(Boolean).map(line => line.split('\t'))
  const changes = lines(git('diff', '--no-renames', '--name-status', range, ...specs))
  const original = new Map(changes.filter(([status]) => status === 'D').map(([, file]) => [file, file]))
  if (original.size) {
    for (const [status, from, to] of lines(git('log', '--first-parent', '--reverse', '--format=', '--name-status', '--find-renames', range, ...specs))) {
      const ancestor = original.get(from)
      if (!ancestor) continue
      if (status === 'D' || status.startsWith('R')) original.delete(from)
      if (status.startsWith('R')) original.set(to, ancestor)
    }
  }
  const added = new Set(changes.filter(([status]) => status === 'A').map(([, file]) => file))
  const collected = (file) => workspaceTestInclude.some(glob => path.posix.matchesGlob(file, glob))
    && !workspaceTestExclude.some(glob => path.posix.matchesGlob(file, glob))
  const renames = new Map([...original].filter(([file, old]) => added.has(file) && (!collected(old) || collected(file))))
  const origins = new Set(renames.values())
  return changes.flatMap(([status, file]) => {
    if (status === 'D' && origins.has(file)) return []
    const from = status === 'A' ? renames.get(file) : undefined
    return [{
      status: from ? 'R' : status,
      file,
      beforeText: status === 'A' && !from ? null : git('show', `${base}:${from ?? file}`),
      afterText: status === 'D' ? null : git('show', `${candidate}:${file}`)
    }]
  })
}

function runCli() {
  const args = process.argv.slice(2)
  const option = (name) => {
    const at = args.indexOf(name)
    return at >= 0 ? args[at + 1] : undefined
  }
  const base = option('--base')
  const candidate = option('--candidate') ?? 'HEAD'
  const json = args.includes('--json')
  if (!base) {
    console.error('self-test-policy: --base <sha> is required')
    process.exit(2)
  }

  const entries = testChanges(base, candidate)

  const { report, failures } = evaluateTestPolicy(entries)

  if (json) {
    console.log(JSON.stringify({ base, candidate, changes: report, failures }, null, 2))
  } else {
    console.log(`self-test-policy: ${failures.length === 0 ? 'ok' : 'failed'} · ${report.length} test file(s) changed vs ${base.slice(0, 8)}`)
    for (const entry of report) {
      const before = entry.before
        ? `${entry.before.tests} tests / ${entry.before.skips} skipped / ${entry.before.assertionless} assertionless / ${entry.before.relativeMocks} rel-mocks`
        : 'new'
      const after = entry.after
        ? `${entry.after.tests} tests / ${entry.after.skips} skipped / ${entry.after.assertionless} assertionless / ${entry.after.relativeMocks} rel-mocks`
        : 'deleted'
      console.log(`  ${entry.status} ${entry.file}: ${before} → ${after}`)
    }
    for (const failure of failures) console.log(`  FAIL ${failure}`)
    if (report.length > 0 && failures.length === 0) console.log('  edited tests are allowed when the change needs it; a person reads them before promotion')
  }
  process.exitCode = failures.length === 0 ? 0 : 1
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
if (isMain) runCli()
