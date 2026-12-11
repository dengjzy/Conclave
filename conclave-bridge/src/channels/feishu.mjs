import { createDecipheriv, createHash } from 'node:crypto'
import { HttpError, decodeJson } from '../http.mjs'
import { matchSecret, postMessage } from './transport.mjs'

const api = 'https://open.feishu.cn/open-apis'
export function feishuChannel({ chatId, secret, appId, appSecret, encryptKey }, transport) {
  if (!chatId || !secret || !appId || !appSecret) throw new Error('Feishu requires chatId, secret, appId and appSecret')
  let token,
    expires = 0
  return {
    receive(headers, raw) {
      let event = decodeJson(raw)
      if (encryptKey) {
        try {
          const ciphertext = Buffer.from(event.encrypt, 'base64')
          const cipher = createDecipheriv(
            'aes-256-cbc',
            createHash('sha256').update(encryptKey).digest(),
            ciphertext.subarray(0, 16),
          )
          event = decodeJson(Buffer.concat([cipher.update(ciphertext.subarray(16)), cipher.final()]))
        } catch {
          throw new HttpError(400, 'Invalid Feishu encrypted event')
        }
      }
      if (encryptKey && event.type !== 'url_verification') {
        const time = headers['x-lark-request-timestamp']
        const nonce = headers['x-lark-request-nonce']
        const signature = createHash('sha256').update(`${time}${nonce}${encryptKey}`).update(raw).digest('hex')
        if (
          !nonce ||
          !/^\d+$/.test(time) ||
          Math.abs(Date.now() / 1000 - Number(time)) > 300 ||
          !matchSecret(signature, headers['x-lark-signature'])
        )
          throw new HttpError(401, 'Invalid Feishu signature')
      }
      if (!matchSecret(secret, event.header?.token ?? event.token))
        throw new HttpError(401, 'Invalid Feishu verification token')
      if (event.type === 'url_verification') return { challenge: event.challenge }
      if (event.header?.event_type !== 'im.message.receive_v1' || event.event?.sender?.sender_type !== 'user') return {}
      const message = event.event.message
      if (message?.message_type !== 'text' || message.chat_id !== chatId) return {}
      const { text } = decodeJson(Buffer.from(message.content))
      if (!text?.trim() || !event.header.event_id) throw new HttpError(400, 'Invalid Feishu text event')
      return { id: event.header.event_id, text }
    },
    async send(text) {
      if (!token || Date.now() >= expires) {
        const credentials = await postMessage(
          `${api}/auth/v3/tenant_access_token/internal`,
          { app_id: appId, app_secret: appSecret },
          undefined,
          transport,
        )
        if (credentials.code !== 0 || !credentials.tenant_access_token)
          throw new HttpError(502, 'Feishu authentication failed')
        token = credentials.tenant_access_token
        expires = Date.now() + Math.max(0, Number(credentials.expire) - 60) * 1000
      }
      const sent = await postMessage(
        `${api}/im/v1/messages?receive_id_type=chat_id`,
        { receive_id: chatId, msg_type: 'text', content: JSON.stringify({ text }) },
        token,
        transport,
      )
      if (sent.code !== 0) {
        token = undefined
        throw new HttpError(502, 'Feishu rejected the message')
      }
      return { messageId: sent.data.message_id }
    },
  }
}
