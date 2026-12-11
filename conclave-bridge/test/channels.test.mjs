import assert from 'node:assert/strict'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import { verifyGithubWebhook } from '../src/channels/github.mjs'
import { telegramChannel } from '../src/channels/telegram.mjs'
import { feishuChannel } from '../src/channels/feishu.mjs'

test('GitHub signs the original bytes, with a fixed-size HMAC digest', () => {
  const secret = "It's a Secret to Everybody"
  const body = Buffer.from('Hello, World!')
  const signature = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17'
  verifyGithubWebhook(secret, signature, body)
  for (const invalid of [undefined, 'bad', 'sha1=a', signature.slice(0, -1)]) {
    assert.throws(() => verifyGithubWebhook(secret, invalid, body), { status: 401 })
  }
  assert.throws(() => verifyGithubWebhook(secret, signature, Buffer.concat([body, Buffer.from('\n')])), { status: 401 })
})

test('Telegram matches the configured chat and authenticated update, and sends only to that chat', async () => {
  const telegram = telegramChannel(
    { chatId: '42', secret: 'webhook-secret', botToken: 'test-token' },
    async (url, request) => {
      assert.equal(url, 'https://api.telegram.org/bottest-token/sendMessage')
      assert.deepEqual(JSON.parse(request.body), { chat_id: '42', text: 'Done' })
      return Response.json({ ok: true, result: { message_id: 9 } })
    },
  )
  const update = (id) => Buffer.from(JSON.stringify({ update_id: 1, message: { chat: { id }, text: 'Task' } }))
  assert.throws(() => telegram.receive({}, update(42)), { status: 401 })
  const headers = { 'x-telegram-bot-api-secret-token': 'webhook-secret' }
  assert.deepEqual(telegram.receive(headers, update(41)), {})
  assert.deepEqual(telegram.receive(headers, update(42)), { id: '1', text: 'Task' })
  assert.deepEqual(await telegram.send('Done'), { messageId: '9' })
})

test('Feishu handles verified URL challenges, encrypted signed events, private chat routing and tenant token reuse', async () => {
  const options = { chatId: 'chat', secret: 'token', appId: 'app', appSecret: 'secret', encryptKey: 'encrypt' }
  const calls = []
  const feishu = feishuChannel(options, async (url, request) => {
    calls.push(url)
    if (url.endsWith('/internal')) return Response.json({ code: 0, tenant_access_token: 'bearer', expire: 60 * 60 })
    assert.equal(request.headers.Authorization, 'Bearer bearer')
    assert.deepEqual(JSON.parse(request.body), { receive_id: 'chat', msg_type: 'text', content: '{"text":"Ready"}' })
    return Response.json({ code: 0, data: { message_id: 'sent' } })
  })
  function encrypted(payload) {
    const iv = randomBytes(16)
    const cipher = createCipheriv('aes-256-cbc', createHash('sha256').update('encrypt').digest(), iv)
    return Buffer.from(
      JSON.stringify({
        encrypt: Buffer.concat([iv, cipher.update(JSON.stringify(payload)), cipher.final()]).toString('base64'),
      }),
    )
  }
  assert.deepEqual(feishu.receive({}, encrypted({ token: 'token', type: 'url_verification', challenge: 'proof' })), {
    challenge: 'proof',
  })
  const raw = encrypted({
    header: { token: 'token', event_type: 'im.message.receive_v1', event_id: '1' },
    event: {
      sender: { sender_type: 'user' },
      message: { chat_id: 'chat', message_type: 'text', content: '{"text":"Build"}' },
    },
  })
  assert.throws(() => feishu.receive({}, raw), { status: 401 })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = createHash('sha256')
    .update(timestamp + 'nonceencrypt')
    .update(raw)
    .digest('hex')
  assert.deepEqual(
    feishu.receive(
      { 'x-lark-request-timestamp': timestamp, 'x-lark-request-nonce': 'nonce', 'x-lark-signature': signature },
      raw,
    ),
    { id: '1', text: 'Build' },
  )
  await feishu.send('Ready')
  await feishu.send('Ready')
  assert.equal(calls.length, 3)
})

test('HTTP intake verifies raw GitHub bytes before parsing and deduplicates Telegram deliveries', async () => {
  const { createHmac } = await import('node:crypto')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createBridgeServer } = await import('../src/server.mjs')
  const { openStore } = await import('../src/store.mjs')
  const dir = await mkdtemp(join(tmpdir(), 'ccb-channel-routes-'))
  const store = openStore()
  const server = createBridgeServer({
    store,
    config: {
      token: 'test',
      workspaceRoots: [dir],
      conclaveHome: dir,
      connectors: { issues: { kind: 'github', dir, taskStatus: 'backlog', webhookSecret: 'github secret' } },
      channels: {
        chat: { kind: 'telegram', chatId: '42', secret: 'hook', botToken: 'local-fixture', projectDir: dir },
      },
    },
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port
  async function post(path, body, headers) {
    return fetch(url + path, { method: 'POST', body, headers })
  }
  try {
    const raw = '{ "issue": {"number":2, "title":"Summary", "html_url":"https://example.org/owner/repo/issues/2"} }'
    const signature = 'sha256=' + createHmac('sha256', 'github secret').update(raw).digest('hex')
    assert.equal((await post('/hooks/intake/issues', raw, { 'x-hub-signature-256': signature })).status, 201)
    assert.equal((await post('/hooks/intake/issues', raw + ' ', { 'x-hub-signature-256': signature })).status, 401)
    const message = JSON.stringify({ update_id: 91, message: { chat: { id: 42 }, text: 'Chat task' } })
    for (let i = 0; i < 2; i++)
      assert.equal(
        (await post('/hooks/channels/chat', message, { 'x-telegram-bot-api-secret-token': 'hook' })).status,
        200,
      )
    assert.equal(store.listTasks().filter((task) => task.external_id === 'channel:chat:91').length, 1)
    assert.equal((await post('/api/channels/chat/send', '{"text":"Forbidden"}', {})).status, 401)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})
