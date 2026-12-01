import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { Rejection } from './rejection'

export async function readAuthorizedFile(source: string, roots: string[]): Promise<Buffer> {
  const canonical = await realpath(path.resolve(roots[0] ?? '.', source))
  const allowed = await Promise.all(roots.map((root) => realpath(root)))
  const within = (file: string) =>
    allowed.some((root) => {
      const relative = path.relative(root, file)
      return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
    })
  if (!within(canonical)) throw new Rejection('artifact-outside-workspace')
  const handle = await open(canonical, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
  try {
    const file = await handle.stat()
    if (!file.isFile()) throw new Rejection('artifact-not-file')
    if (process.platform === 'linux' && !within(await realpath(`/proc/self/fd/${handle.fd}`)))
      throw new Rejection('artifact-outside-workspace')
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}
