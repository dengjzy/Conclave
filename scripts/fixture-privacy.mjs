import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const fixturePath = /^packages\/core\/src\/(?:agents\/[^/]+\/fixtures\/|fixtures\/).+\.jsonl$/
const publicUrls = new Set([
  'https://antigravity.google/g1-upgrade',
  'https://api.deepseek.com/',
  'https://chatgpt.com/backend-api',
  'http://www.w3.org/2000/svg',
  'https://zcode.z.ai/'
])
const exampleHost = /(?:^|\.)(?:example\.(?:com|net|org)|invalid|test|example)$/
const fixtureHome = new Set(['fixture', 'user'])
const safeSecret = /^(?:none|null|redacted|<redacted>|\[redacted\]|(?:dummy|fake|fixture|test)(?:[-_](?:api[-_]?key|secret|token|password))?)$/i
const secretField = /^(?:api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|token|private[_-]?key|client[_-]?secret|secret|password|passwd|cookie|set[_-]?cookie)$/i
const secretShape = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{15,}|AIza[A-Za-z0-9_-]{35}|ya29\.[A-Za-z0-9_-]{15,}|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{8,})\b|\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}\b/i
const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])
const reserved = new Set(['0.0.0.0', '192.0.2.1', '198.51.100.1', '203.0.113.1'])

function privateIp(ip) {
  const [a, b] = ip.split('.').map(Number)
  return a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168
    || a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254
}

function inspectText(text, rules) {
  if (secretShape.test(text)) rules.add('credential-shape')

  const normalized = text.replace(/\\+/g, '/')
  for (const match of normalized.matchAll(/(?<![^\/\s="'():])\/(?:Users|home)\/([^/\s"'<>():;,]+)/gi)) {
    const syntheticGeminiPlan = normalized.startsWith('/home/.gemini/tmp/work/provider-session/', match.index)
    if (!fixtureHome.has(match[1].toLowerCase()) && !syntheticGeminiPlan) rules.add('home-path')
  }
  if (/(?:\/(?:private\/)?var\/folders\/[a-z0-9]{2}\/|\/Volumes\/[^/\s]+)/i.test(normalized)) rules.add('host-path')

  for (const [, host] of text.matchAll(/\bfile:\/\/([^/\s<>"'\\]+)/gi)) {
    if (host.toLowerCase() !== 'localhost') rules.add('file-url-host')
  }

  const withoutUrls = text.replace(/\b(?:https?|wss?|ssh|sftp|ftp|git):\/\/[^\s<>"'\x60\\]+/gi, raw => {
    let url
    try { url = new URL(raw.replace(/[),.;\]}]+$/, '')) } catch { rules.add('url-format'); return ' ' }
    const host = url.hostname.toLowerCase().replace(/\.$/, '')
    if (url.username || url.password) rules.add('url-userinfo')
    const fragment = new URLSearchParams(url.hash.slice(1))
    const keyNames = [...url.searchParams.keys(), ...fragment.keys()]
    if (keyNames.some(key => secretField.test(key) || /^(?:key|code|signature|sig|(?:x-amz-|x-goog-)(?:signature|credential|security-token))$/i.test(key))) rules.add('url-credential')
    const address = url.protocol + '//' + url.host + url.pathname
    if (!(exampleHost.test(host) || loopback.has(host) || reserved.has(host) || (publicUrls.has(address) && !url.search && !url.hash))) rules.add('url-host-or-path')
    return ' '
  })

  for (const [, host] of withoutUrls.matchAll(/\b[A-Z0-9._%+-]+@([A-Z0-9.-]+\.[A-Z]{2,})\b/gi)) {
    if (!exampleHost.test(host.toLowerCase())) rules.add('email-address')
  }
  for (const [host] of withoutUrls.matchAll(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:local|internal|lan|corp)\b/gi)) {
    if (host !== 'host.local' && host !== 'nodejs.internal') rules.add('private-host')
  }
  if ([...withoutUrls.matchAll(/(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g)].some(([ip]) => privateIp(ip))) rules.add('private-address')
}

function inspectValue(root, rules) {
  const pending = [[root, 0]]
  while (pending.length) {
    const [value, depth] = pending.pop()
    if (depth > 64) { rules.add('nesting-limit'); continue }
    if (typeof value === 'string') {
      if (/^\s*[\[{]/.test(value)) {
        try {
          const nested = JSON.parse(value)
          if (nested && typeof nested === 'object') { pending.push([nested, depth + 1]); continue }
        } catch { /* Some ordinary chat strings start with a bracket. */ }
      }
      inspectText(value, rules)
      if (/%[0-9a-f]{2}/i.test(value)) {
        try {
          const decoded = decodeURIComponent(value)
          if (decoded !== value) inspectText(decoded, rules)
        } catch { /* Arbitrary protocol text need not be URL encoded. */ }
      }
    } else if (Array.isArray(value)) {
      for (const child of value) pending.push([child, depth + 1])
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        inspectText(key, rules)
        if (secretField.test(key) && typeof child === 'string' && child.trim() && !safeSecret.test(child.trim())) rules.add('credential-field')
        pending.push([child, depth + 1])
      }
    }
  }
}

// Return only locations and rule names; parser errors can quote the original data.
export function inspectFixture(source, { wire = false } = {}) {
  const findings = []
  let frames = 0
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    if (!line.trim()) continue
    let data
    try { data = JSON.parse(line) } catch {
      findings.push({ line: index + 1, rule: 'invalid-json' })
      continue
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      findings.push({ line: index + 1, rule: 'invalid-frame' })
      continue
    }
    if (wire) {
      try {
        if (!['stdin', 'stdout'].includes(data.dir) || !Number.isFinite(data.at) || typeof data.text !== 'string') throw new Error()
        const inner = JSON.parse(data.text)
        if (!inner || typeof inner !== 'object' || Array.isArray(inner)) throw new Error()
      } catch {
        findings.push({ line: index + 1, rule: 'invalid-wire-frame' })
        continue
      }
    }
    frames++
    const rules = new Set()
    inspectValue(data, rules)
    for (const rule of [...rules].sort()) findings.push({ line: index + 1, rule })
  }
  if (!frames && !findings.length) findings.push({ line: 1, rule: 'empty-fixture' })
  return findings
}

export function reportFixtureFindings(file, findings) {
  for (const { line, rule } of findings) console.error('fixture-privacy: ' + JSON.stringify(file) + ':' + line + ' ' + rule)
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 })
}

function namedIndexEntries(cwd) {
  const entries = new Map()
  for (const entry of git(['ls-files', '--stage', '-z'], cwd).toString('utf8').split('\0')) {
    if (!entry) continue
    const tab = entry.indexOf('\t')
    const file = entry.slice(tab + 1)
    if (!fixturePath.test(file)) continue
    const [mode, oid, stage] = entry.slice(0, tab).split(' ')
    entries.set(file, mode.startsWith('100') && stage === '0' ? oid : null)
  }
  return entries
}

function main() {
  const args = process.argv.slice(2)
  if (!(args.length === 1 && ['--all', '--staged'].includes(args[0]))) {
    console.error('usage: node scripts/fixture-privacy.mjs --all|--staged')
    return 2
  }
  try {
    const cwd = git(['rev-parse', '--show-toplevel'], process.cwd()).toString('utf8').replace(/\r?\n$/, '')
    const index = namedIndexEntries(cwd)
    const changed = args[0] === '--staged'
      ? new Set(git(['diff', '--cached', '--no-renames', '--name-only', '-z', '--diff-filter=ACMRTUXB'], cwd).toString('utf8').split('\0'))
      : null
    let failures = 0, scanned = 0
    for (const [file, oid] of index) {
      if (changed && !changed.has(file)) continue
      scanned++
      const findings = oid
        ? inspectFixture(new TextDecoder('utf-8', { fatal: true }).decode(git(['cat-file', 'blob', oid], cwd)), { wire: file.startsWith('packages/core/src/fixtures/wire/') })
        : [{ line: 1, rule: 'unsupported-index-entry' }]
      failures += findings.length
      reportFixtureFindings(file, findings)
    }
    if (!changed && !scanned) {
      console.error('fixture-privacy: no tracked replay fixtures found')
      return 2
    }
    if (failures) return 1
    console.log('fixture-privacy: checked ' + scanned + ' replay fixture(s)')
    return 0
  } catch {
    console.error('fixture-privacy: could not read Git index or fixture data')
    return 2
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) process.exitCode = main()
