import { HttpError, decodeJson } from '../http.mjs'
import { matchSecret, postMessage } from './transport.mjs'

export function telegramChannel({ chatId, secret, botToken }, transport) {
  if (!botToken || !secret || !chatId) throw new Error('Telegram requires botToken, secret and chatId')
  return {
    receive(headers, raw) {
      if (!matchSecret(secret, headers['x-telegram-bot-api-secret-token']))
        throw new HttpError(401, 'Invalid Telegram secret')
      const update = decodeJson(raw)
      const message = update.message
      if (String(message?.chat?.id) !== chatId || message?.from?.is_bot || !message?.text?.trim()) return {}
      if (!Number.isSafeInteger(update.update_id)) throw new HttpError(400, 'Missing Telegram update ID')
      return { id: String(update.update_id), text: message.text }
    },
    async send(text) {
      const result = await postMessage(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        { chat_id: chatId, text },
        undefined,
        transport,
      )
      if (!result.ok) throw new HttpError(502, 'Telegram rejected the message')
      return { messageId: String(result.result.message_id) }
    },
  }
}
