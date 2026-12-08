import { readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { NativeSessions } from '../../native-session'
import { sessionStorageRoot, storedSessionPath } from '../../native-session-files'
import { Rejection } from '../../rejection'

const ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

export function freehandHome(env = process.env): string {
  return env.FREEHAND_HOME || path.join(os.homedir(), '.freehand')
}

async function verifySessionId(root: string, directory: string, id: string): Promise<void> {
  const file = await storedSessionPath(root, path.join(directory, 'session.json'))
  if (!file) return
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
    throw error
  }
  const metadata: unknown = JSON.parse(text)
  if (metadata && typeof metadata === 'object' && 'id' in metadata && typeof metadata.id === 'string' && metadata.id !== id) {
    throw new Error('Freehand 会话标识不匹配')
  }
}

export function freehandNativeSessions(home = () => freehandHome()): NativeSessions {
  return {
    capture: (target) => ({ ...target, home: path.resolve(target.home ?? home()) }),
    resolve: async ({ providerSessionId: id, cwd, home: selected }) => {
      if (!ID.test(id)) throw new Rejection('native-session-id-invalid', 'Freehand 会话标识无效')
      const root = await sessionStorageRoot(selected ?? home())
      const sessionDir = await storedSessionPath(root, path.join(root, 'sessions', id))
      const traceDir = await storedSessionPath(root, path.join(root, 'trace', id))
      if (!sessionDir && !traceDir) return null
      if (sessionDir) await verifySessionId(root, sessionDir, id)
      return { id, root, locator: id, cwd }
    },
    children: async () => [],
    remove: async (session) => {
      const { id, root, locator } = session
      if (!ID.test(id) || locator !== id) throw new Rejection('native-session-id-invalid')
      const sessionDir = await storedSessionPath(root, path.join(root, 'sessions', id))
      if (sessionDir) {
        await verifySessionId(root, sessionDir, id)
        await rm(sessionDir, { recursive: true, force: true })
      }
      const traceDir = await storedSessionPath(root, path.join(root, 'trace', id))
      if (traceDir) await rm(traceDir, { recursive: true, force: true })
    }
  }
}
