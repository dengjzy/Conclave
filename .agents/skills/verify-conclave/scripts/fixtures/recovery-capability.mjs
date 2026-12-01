import { createHash } from 'node:crypto'
import { access, appendFile, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const [operation, folder, barrier] = process.argv.slice(2)
let body = ''
for await (const chunk of process.stdin) body += chunk
const params = JSON.parse(body)
if (operation === 'report') {
  await writeFile(path.join(folder, 'final-report'), await readFile(params.log))
} else {
  const firmware = operation === 'build'
  const outputName = firmware ? 'fw_image' : 'test_log'
  let text = 'firmware'
  if (firmware && barrier === 'wait-for-release') {
    const deadline = Date.now() + 90_000
    while (!await access(path.join(folder, 'build-release')).then(() => true, () => false)) {
      if (Date.now() >= deadline) throw new Error('Timed out waiting for the simulated node release')
      await delay(50)
    }
  }
  if (!firmware) {
    await appendFile(path.join(folder, 'flashes'), params.image + '\n')
    while (
      !(await readFile(path.join(folder, 'release-board')).then(
        () => true,
        () => false
      ))
    )
      await delay(25)
    text = (await readFile(params.image, 'utf8')) + ' verified'
  }
  const uriOrPath = path.join(folder, outputName)
  await writeFile(uriOrPath, text)
  const digest = createHash('sha256').update(text).digest('hex')
  console.log(
    JSON.stringify({
      outputs: [{ outputName, kind: firmware ? 'file' : 'log_bundle', uriOrPath, digest, title: outputName }]
    })
  )
}
