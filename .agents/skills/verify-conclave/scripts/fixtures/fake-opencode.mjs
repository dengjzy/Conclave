#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'

const versionFile = new URL('./opencode.version', import.meta.url)
switch (process.argv[2]) {
  case '--version':
    console.log(await readFile(versionFile, 'utf8').catch(() => '2.0.29'))
    break
  case '--help':
    console.log('Commands: upgrade')
    break
  case 'api':
    console.log(await readFile(new URL('./catalog.json', import.meta.url), 'utf8').catch(() => '{"data":[]}'))
    break
  case 'upgrade':
    process.stdout.write('\x1b[36mFixture upgrade started\x1b[0m\nold progress\rchecking installation\n')
    await setTimeout(2500)
    await writeFile(versionFile, '2.0.30')
    console.log('Fixture upgrade complete')
    break
  default:
    process.exitCode = 1
}
