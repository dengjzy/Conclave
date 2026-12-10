import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { inspectFixture } from './fixture-privacy.mjs'

const checker = fileURLToPath(new URL('./fixture-privacy.mjs', import.meta.url))
const recorder = fileURLToPath(new URL('./record-wire-fixture.mjs', import.meta.url))
const hook = fileURLToPath(new URL('../.githooks/pre-commit', import.meta.url))
const fixture = 'packages/core/src/fixtures/wire/prompt.jsonl'
const oneLine = value => JSON.stringify(value) + '\n'
const wire = value => ({ at: 123, dir: 'stdout', text: JSON.stringify(value) })
const privateUrl = 'https://tenant.opaque-example.org/document/do-not-print'
const signedUrl = 'https://example.invalid/file?access_token=opaque-test-marker'
const exampleKey = 'sk-' + 'noRealCredential12345'.repeat(2)

function rules(data, options) {
  return inspectFixture(oneLine(data), options).map(finding => finding.rule)
}

test('checks nested JSON, tenant paths, userinfo, signed URLs, and secrets without returning raw values', () => {
  const text = oneLine(wire({ nested: JSON.stringify({ endpoint: privateUrl, signedUrl }) }))
  const findings = inspectFixture(text, { wire: true })
  assert.deepEqual(findings, [{ line: 1, rule: 'url-credential' }, { line: 1, rule: 'url-host-or-path' }])
  assert.equal(JSON.stringify(findings).includes(privateUrl), false)
  assert.deepEqual(rules(wire({ home: 'file:///Users/fixture-editor/config', windows: 'C:\\Users\\real-profile\\.pi',
    email: 'operator@tenant.opaque-example.org', ip: 'connected 192.168.17.12',
    url: 'https://someone:opaque@example.invalid/path', nested: JSON.stringify({ apiKey: 'opaque-test-marker' }),
    secret: exampleKey, outside: 'file://fixture-nas/work/sample' }), { wire: true }),
  ['credential-field', 'credential-shape', 'email-address', 'file-url-host', 'home-path', 'private-address', 'url-userinfo'])
  assert.deepEqual(rules({ url: 'https://chatgpt.com/private/account' }), ['url-host-or-path'])
  for (const url of ['https://example.invalid/#access_token=opaque',
    'https://example.invalid/f?X-Amz-Credential=opaque', 'https://example.invalid/f?X-Goog-Signature=opaque']) {
    assert.deepEqual(rules({ url }), ['url-credential'])
  }
})

test('allows canonical public links, fixture domains and known placeholder paths', () => {
  assert.deepEqual(rules(wire({
    note: 'Read /workspace/fixture/foo with /home/fixture config; https://example.com/ and http://localhost:4321/work',
    path: 'C:\\Users\\user\\app\\fixture', model: 'https://downstream.example.invalid/v1',
    provider: 'https://chatgpt.com/backend-api', svg: 'http://www.w3.org/2000/svg',
    authType: { 'api-key': { provider: 'google' } }, token: '<redacted>', ipv4: '192.0.2.123', at: '09:02:03'
  }), { wire: true }), [])
})

test('malformed JSON and malformed wire wrappers fail closed at their real line numbers', () => {
  assert.deepEqual(inspectFixture('\n{"unexpected":\n'), [{ line: 2, rule: 'invalid-json' }])
  assert.deepEqual(inspectFixture(oneLine({ at: 123, dir: 'stdout', text: 'not a JSON payload' }), { wire: true }),
    [{ line: 1, rule: 'invalid-wire-frame' }])
  assert.deepEqual(inspectFixture('\n'), [{ line: 1, rule: 'empty-fixture' }])
})

function useTemp(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'conclave-fixture-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function run(command, args, opts = {}) {
  return spawnSync(command, args, { encoding: 'utf8', timeout: 12_000, ...opts })
}

function succeeded(result) {
  assert.equal(result.error?.code, undefined)
  assert.equal(result.status, 0, result.stderr)
}

test('the staged guard and hook inspect index blobs, not the working copy', t => {
  const cwd = useTemp(t)
  const git = (...args) => succeeded(run('git', args, { cwd }))
  git('init', '-q')
  const local = path.join(cwd, fixture)
  mkdirSync(path.dirname(local), { recursive: true })
  const guard = mode => run(process.execPath, [checker, mode], { cwd })
  const safe = oneLine(wire({ endpoint: 'https://example.invalid/synthetic' }))
  const unsafe = oneLine(wire({ endpoint: privateUrl }))
  writeFileSync(local, unsafe)
  git('add', '--', fixture)
  writeFileSync(local, safe)
  for (const args of [['--staged'], ['--all']]) {
    const bad = guard(...args)
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, /prompt\.jsonl":1 url-host-or-path/)
    assert.equal((bad.stderr + bad.stdout).includes(privateUrl), false)
  }
  mkdirSync(path.join(cwd, 'scripts'))
  writeFileSync(path.join(cwd, 'scripts', 'fixture-privacy.mjs'), readFileSync(checker))
  const gotHook = run('sh', [hook], { cwd })
  assert.equal(gotHook.status, 1)
  assert.match(gotHook.stderr, /prompt\.jsonl":1 url-host-or-path/)
  assert.equal((gotHook.stderr + gotHook.stdout).includes(privateUrl), false)
  git('add', '--', fixture)
  writeFileSync(local, unsafe)
  succeeded(guard('--staged'))
  succeeded(guard('--all'))
  writeFileSync(local, safe)
  git('rm', '--cached', '--', fixture)
  succeeded(guard('--staged'))
})

function mockExecutable(root, name, body) {
  const bin = path.join(root, 'bin')
  mkdirSync(bin, { recursive: true })
  const source = '#!' + process.execPath + '\n' + body
  writeFileSync(path.join(bin, name), source, { mode: 0o700 })
  return bin
}

const mockPi = ({ mode = 'safe', auth = false } = {}) => [
  "const assert = require('node:assert/strict')",
  "const path = require('node:path')",
  "const fs = require('node:fs')",
  "const mode = " + JSON.stringify(mode),
  "const auth = " + JSON.stringify(auth),
  "const caseHost = " + JSON.stringify(privateUrl),
  "const marker = " + JSON.stringify(exampleKey),
  "assert.equal(process.env.OPENAI_API_KEY,auth ? marker : undefined); assert.equal(process.env.GITHUB_TOKEN,undefined); assert.equal(process.env.ANTHROPIC_API_KEY,undefined)",
  "assert.equal(process.env.CONCLAVE_FIXTURE_OPENAI_API_KEY,undefined); assert.equal(process.env.PI_CODING_AGENT_DIR,path.join(process.env.HOME,'.pi','agent')); assert.equal(fs.readdirSync(process.env.PI_CODING_AGENT_DIR).length,0)",
  "assert.notEqual(process.env.HOME,process.cwd()); assert.notEqual(process.env.HOME,process.env.USER_FILE)",
  "assert.equal(process.env.HOME,process.env.USERPROFILE); assert.ok(process.env.XDG_CONFIG_HOME.startsWith(process.env.HOME + path.sep)); assert.ok(process.env.GEMINI_HOME.startsWith(process.env.HOME + path.sep))",
  "assert.equal(fs.readFileSync('hello.txt','utf8'),'hello from fixture\\n')",
  "const say = x => { console.log(JSON.stringify(x)) }",
  "const reply = (id, data) => say({ id,type:'response', success: true, data })",
  "require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {",
  "  const frame = JSON.parse(line)",
  "  if(frame.id==='pi-state') {",
  "    if(mode==='malformed') { console.error(caseHost); process.stdout.write('not-json '+caseHost+'\\n'); return }",
  "    if(mode==='rejected') { say({id:frame.id,success:false,error:caseHost}); return }",
  "    if(mode==='credential') { say({id:frame.id,blurb:marker}); return }",
  "    reply(frame.id,{ cwd:process.cwd(), sessionFile:process.env.HOME+'/output.jsonl' }); return",
  "  }",
  "  if(frame.id==='pi-models') { reply(frame.id, {models:[]}); return }",
  "  if(frame.id==='pi-commands') { reply(frame.id, {commands:[{name:'host-catalog',description:caseHost}]}); return }",
  "  reply(frame.id,{});",
  "  const final = {role:'assistant', stopReason:'stop',content:[{type:'text',text:'hello from fixture PI_WIRE_OK'}]}",
  "  say({type:'agent_end', messages:[{role:'system',timestamp:123, sections:{skills:caseHost}, toolsAdded:[caseHost]}, {role:'toolResult',toolName:'read',isError:false,content:[{type:'text',text:'hello from fixture'}]}, final]});",
  "  if(mode==='unsafe') say({type:'event', nested:JSON.stringify({endpoint:caseHost})});",
  "  say({type:'agent_settled',aborted:false});",
  "})"
].join('\n')

function invokeRecording(root, name, body, { auth = false } = {}) {
  const bin = mockExecutable(root, name, body)
  const agent = name === 'pi' ? 'pi' : 'antigravity'
  const destination = path.join(root, 'existing.jsonl')
  writeFileSync(destination, 'existing bytes\n')
  const formerHome = path.join(root, 'user-home')
  mkdirSync(formerHome)
  const env = {
    ...process.env,
    PATH: bin + path.delimiter + process.env.PATH,
    HOME: formerHome, USERPROFILE: formerHome, XDG_CONFIG_HOME: formerHome,
    GEMINI_HOME: formerHome, PI_CODING_AGENT_DIR: formerHome,
    OPENAI_API_KEY: 'inherited-key-not-for-fixtures',
    CONCLAVE_FIXTURE_OPENAI_API_KEY: exampleKey,
    GITHUB_TOKEN: 'inherited-token-not-for-fixtures',
    ANTHROPIC_API_KEY: 'inherited-key-not-for-fixtures'
  }
  const result = run(process.execPath, [recorder, '--agent', agent, '--out', destination, ...(auth ? ['--fixture-auth','openai'] : [])], { cwd: root, env })
  assert.equal(result.error?.code, undefined)
  return { result, destination, formerHome }
}

test('Pi recorder uses private scratch configuration, minimizes nested system and command catalogs, and preserves replay data', { skip: process.platform === 'win32' }, t => {
  const root = useTemp(t)
  const { result, destination, formerHome } = invokeRecording(root, 'pi', mockPi())
  succeeded(result)
  const saved = readFileSync(destination, 'utf8')
  for (const hidden of [privateUrl, exampleKey, formerHome, 'host-catalog']) assert.equal(saved.includes(hidden), false)
  assert.equal(existsSync(path.join(formerHome, 'output.jsonl')), false)
  assert.deepEqual(inspectFixture(saved, { wire: true }), [])
  const frames = saved.trim().split('\n').map(row => JSON.parse(JSON.parse(row).text))
  assert.deepEqual(frames.find(x => x.type === 'agent_end').messages[0], { role: 'system', timestamp: 123, sections: {}, toolsAdded: [] })
  assert.deepEqual(frames.find(x => x.id === 'pi-commands' && x.type === 'response').data.commands, [
    { name: 'fixture-review', description: 'Review a fixture diff.', source: 'skill' }
  ])
  assert.ok(saved.includes('/workspace/fixture'))
  assert.ok(saved.includes('/home/fixture/output.jsonl'))
  assert.equal(frames.at(-1).type, 'agent_settled')
})

for (const [mode, failure] of [
  ['malformed', /malformed protocol frame/], ['rejected', /rejected a recording request/],
  ['unsafe', /url-host-or-path/], ['credential', /emitted the fixture credential/]
]) {
  test('failed Pi capture keeps the destination intact and redacts ' + mode, { skip: process.platform === 'win32' }, t => {
    const auth = mode === 'credential'
    const { result, destination } = invokeRecording(useTemp(t), 'pi', mockPi({ mode, auth }), { auth })
    assert.equal(result.status, 1)
    assert.match(result.stderr, failure)
    for (const hidden of [privateUrl, exampleKey]) assert.equal((result.stdout + result.stderr).includes(hidden), false)
    assert.equal(readFileSync(destination, 'utf8'), 'existing bytes\n')
  })
}

test('Antigravity ending normally without the synthetic reply does not overwrite an existing fixture', { skip: process.platform === 'win32' }, t => {
  const { result, destination } = invokeRecording(useTemp(t), 'agy', [
    "const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');",
    "const profile = process.argv[process.argv.indexOf('--gemini-dir')+1]; assert.equal(profile, process.env.GEMINI_HOME)",
    "assert.equal(fs.existsSync(path.join(profile, 'antigravity-cli', 'cache', 'antigravity-keyring-unavailable')), true)",
    "require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {",
    " const frame = JSON.parse(line);",
    " if (frame.method==='authenticate') throw new Error('unexpected login')",
    " const result = frame.method==='session/new' ? {sessionId:'fixture-session'} : frame.method==='session/prompt' ? {stopReason:'end_turn'} : {};",
    " console.log(JSON.stringify({jsonrpc:'2.0',id:frame.id,result}));",
    "});"
  ].join('\n'))
  assert.equal(result.status, 1)
  assert.match(result.stderr, /did not complete the fixture prompt/)
  assert.equal(readFileSync(destination, 'utf8'), 'existing bytes\n')
})
