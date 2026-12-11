export interface HostAdapter {
  token(): string
  login(token: string): Promise<void>
  logout(): void
  request<T>(path: string, body?: unknown, method?: string): Promise<T>
  subscribe(changed: () => void, connected: (online: boolean) => void): () => void
  lineUrl(base: string, id: string): string
  openExternal(url: string): void
  notify(title: string): void
  setUnread(count: number): void
  chooseDirectory(allowed: string[], current?: string): Promise<string | undefined>
}
