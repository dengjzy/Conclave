#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { access, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

export const AGENT_KINDS = [
  'claude',
  'codex',
  'cursor',
  'opencode',
  'pi',
  'dsh',
  'antigravity',
  'zcode',
  'kimi',
  'gemini',
  'grok',
  'omp',
  'freehand'
]

export const MAX_TYPE_ASSERTIONS = 40
export const MAX_WEB_HEX_COLORS = 32

const CODE_EXTS = new Set(['.ts', '.tsx', '.mts', '.mjs', '.cts', '.cjs', '.js', '.jsx'])
const TS_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts'])
const WEB_COLOR_EXTS = new Set(['.ts', '.tsx', '.mts', '.mjs', '.js', '.jsx', '.css'])
const BOUNDARY_PACKAGES = new Set(['core', 'web', 'protocol', 'plugin-sdk'])

const GENERIC_FILENAME_RE = /(?:^|\/|-)(?:utils?|helpers?)\.(?:ts|tsx|mts|mjs)$/
const RAW_RPC_INDEX_RE = /\b(?:rpcMethods|daemonMethods)\s*\[/g
const SHELL_TRUE_RE = /\bshell\s*:\s*true\b/g
const DIVIDER_COMMENT_RE = /^\s*(?:\/\/|\/\*|\*).*[-=]{10,}/
const NUMBERED_STEP_COMMENT_RE = /^\s*\/\/\s*\d+\.\s+[A-Z\u4e00-\u9fa5]/
const TYPE_ASSERTION_RE = /\bas\s+(?!const\b)[A-Z][A-Za-z0-9_.]*/g
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/g

const AGENT_ID_PATTERN = AGENT_KINDS.join('|')
const AGENT_IDENT_PATTERN = String.raw`(?:[A-Za-z0-9_$.?]*?(?:agent|Agent|kind|Kind)\b!?)`
const AGENT_FORWARD_RE = new RegExp(
  String.raw`(?:^|[^A-Za-z0-9_$.])(${AGENT_IDENT_PATTERN})\s*(?:===|!==)\s*['"\`](${AGENT_ID_PATTERN})['"\`]`,
  'g'
)
const AGENT_REVERSE_RE = new RegExp(
  String.raw`['"\`](${AGENT_ID_PATTERN})['"\`]\s*(?:===|!==)\s*(${AGENT_IDENT_PATTERN})(?![A-Za-z0-9_$])`,
  'g'
)

const isTestPath = (relPath) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(relPath)

function normalizeFileRecord(file) {
  const relPath = file.relPath.replace(/\\/g, '/')
  const match = /^packages\/([^/]+)\/src\/(.*)$/.exec(relPath)
  const pkg = file.pkg ?? (match ? match[1] : '')
  const srcRelPath = file.srcRelPath ?? (match ? match[2] : relPath)
  const ext = file.ext ?? path.posix.extname(relPath)
  const content = file.content ?? ''
  return {
    pkg,
    relPath,
    srcRelPath,
    ext,
    isTest: file.isTest ?? isTestPath(relPath),
    content,
    lines: file.lines ?? content.split(/\r?\n/)
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function lineNumberAt(text, offset) {
  let line = 1
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === '\n') line++
  }
  return line
}

export function stripCommentsPreserveLines(source) {
  let out = ''
  let i = 0
  const len = source.length
  while (i < len) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      while (i < len && source[i] !== '\n') {
        out += ' '
        i++
      }
      continue
    }
    if (ch === '/' && next === '*') {
      out += '  '
      i += 2
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' '
        i++
      }
      if (i < len) {
        out += '  '
        i += 2
      }
      continue
    }
    if (ch === '\'' || ch === '"') {
      const quote = ch
      out += ch
      i++
      while (i < len) {
        const c = source[i]
        if (c === '\\' && i + 1 < len && source[i + 1] !== '\n') {
          out += source.slice(i, i + 2)
          i += 2
          continue
        }
        out += c
        i++
        if (c === quote || c === '\n') break
      }
      continue
    }
    if (ch === '`') {
      out += ch
      i++
      let braceDepth = 0
      while (i < len) {
        const c = source[i]
        if (c === '\\' && i + 1 < len) {
          out += source.slice(i, i + 2)
          i += 2
          continue
        }
        if (c === '$' && source[i + 1] === '{') {
          braceDepth++
          out += '${'
          i += 2
          continue
        }
        if (braceDepth > 0) {
          if (c === '{') braceDepth++
          else if (c === '}') braceDepth--
          out += c
          i++
          continue
        }
        out += c
        i++
        if (c === '`') break
      }
      continue
    }
    out += ch
    i++
  }
  return out
}

export async function collectPackageSourceFiles(rootDir = ROOT, packagesFilter = null) {
  const packagesDir = path.join(rootDir, 'packages')
  let entries
  try {
    entries = await readdir(packagesDir, { withFileTypes: true })
  } catch {
    return []
  }
  const files = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const pkg = entry.name
    if (packagesFilter && !packagesFilter.includes(pkg)) continue
    const srcDir = path.join(packagesDir, pkg, 'src')
    const walk = async (dir) => {
      let dirEntries
      try {
        dirEntries = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const child of dirEntries) {
        if (child.name === 'node_modules' || child.name === 'dist') continue
        const fullPath = path.join(dir, child.name)
        if (child.isDirectory()) {
          await walk(fullPath)
        } else if (child.isFile()) {
          const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/')
          const srcRelPath = path.relative(srcDir, fullPath).replace(/\\/g, '/')
          const ext = path.extname(child.name)
          const content = await readFile(fullPath, 'utf8')
          files.push(normalizeFileRecord({ pkg, relPath, srcRelPath, ext, content }))
        }
      }
    }
    await walk(srcDir)
  }
  files.sort((a, b) => a.relPath.localeCompare(b.relPath))
  return files
}

function isForbiddenBoundaryImport(pkg, isTest, specifier) {
  if (BOUNDARY_PACKAGES.has(pkg)) {
    if (specifier === 'node-pty' || specifier.startsWith('node-pty/')) {
      return 'Move node-pty usage to packages/daemon (AGENTS.md "Process boundaries"); core, web, protocol, and plugin-sdk must not import node-pty.'
    }
    if (specifier === 'electron' || specifier.startsWith('electron/')) {
      return 'Remove electron imports (AGENTS.md "Process boundaries"); core, web, protocol, and plugin-sdk must stay free of Electron imports.'
    }
  }
  if (pkg === 'web' && !isTest) {
    if (
      specifier === '@conclave/core' ||
      specifier.startsWith('@conclave/core/') ||
      specifier === '@conclave/daemon' ||
      specifier.startsWith('@conclave/daemon/') ||
      specifier.startsWith('node:')
    ) {
      return 'Call core over WebSocket RPC using rpcSchemas from @conclave/protocol instead of importing @conclave/core, @conclave/daemon, or node:* in packages/web.'
    }
  }
  return null
}

function extractImportsWithLines(source) {
  const tokens = []
  let i = 0
  let line = 1
  const len = source.length
  while (i < len) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '\n') { line++; i++; continue }
    if (ch === ' ' || ch === '\t' || ch === '\r') { i++; continue }
    if (ch === '/' && next === '/') {
      while (i < len && source[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line++
        i++
      }
      if (i < len) i += 2
      continue
    }
    if (ch === '\'' || ch === '"') {
      const quote = ch
      const tokenLine = line
      i++
      let value = ''
      while (i < len) {
        const c = source[i]
        if (c === '\\' && i + 1 < len && source[i + 1] !== '\n') {
          value += source[i + 1]
          i += 2
          continue
        }
        if (c === quote) { i++; break }
        if (c === '\n') { line++; i++; break }
        value += c
        i++
      }
      tokens.push({ kind: 'string', value, line: tokenLine })
      continue
    }
    if (ch === '`') {
      const tokenLine = line
      i++
      let braceDepth = 0
      while (i < len) {
        const c = source[i]
        if (c === '\\' && i + 1 < len) {
          if (source[i + 1] === '\n') line++
          i += 2
          continue
        }
        if (c === '\n') { line++; i++; continue }
        if (c === '$' && source[i + 1] === '{') { braceDepth++; i += 2; continue }
        if (braceDepth > 0) {
          if (c === '{') braceDepth++
          else if (c === '}') braceDepth--
          i++
          continue
        }
        if (c === '`') { i++; break }
        i++
      }
      tokens.push({ kind: 'template', value: '', line: tokenLine })
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i
      while (i < len && /[A-Za-z0-9_$]/.test(source[i])) i++
      tokens.push({ kind: 'word', value: source.slice(start, i), line })
      continue
    }
    tokens.push({ kind: 'punct', value: ch, line })
    i++
  }

  const imports = []
  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t]
    const prev = t > 0 ? tokens[t - 1] : null
    if (tok.kind === 'word' && tok.value === 'import') {
      const next1 = tokens[t + 1]
      if (next1?.kind === 'string') {
        imports.push({ spec: next1.value, line: next1.line, dynamic: false })
        continue
      }
      if (next1?.kind === 'punct' && next1.value === '(' && tokens[t + 2]?.kind === 'string' && tokens[t + 3]?.value === ')') {
        if (prev?.kind !== 'punct' || prev.value !== '.') {
          imports.push({ spec: tokens[t + 2].value, line: tokens[t + 2].line, dynamic: true })
        }
        continue
      }
      for (let k = t + 1; k < tokens.length; k++) {
        if (tokens[k].kind === 'punct' && tokens[k].value === ';') break
        if (tokens[k].kind === 'word' && (tokens[k].value === 'import' || tokens[k].value === 'export')) break
        if (tokens[k].kind === 'word' && tokens[k].value === 'from' && tokens[k + 1]?.kind === 'string') {
          imports.push({ spec: tokens[k + 1].value, line: tokens[k + 1].line, dynamic: false })
          break
        }
      }
    } else if (tok.kind === 'word' && tok.value === 'export') {
      for (let k = t + 1; k < tokens.length; k++) {
        if (tokens[k].kind === 'punct' && tokens[k].value === ';') break
        if (tokens[k].kind === 'word' && (tokens[k].value === 'import' || tokens[k].value === 'export')) break
        if (tokens[k].kind === 'word' && tokens[k].value === 'from' && tokens[k + 1]?.kind === 'string') {
          imports.push({ spec: tokens[k + 1].value, line: tokens[k + 1].line, dynamic: false })
          break
        }
      }
    } else if (tok.kind === 'word' && tok.value === 'require') {
      if (prev?.kind === 'punct' && prev.value === '.') continue
      if (tokens[t + 1]?.value === '(' && tokens[t + 2]?.kind === 'string' && tokens[t + 3]?.value === ')') {
        imports.push({ spec: tokens[t + 2].value, line: tokens[t + 2].line, dynamic: true })
      }
    }
  }
  return imports
}

export function checkNoCrossBoundaryImports(inputFiles) {
  const violations = []
  for (const rawFile of inputFiles) {
    const file = normalizeFileRecord(rawFile)
    if (!CODE_EXTS.has(file.ext)) continue
    if (!BOUNDARY_PACKAGES.has(file.pkg)) continue
    for (const imp of extractImportsWithLines(file.content)) {
      const remediation = isForbiddenBoundaryImport(file.pkg, file.isTest, imp.spec)
      if (remediation) {
        violations.push({
          rule: 'no-cross-boundary-imports',
          file: file.relPath,
          line: imp.line,
          message: `forbidden ${imp.dynamic ? 'dynamic import/require' : 'import'} '${imp.spec}' in ${file.relPath}`,
          remediation
        })
      }
    }
  }
  return violations
}

export function checkNoGenericFilenames(inputFiles) {
  const violations = []
  for (const rawFile of inputFiles) {
    const file = normalizeFileRecord(rawFile)
    const base = path.posix.basename(file.relPath)
    if (base.startsWith('utility-panel')) continue
    if (GENERIC_FILENAME_RE.test(file.srcRelPath)) {
      violations.push({
        rule: 'no-generic-filenames',
        file: file.relPath,
        line: 1,
        message: `generic filename '${file.srcRelPath}'`,
        remediation: 'Rename the file after the domain concept it holds (AGENTS.md "Style": never name files utils or helpers).'
      })
    }
  }
  return violations
}

export function checkNoRawRpcMethodIndex(inputFiles) {
  const violations = []
  for (const rawFile of inputFiles) {
    const file = normalizeFileRecord(rawFile)
    if (file.isTest || file.pkg === 'protocol' || !CODE_EXTS.has(file.ext)) continue
    const stripped = stripCommentsPreserveLines(file.content)
    const lines = stripped.split(/\r?\n/)
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx]
      RAW_RPC_INDEX_RE.lastIndex = 0
      const match = RAW_RPC_INDEX_RE.exec(line)
      if (match) {
        const useSchema = match[0].startsWith('daemonMethods') ? 'daemonSchemas' : 'rpcSchemas'
        violations.push({
          rule: 'no-raw-rpc-method-index',
          file: file.relPath,
          line: idx + 1,
          message: `raw indexing '${match[0]}' outside packages/protocol/src`,
          remediation: `Index ${useSchema} from @conclave/protocol with a generic method name instead of rpcMethods/daemonMethods (AGENTS.md "Protocol").`
        })
      }
    }
  }
  return violations
}

export function checkNoAgentIdBranching(inputFiles) {
  const violations = []
  for (const rawFile of inputFiles) {
    const file = normalizeFileRecord(rawFile)
    if (file.isTest || !CODE_EXTS.has(file.ext)) continue
    if (file.pkg !== 'core' && file.pkg !== 'web') continue
    if (file.pkg === 'core' && file.srcRelPath.startsWith('agents/')) continue
    const stripped = stripCommentsPreserveLines(file.content)
    const lines = stripped.split(/\r?\n/)
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx]
      const hits = []
      AGENT_FORWARD_RE.lastIndex = 0
      let m
      while ((m = AGENT_FORWARD_RE.exec(line)) !== null) {
        hits.push({ ident: m[1], id: m[2] })
      }
      AGENT_REVERSE_RE.lastIndex = 0
      while ((m = AGENT_REVERSE_RE.exec(line)) !== null) {
        hits.push({ ident: m[2], id: m[1] })
      }
      for (const hit of hits) {
        violations.push({
          rule: 'no-agent-id-branching',
          file: file.relPath,
          line: idx + 1,
          message: `agent ID branching '${hit.ident}' compared to '${hit.id}'`,
          remediation: `Ask agentDescriptor(${hit.ident}) in packages/protocol/src/agents or adapterOf(${hit.ident}) in packages/core/src/agents/index.ts instead of branching on '${hit.id}' (AGENTS.md "Protocol").`
        })
      }
    }
  }
  return violations
}

export function checkNoShellSpawn(inputFiles) {
  const violations = []
  const remediation = 'Use execFile/execFileSync/spawn with argv arrays and shell: false (plus planLaunch in packages/protocol/src/node/command-launch.ts on Windows); never invoke a shell (AGENTS.md "Safety").'

  for (const rawFile of inputFiles) {
    const file = normalizeFileRecord(rawFile)
    if (file.isTest || !CODE_EXTS.has(file.ext)) continue
    if (file.pkg !== 'core' && file.pkg !== 'daemon') continue
    const stripped = stripCommentsPreserveLines(file.content)
    const lines = stripped.split(/\r?\n/)

    for (let idx = 0; idx < lines.length; idx++) {
      SHELL_TRUE_RE.lastIndex = 0
      if (SHELL_TRUE_RE.test(lines[idx])) {
        violations.push({
          rule: 'no-shell-spawn',
          file: file.relPath,
          line: idx + 1,
          message: 'forbidden shell: true option',
          remediation
        })
      }
    }

    const directExecBindings = []
    const namespaceBindings = []

    const staticImportRe = /\bimport\s+([^;]*?)\s+from\s*['"](?:node:)?child_process['"]/g
    let m
    while ((m = staticImportRe.exec(stripped)) !== null) {
      const clause = m[1].trim()
      const importLine = lineNumberAt(stripped, m.index)
      if (clause.startsWith('type ')) continue
      const nsMatch = /\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(clause)
      if (nsMatch) namespaceBindings.push({ name: nsMatch[1], importLine })
      const defaultMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*,|$)/.exec(clause)
      if (defaultMatch && defaultMatch[1] !== 'type') {
        namespaceBindings.push({ name: defaultMatch[1], importLine })
      }
      const braceMatch = /\{([^}]*)\}/.exec(clause)
      if (braceMatch) {
        for (const rawSpec of braceMatch[1].split(',')) {
          const spec = rawSpec.trim()
          if (!spec || spec.startsWith('type ')) continue
          const parsed = /^(exec|execSync)(?:\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*))?$/.exec(spec)
          if (parsed) directExecBindings.push({ original: parsed[1], local: parsed[2] ?? parsed[1], importLine })
        }
      }
    }

    const dynDestructRe = /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*(?:await\s+)?(?:import|require)\s*\(\s*['"](?:node:)?child_process['"]\s*\)/g
    while ((m = dynDestructRe.exec(stripped)) !== null) {
      const importLine = lineNumberAt(stripped, m.index)
      for (const rawSpec of m[1].split(',')) {
        const spec = rawSpec.trim()
        const parsed = /^(exec|execSync)(?:\s*:\s*([A-Za-z_$][A-Za-z0-9_$]*))?$/.exec(spec)
        if (parsed) directExecBindings.push({ original: parsed[1], local: parsed[2] ?? parsed[1], importLine })
      }
    }

    const dynNsRe = /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:await\s+)?(?:import|require)\s*\(\s*['"](?:node:)?child_process['"]\s*\)/g
    while ((m = dynNsRe.exec(stripped)) !== null) {
      namespaceBindings.push({ name: m[1], importLine: lineNumberAt(stripped, m.index) })
    }

    const directMemberRe = /(?:await\s+import|require)\s*\(\s*['"](?:node:)?child_process['"]\s*\)\s*\.\s*(exec|execSync)\s*\(/g
    while ((m = directMemberRe.exec(stripped)) !== null) {
      violations.push({
        rule: 'no-shell-spawn',
        file: file.relPath,
        line: lineNumberAt(stripped, m.index),
        message: `forbidden child_process.${m[1]}() call`,
        remediation
      })
    }

    for (const binding of directExecBindings) {
      const callRe = new RegExp(String.raw`(?<![.\w$])${escapeRegExp(binding.local)}\s*\(`, 'g')
      let foundCall = false
      while ((m = callRe.exec(stripped)) !== null) {
        foundCall = true
        violations.push({
          rule: 'no-shell-spawn',
          file: file.relPath,
          line: lineNumberAt(stripped, m.index),
          message: `forbidden child_process ${binding.original}() call via '${binding.local}'`,
          remediation
        })
      }
      if (!foundCall) {
        violations.push({
          rule: 'no-shell-spawn',
          file: file.relPath,
          line: binding.importLine,
          message: `forbidden child_process import '${binding.original}'`,
          remediation
        })
      }
    }

    for (const ns of namespaceBindings) {
      const memberRe = new RegExp(String.raw`\b${escapeRegExp(ns.name)}\s*\.\s*(exec|execSync)\s*\(`, 'g')
      while ((m = memberRe.exec(stripped)) !== null) {
        violations.push({
          rule: 'no-shell-spawn',
          file: file.relPath,
          line: lineNumberAt(stripped, m.index),
          message: `forbidden ${ns.name}.${m[1]}() call from child_process`,
          remediation
        })
      }
      const destructNsRe = new RegExp(
        String.raw`\b(?:const|let|var)\s*\{[^}]*\b(exec|execSync)\b[^}]*\}\s*=\s*${escapeRegExp(ns.name)}\b`,
        'g'
      )
      while ((m = destructNsRe.exec(stripped)) !== null) {
        violations.push({
          rule: 'no-shell-spawn',
          file: file.relPath,
          line: lineNumberAt(stripped, m.index),
          message: `forbidden child_process ${m[1]} destructured from '${ns.name}'`,
          remediation
        })
      }
    }
  }
  return violations
}

export function checkNoBannerComments(inputFiles) {
  const violations = []
  for (const rawFile of inputFiles) {
    const file = normalizeFileRecord(rawFile)
    if (file.isTest || (file.ext !== '.ts' && file.ext !== '.tsx')) continue
    for (let idx = 0; idx < file.lines.length; idx++) {
      const line = file.lines[idx]
      if (DIVIDER_COMMENT_RE.test(line) || NUMBERED_STEP_COMMENT_RE.test(line)) {
        violations.push({
          rule: 'no-banner-comments',
          file: file.relPath,
          line: idx + 1,
          message: `banner/numbered-step comment '${line.trim().slice(0, 60)}'`,
          remediation: 'Remove ASCII divider and numbered step header comments; keep only brief non-obvious "why" comments (AGENTS.md "Style").'
        })
      }
    }
  }
  return violations
}

export function checkRatchetTypeAssertions(inputFiles, max = MAX_TYPE_ASSERTIONS) {
  const matches = []
  for (const rawFile of inputFiles) {
    const file = normalizeFileRecord(rawFile)
    if (file.isTest || !TS_EXTS.has(file.ext)) continue
    if (file.pkg !== 'core' && file.pkg !== 'web') continue
    let inBlockComment = false
    for (let idx = 0; idx < file.lines.length; idx++) {
      const line = file.lines[idx]
      const trimmed = line.trim()
      if (inBlockComment) {
        if (trimmed.includes('*/')) inBlockComment = false
        continue
      }
      if (!trimmed) continue
      if (trimmed.startsWith('//') || trimmed.startsWith('{/*')) {
        if (trimmed.startsWith('{/*') && !trimmed.includes('*/}')) inBlockComment = true
        continue
      }
      if (trimmed.startsWith('/*')) {
        if (!trimmed.includes('*/')) inBlockComment = true
        continue
      }
      if (trimmed.startsWith('*')) continue
      if (/^import\b/.test(trimmed) || /^export\s+(?:type\s+)?(?:\*|\{)/.test(trimmed)) continue
      TYPE_ASSERTION_RE.lastIndex = 0
      let m
      while ((m = TYPE_ASSERTION_RE.exec(line)) !== null) {
        matches.push({ file: file.relPath, line: idx + 1, match: m[0] })
      }
    }
  }

  const violations = []
  if (matches.length > max) {
    for (const hit of matches) {
      violations.push({
        rule: 'ratchet-type-assertions',
        file: hit.file,
        line: hit.line,
        message: `type assertion '${hit.match}' (count ${matches.length} exceeds ceiling ${max})`,
        remediation: `Reduce non-const type assertions (${matches.length}/${max}): parse external data with zod schemas in @conclave/protocol or narrow via type guards (AGENTS.md "Style").`
      })
    }
  }
  return { count: matches.length, max, matches, violations }
}

export function checkRatchetHardcodedColors(inputFiles, max = MAX_WEB_HEX_COLORS) {
  const matches = []
  for (const rawFile of inputFiles) {
    const file = normalizeFileRecord(rawFile)
    if (file.isTest || file.pkg !== 'web' || !WEB_COLOR_EXTS.has(file.ext)) continue
    if (path.posix.basename(file.relPath) === 'styles.css') continue
    for (let idx = 0; idx < file.lines.length; idx++) {
      const line = file.lines[idx]
      HEX_COLOR_RE.lastIndex = 0
      let m
      while ((m = HEX_COLOR_RE.exec(line)) !== null) {
        matches.push({ file: file.relPath, line: idx + 1, match: m[0] })
      }
    }
  }

  const violations = []
  if (matches.length > max) {
    for (const hit of matches) {
      violations.push({
        rule: 'ratchet-hardcoded-colors',
        file: hit.file,
        line: hit.line,
        message: `hardcoded hex color '${hit.match}' (count ${matches.length} exceeds ceiling ${max})`,
        remediation: `Read CSS custom properties from packages/web/src/styles.css :root instead of hardcoding hex colors (${matches.length}/${max}; see TOKENS.md and AGENTS.md "Style").`
      })
    }
  }
  return { count: matches.length, max, matches, violations }
}

async function pathExists(fullPath) {
  try {
    await access(fullPath)
    return true
  } catch {
    return false
  }
}

function extractSingleQuoted(block) {
  return [...block.matchAll(/'([^']+)'/g)].map((m) => m[1])
}

export async function checkFeatureMapSync(rootDir = ROOT) {
  const readmeRel = '.agents/skills/verify-conclave/features/README.md'
  const readmePath = path.join(rootDir, readmeRel)
  if (!(await pathExists(readmePath))) return []

  const readme = await readFile(readmePath, 'utf8')
  const readmeLines = readme.split(/\r?\n/)
  const findLine = (needle) => {
    const idx = readmeLines.findIndex((line) => line.includes(needle))
    return idx >= 0 ? idx + 1 : 1
  }
  const violations = []

  const featuresDir = path.dirname(readmePath)
  for (const match of readme.matchAll(/\[[^\]]+\]\(([^)#?\s]+\.md)\)/g)) {
    const cardName = match[1]
    if (!(await pathExists(path.join(featuresDir, cardName)))) {
      violations.push({
        rule: 'feature-map-sync',
        file: readmeRel,
        line: findLine(cardName),
        message: `referenced feature card '${cardName}' does not exist`,
        remediation: `Create ${path.posix.join('.agents/skills/verify-conclave/features', cardName)} or remove its stale entry from Feature Map.`
      })
    }
  }

  for (const match of readme.matchAll(/`((?:packages|scripts|docs|\.agents)\/[^`\s*{}<>]+)`/g)) {
    const refPath = match[1]
    if (!/\.[a-z0-9]+$/i.test(refPath) && !refPath.endsWith('/')) continue
    if (!(await pathExists(path.join(rootDir, refPath)))) {
      violations.push({
        rule: 'feature-map-sync',
        file: readmeRel,
        line: findLine(refPath),
        message: `mapped source path '${refPath}' does not exist`,
        remediation: `Update or remove stale path '${refPath}' in ${readmeRel} when refactoring or deleting a feature.`
      })
    }
  }

  const rpcRel = 'packages/protocol/src/rpc.ts'
  const handlersRel = 'packages/core/src/rpc-handlers.ts'
  const rpcPath = path.join(rootDir, rpcRel)
  const handlersPath = path.join(rootDir, handlersRel)
  if ((await pathExists(rpcPath)) && (await pathExists(handlersPath))) {
    const rpcText = await readFile(rpcPath, 'utf8')
    const handlersText = await readFile(handlersPath, 'utf8')
    const coreMatch = rpcText.match(/export const CORE_FEATURES = \[([^\]]+)\]/)
    const hiddenMatch = handlersText.match(/CORE_FEATURES\.filter\(\([^)]*\)\s*=>\s*!\[([^\]]+)\]\.includes\(/)
    if (coreMatch) {
      const hiddenSet = new Set(extractSingleQuoted(hiddenMatch?.[1] ?? ''))
      const activeFeatures = extractSingleQuoted(coreMatch[1]).filter((f) => !hiddenSet.has(f))
      const activeSet = new Set(activeFeatures)

      const startMarker = '<!-- feature-map:active-features:start -->'
      const endMarker = '<!-- feature-map:active-features:end -->'
      const startIdx = readme.indexOf(startMarker)
      const endIdx = readme.indexOf(endMarker)
      if (startIdx < 0 || endIdx < 0 || endIdx <= startIdx) {
        violations.push({
          rule: 'feature-map-sync',
          file: readmeRel,
          line: 1,
          message: `missing '${startMarker}' .. '${endMarker}' inventory block`,
          remediation: `Keep the active CORE_FEATURES inventory fenced with ${startMarker} and ${endMarker} in ${readmeRel}.`
        })
      } else {
        const block = readme.slice(startIdx + startMarker.length, endIdx)
        const documented = [...block.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1])
        const documentedSet = new Set(documented)

        for (const feat of activeFeatures) {
          if (!documentedSet.has(feat)) {
            violations.push({
              rule: 'feature-map-sync',
              file: readmeRel,
              line: findLine(startMarker),
              message: `active feature '${feat}' is missing from Feature Map inventory`,
              remediation: `Document '${feat}' in ${readmeRel} (and update/add its Feature Card and ARCHITECTURE.md before finishing).`
            })
          }
        }
        for (const feat of documented) {
          if (!activeSet.has(feat)) {
            violations.push({
              rule: 'feature-map-sync',
              file: readmeRel,
              line: findLine(feat),
              message: `feature '${feat}' in Feature Map is disabled or absent from active system.hello features`,
              remediation: `Remove '${feat}' from ${readmeRel} (and its card/smoke references) when retiring the feature.`
            })
          }
        }
      }

      for (const gateRel of ['scripts/self-smoke.mjs', '.agents/skills/verify-conclave/scripts/sandbox.mjs']) {
        const gatePath = path.join(rootDir, gateRel)
        if (!(await pathExists(gatePath))) continue
        const gateText = await readFile(gatePath, 'utf8')
        const reqMatch = gateText.match(/const REQUIRED_FEATURES = \[([^\]]+)\]/)
        if (!reqMatch) continue
        for (const req of extractSingleQuoted(reqMatch[1])) {
          if (!activeSet.has(req)) {
            violations.push({
              rule: 'feature-map-sync',
              file: gateRel,
              line: lineNumberAt(gateText, reqMatch.index ?? 0),
              message: `REQUIRED_FEATURES entry '${req}' is not active in system.hello`,
              remediation: `Remove retired feature '${req}' from REQUIRED_FEATURES in ${gateRel}.`
            })
          }
        }
      }
    }
  }

  return violations
}

export async function lintArch(options = {}) {
  const rootDir = options.rootDir ?? ROOT
  const files = options.files ?? (await collectPackageSourceFiles(rootDir, options.packages ?? null))
  const maxTypeAssertions = options.maxTypeAssertions ?? MAX_TYPE_ASSERTIONS
  const maxWebHexColors = options.maxWebHexColors ?? MAX_WEB_HEX_COLORS

  const crossBoundary = checkNoCrossBoundaryImports(files)
  const genericFilenames = checkNoGenericFilenames(files)
  const rawRpcIndex = checkNoRawRpcMethodIndex(files)
  const agentBranching = checkNoAgentIdBranching(files)
  const shellSpawn = checkNoShellSpawn(files)
  const bannerComments = checkNoBannerComments(files)
  const typeAssertions = checkRatchetTypeAssertions(files, maxTypeAssertions)
  const hardcodedColors = checkRatchetHardcodedColors(files, maxWebHexColors)
  const featureMapSync = !options.packages || options.checkFeatureMap ? await checkFeatureMapSync(rootDir) : []

  const violations = [
    ...crossBoundary,
    ...genericFilenames,
    ...rawRpcIndex,
    ...agentBranching,
    ...shellSpawn,
    ...bannerComments,
    ...typeAssertions.violations,
    ...hardcodedColors.violations,
    ...featureMapSync
  ]

  return {
    ok: violations.length === 0,
    filesScanned: files.length,
    violations,
    rules: {
      'no-cross-boundary-imports': { max: 0, count: crossBoundary.length, violations: crossBoundary },
      'no-generic-filenames': { max: 0, count: genericFilenames.length, violations: genericFilenames },
      'no-raw-rpc-method-index': { max: 0, count: rawRpcIndex.length, violations: rawRpcIndex },
      'no-agent-id-branching': { max: 0, count: agentBranching.length, violations: agentBranching },
      'no-shell-spawn': { max: 0, count: shellSpawn.length, violations: shellSpawn },
      'no-banner-comments': { max: 0, count: bannerComments.length, violations: bannerComments },
      'ratchet-type-assertions': { max: maxTypeAssertions, count: typeAssertions.count, violations: typeAssertions.violations },
      'ratchet-hardcoded-colors': { max: maxWebHexColors, count: hardcodedColors.count, violations: hardcodedColors.violations },
      'feature-map-sync': { max: 0, count: featureMapSync.length, violations: featureMapSync }
    }
  }
}

export function formatLintReport(result) {
  const lines = [
    `lint-arch: ${result.ok ? 'ok' : 'failed'} (${result.filesScanned} file(s), ${result.violations.length} violation(s))`,
    `  ratchet-type-assertions: ${result.rules['ratchet-type-assertions'].count}/${result.rules['ratchet-type-assertions'].max}`,
    `  ratchet-hardcoded-colors: ${result.rules['ratchet-hardcoded-colors'].count}/${result.rules['ratchet-hardcoded-colors'].max}`
  ]
  for (const v of result.violations) {
    lines.push(`  FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    lines.push(`       remediation: ${v.remediation}`)
  }
  return lines.join('\n')
}

async function runCli() {
  const args = process.argv.slice(2)
  const pkgIndex = args.indexOf('--packages')
  const packages = pkgIndex >= 0 && args[pkgIndex + 1] ? args[pkgIndex + 1].split(',').filter(Boolean) : null
  const json = args.includes('--json')
  const result = await lintArch({ rootDir: ROOT, packages })
  if (json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(formatLintReport(result))
  }
  process.exit(result.ok ? 0 : 1)
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
if (isMain) void runCli()
