import { describe, expect, it } from 'vitest'
import { zcode } from './zcode-adapter'
import type { AgentLaunch } from '../agent-adapter'

const launch: AgentLaunch = { providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] }

describe('native ZCode launch after route retirement', () => {
  it('starts the native app server', () => {
    expect(zcode.command(launch)).toMatchObject({ command: 'zcode', args: ['app-server', '--stdio'] })
  })

  it('does not redirect ZCode’s data or credential paths', () => {
    const command = zcode.command(launch)
    expect(command.env ?? {}).not.toHaveProperty('ZCODE_DATA_BASE_DIR')
    expect(command.env ?? {}).not.toHaveProperty('ZCODE_PERSONAL_PROVIDER_CONFIG_FILE')
    expect(command.env ?? {}).not.toHaveProperty('ZCODE_CLI_CREDENTIALS_FILE')
  })

  it('no longer prepares a stage-local copy of credentials', () => {
    expect(zcode.launch).toBeUndefined()
  })
})
