import net from 'node:net'

export function requestDaemon(socketPath, method, params = {}, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath)
    let buffer = ''
    let settled = false
    const finish = (error, result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (error) reject(error)
      else resolve(result)
    }
    const timer = setTimeout(() => finish(new Error(`Daemon ${method} timed out`)), timeoutMs)
    timer.unref()
    socket.setEncoding('utf8')
    socket.once('error', (error) => finish(error))
    socket.once('close', () => finish(new Error(`Daemon closed before answering ${method}`)))
    socket.once('connect', () => socket.write(`${JSON.stringify({ id: 1, method, params })}\n`))
    socket.on('data', (chunk) => {
      buffer += chunk
      let newline
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (!line.trim()) continue
        try {
          const message = JSON.parse(line)
          if (message.id !== 1) continue
          finish(message.error ? new Error(message.error) : null, message.result)
          return
        } catch (error) {
          finish(error)
          return
        }
      }
    })
  })
}
