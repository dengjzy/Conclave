import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DSH_CONFIG_ENV } from '@conclave/protocol'
import type { AgentLaunch } from '../agent-adapter'
import { dshCommand, dshRuntimeConfig } from './dsh-command'
import { DSH_OVERLAY, dshCompatible, dshInstallation } from './dsh-cli'

const launch: AgentLaunch = { providerSessionId: null, resume: false, handoffPath: null, extraProjects: ['/extra'] }
afterEach(() => vi.unstubAllEnvs())

describe('DSH launch configuration', () => {
  it.each([
    [undefined, '--report-exclude-network'],
    ['', '--report-exclude-network'],
    ['--trace-warnings', '--trace-warnings --report-exclude-network'],
    ['--report-exclude-network --trace-warnings', '--report-exclude-network --trace-warnings'],
    ['"--report-exclude-network" --trace-warnings', '"--report-exclude-network" --trace-warnings'],
    ['--report-exclude-network --no-report-exclude-network', '--report-exclude-network --no-report-exclude-network --report-exclude-network']
  ])('disables report network diagnostics without changing the inherited options %s', (inherited, expected) => {
    vi.stubEnv('NODE_OPTIONS', inherited)
    const command = dshCommand(launch)
    expect(command.env?.NODE_OPTIONS).toBe(expected)
    expect(process.env.NODE_OPTIONS).toBe(inherited)
    const enabled = execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.report.excludeNetwork))'], {
      env: { ...process.env, ...command.env }, encoding: 'utf8', timeout: 5000
    })
    expect(enabled).toBe('true')
  })

  it('preserves account options in the child environment', () => {
    const command = dshCommand({ ...launch, account: { id: 'own', env: { DSH_HOME: '/native' } } })
    expect(command.env).toMatchObject({ DSH_HOME: '/native' })
    expect(command.args).toEqual(['--profile', 'conclave'])
  })

  it('leaves initial model selection to the native profile', () => {
    const command = dshCommand(launch)
    expect(JSON.parse(command.env?.[DSH_CONFIG_ENV] ?? '{}')).not.toHaveProperty('initialModel')
    expect(command.env).not.toHaveProperty('CONCLAVE_MODEL_PROVIDER_KEY')
  })

  it('applies the skills overlay without an injected llm configuration', () => {
    expect(DSH_OVERLAY).toContain('customSkillDirs')
    expect(DSH_OVERLAY).not.toContain('llm-pi-ai')
  })

  it('locks planning and read-only stages and gives the knowledge base only its configured access', () => {
    expect(dshRuntimeConfig({ ...launch, planOnly: { dirs: ['/project', '/extra'] }, allowBypass: true, preferred: { permissionMode: 'bypass' } })).toMatchObject({ mode: 'plan', lock: 'plan', allowBypass: false, noEdit: ['/project', '/extra'] })
    expect(dshRuntimeConfig({ ...launch, readOnly: { dirs: ['/project'] }, preferred: { permissionMode: 'acceptEdits' } })).toMatchObject({ mode: 'readOnly', lock: 'readOnly' })
    expect(dshRuntimeConfig({ ...launch, references: ['/vault'] })).toMatchObject({ workDirs: ['/extra'], noEdit: ['/vault'] })
    expect(dshRuntimeConfig({ ...launch, extraProjects: ['/extra', '/vault'] })).toMatchObject({ workDirs: ['/extra', '/vault'], noEdit: [] })
  })

  it('accepts the minimum version and above, and offers the matching installation on each host platform', () => {
    expect(dshCompatible('0.2.1-rc.2')).toBe(true)
    expect(dshCompatible('0.2.1')).toBe(true)
    expect(dshCompatible('0.3.0')).toBe(true)
    expect(dshCompatible('0.2.0')).toBe(false)
    expect(dshCompatible('0.2.1-rc.1')).toBe(false)
    expect(dshCompatible(null)).toBe(false)
    expect(dshInstallation('win32')).toMatchObject({ agent: 'dsh', shell: 'powershell', command: expect.stringContaining('@0.2.2-rc.1') })
    expect(dshInstallation('linux')?.shell).toBe('bash')
    expect(dshInstallation('freebsd')).toBeNull()
  })
})
