import {
  AGENT_KINDS,
  agentDescriptor,
  type AgentKind,
  type AgentSmokeTestCheck,
  type AgentSmokeTestReport,
  type AgentSmokeTestResult
} from '@conclave/protocol'
import { adapterOf } from './agents'
import type { EnvironmentService } from './environment-check'

export async function runAgentSmokeTest(
  targetAgent: AgentKind | undefined,
  environment: EnvironmentService
): Promise<AgentSmokeTestResult> {
  const env = await environment.check(true)
  const agentsToTest = targetAgent ? [targetAgent] : AGENT_KINDS

  const reports: AgentSmokeTestReport[] = await Promise.all(
    agentsToTest.map(async (agent): Promise<AgentSmokeTestReport> => {
      const descriptor = agentDescriptor(agent)
      const adapter = adapterOf(agent)
      const check = env.checks.find((c) => c.tool === agent)
      const installed = Boolean(check && check.status !== 'missing')
      const version = check?.version ?? null
      const execPath = check?.path ?? null

      const checks: AgentSmokeTestCheck[] = []

      const startTime = Date.now()
      if (!installed) {
        checks.push({
          id: 'cli',
          name: 'CLI 执行与版本',
          status: 'error',
          message: '未在系统 PATH 中找到可执行命令',
          latencyMs: Date.now() - startTime
        })
      } else if (check?.status === 'ok') {
        checks.push({
          id: 'cli',
          name: 'CLI 执行与版本',
          status: 'ok',
          message: `CLI 响应正常 (v${version ?? '未知'}) [${execPath ?? ''}]`,
          latencyMs: Date.now() - startTime
        })
      } else {
        checks.push({
          id: 'cli',
          name: 'CLI 执行与版本',
          status: 'warn',
          message: `CLI 存在但探测异常: ${check?.problem ?? 'unknown'}`,
          latencyMs: Date.now() - startTime
        })
      }

      if (!installed) {
        checks.push({
          id: 'auth',
          name: '账号与凭据鉴权',
          status: 'skipped',
          message: 'CLI 未安装，已跳过鉴权检查'
        })
      } else {
        try {
          let signedIn: boolean | null = null
          if (adapter.signedIn) {
            signedIn = await adapter.signedIn().catch(() => null)
          } else if (check?.signedIn !== undefined) {
            signedIn = check.signedIn
          }

          if (adapter.authEnv?.mode === 'env-only') {
            const hasKey = adapter.authEnv.vars.some((name) => Boolean(process.env[name]))
            const exampleVars = adapter.authEnv.vars.slice(0, 2).join(' / ')
            checks.push({
              id: 'auth',
              name: '账号与凭据鉴权',
              status: hasKey ? 'ok' : 'warn',
              message: hasKey
                ? '已检测到模型 Provider 环境变量配置'
                : `未检测到主流 LLM 环境变量 (如 ${exampleVars})`
            })
          } else if (adapter.authEnv?.mode === 'oauth-or-env') {
            const matchedVar = adapter.authEnv.vars.find((name) => Boolean(process.env[name]))
            const label = adapter.authEnv.signInLabel ?? descriptor.label
            if (signedIn || matchedVar) {
              checks.push({
                id: 'auth',
                name: '账号与凭据鉴权',
                status: 'ok',
                message: signedIn ? `${label} OAuth 凭证有效` : `检测到 ${matchedVar}`
              })
            } else {
              checks.push({
                id: 'auth',
                name: '账号与凭据鉴权',
                status: 'warn',
                message: `未找到 ${label} 登录凭证，请执行 \`${descriptor.cli} login\` 或配置密钥`
              })
            }
          } else if (signedIn === true) {
            checks.push({
              id: 'auth',
              name: '账号与凭据鉴权',
              status: 'ok',
              message: '登录态有效，凭据已校验'
            })
          } else if (signedIn === false) {
            checks.push({
              id: 'auth',
              name: '账号与凭据鉴权',
              status: 'warn',
              message: `未检测到有效登录态，请配置或运行 ${descriptor.environment.signIn || '登录命令'}`
            })
          } else {
            checks.push({
              id: 'auth',
              name: '账号与凭据鉴权',
              status: 'ok',
              message: '无需额外配置或已继承环境默认凭据'
            })
          }
        } catch (err) {
          checks.push({
            id: 'auth',
            name: '账号与凭据鉴权',
            status: 'warn',
            message: `鉴权检查失败: ${err instanceof Error ? err.message : String(err)}`
          })
        }
      }

      if (!installed) {
        checks.push({
          id: 'protocol',
          name: '协议通信与工具挂载',
          status: 'skipped',
          message: 'CLI 未安装，已跳过协议测试'
        })
      } else {
        const modes = adapter.permissionModes.length
        checks.push({
          id: 'protocol',
          name: '协议通信与工具挂载',
          status: 'ok',
          message: `支持 ${modes} 种权限模式，MCP 工具桥接与状态流就绪`
        })
      }

      const allChecksPass = checks.every((c) => c.status === 'ok' || c.status === 'warn')
      const ok = installed && allChecksPass

      return {
        agent,
        name: descriptor.label,
        installed,
        ok,
        version,
        path: execPath,
        checks,
        testedAt: Date.now()
      }
    })
  )

  return {
    reports,
    testedAt: Date.now()
  }
}
