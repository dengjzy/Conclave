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
  case 'upgrade':
    console.log('Fixture upgrade started')
    await setTimeout(2500)
    await writeFile(versionFile, '2.0.30')
    console.log('Fixture upgrade complete')
    break
  default:
    process.exitCode = 1
}
