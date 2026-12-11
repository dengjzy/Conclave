import type { HostAdapter } from './adapter'

const key = 'bridge.session'
function address(raw: string) {
  const url = new URL(raw)
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('无效的网页地址')
  return url
}
export const webHost: HostAdapter = {
  token: () => sessionStorage.getItem(key) ?? '',
  async login(token) {
    const response = await fetch('/api/tasks', { headers: { Authorization: 'Bearer ' + token } })
    await response.arrayBuffer()
    if (!response.ok) throw new Error('登录失败，请检查 Bridge Token')
    sessionStorage.setItem(key, token)
  },
  logout() {
    sessionStorage.removeItem(key)
  },
  async request<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
    const res = await fetch('/api/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + this.token(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const value = await res.json()
    if (!res.ok) throw new Error(value.error || '请求失败')
    return value
  },
  subscribe(changed, connected) {
    const controller = new AbortController()
    const stream = async () => {
      let backoff = 300
      while (!controller.signal.aborted) {
        try {
          const res = await fetch('/api/events', {
            headers: { Authorization: 'Bearer ' + this.token() },
            signal: controller.signal,
          })
          if (!res.ok || !res.body) throw new Error('SSE unavailable')
          connected(true)
          changed()
          backoff = 300
          const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
          let buffered = ''
          try {
            while (true) {
              const chunk = await reader.read()
              if (chunk.done) break
              buffered += chunk.value
              let end = buffered.indexOf('\n\n')
              while (end >= 0) {
                if (/^data:/m.test(buffered.slice(0, end))) changed()
                buffered = buffered.slice(end + 2)
                end = buffered.indexOf('\n\n')
              }
            }
          } finally {
            reader.releaseLock()
          }
        } catch {
          /* Retry after network changes or a Bridge restart. */
        }
        if (controller.signal.aborted) return
        connected(false)
        await new Promise((resolve) => setTimeout(resolve, backoff))
        backoff = Math.min(backoff * 2, 10000)
      }
    }
    void stream()
    return () => controller.abort()
  },
  lineUrl(base, id) {
    const url = address(base)
    url.hash = '/line/' + encodeURIComponent(id)
    return url.href
  },
  openExternal(raw) {
    window.open(address(raw).href, '_blank', 'noopener,noreferrer')
  },
  notify(title) {
    if ('Notification' in window && Notification.permission === 'granted') new Notification(title)
  },
  setUnread(count) {
    document.title = (count ? '(' + count + ') ' : '') + 'Conclave Bridge'
    const badge = count ? navigator.setAppBadge?.(count) : navigator.clearAppBadge?.()
    void badge?.catch(() => {})
  },
  async chooseDirectory(allowed, current) {
    const path = window.prompt('输入项目目录的完整路径。可用工作区：\n' + allowed.join('\n'), current ?? allowed[0] ?? '')
    return path?.trim() || undefined
  },
}
