import { describe, expect, it } from 'vitest'
import { launchEnvironment } from './launch-environment'

describe('daemon launch environment', () => {
  it.each([['Path', 'PATH'], ['PATH', 'Path']])('overrides inherited %s with Core %s on Windows', (inheritedKey, coreKey) => {
    const inherited = { [inheritedKey]: 'C:\\Windows', Ssh_Tty: 'daemon', KEEP: 'value' }
    const overrides = { [coreKey]: 'C:\\Agent;C:\\Windows', SSH_TTY: 'core' }
    expect(launchEnvironment(inherited, overrides, [], 'win32')).toEqual({
      PATH: 'C:\\Agent;C:\\Windows', SSH_TTY: 'core', KEEP: 'value'
    })
    expect(launchEnvironment(inherited, overrides, ['ssh_tty'], 'win32')).toEqual({
      PATH: 'C:\\Agent;C:\\Windows', KEEP: 'value'
    })
  })

  it('retains case-sensitive overrides and removals on POSIX', () => {
    expect(launchEnvironment({ Path: 'preserve', PATH: '/bin', ssh_tty: 'keep' }, { PATH: '/agent:/bin', SSH_TTY: 'drop' }, ['SSH_TTY'], 'linux'))
      .toEqual({ Path: 'preserve', PATH: '/agent:/bin', ssh_tty: 'keep' })
  })
})
