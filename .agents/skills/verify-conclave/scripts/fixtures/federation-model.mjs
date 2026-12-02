import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'

export const providerName = 'DeepSeek fixture'
export const providerKey = 'fixture-provider-key-lives-on-node-b'
export const modelNames = ['deepseek-flash', 'deepseek-reasoner']

export async function startModelEndpoint() {
  const requests = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.authorization !== `Bearer ${providerKey}`) {
      res.writeHead(401).end()
      return
    }
    try {
      const body = []
      for await (const chunk of req) body.push(chunk)
      const { model, messages, stream } = JSON.parse(Buffer.concat(body).toString())
      const prompt = messages.at(-1).content
      if (!modelNames.includes(model)) {
        res.writeHead(422).end()
        return
      }
      requests.push({ model, prompt, stream: Boolean(stream) })
      if (!stream) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'ok' } }]
        }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const content of ['Remote Pi: ', prompt]) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
        await delay(100)
      }
      res.end('data: [DONE]\n\n')
    } catch {
      res.writeHead(400).end()
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`
  return {
    requests,
    provider: {
      id: null, name: providerName, preset: 'custom', anthropic: null,
      openai: { chatUrl: baseUrl, responsesUrl: null },
      models: modelNames.map((id) => ({ id, label: id, contextWindow: 128_000, maxOutput: 4096, efforts: [] })),
      defaultModel: modelNames[0],
      smallModel: modelNames[1],
      agents: ['pi'],
      apiKey: providerKey
    },
    close: () => new Promise((resolve) => server.close(resolve))
  }
}
