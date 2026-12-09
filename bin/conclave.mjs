#!/usr/bin/env node
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { daemonSocketPath } from '../packages/protocol/src/node/daemon-endpoint.mjs'
import { daemonLaunch } from '../scripts/daemon-launch.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const bundled = existsSync(path.join(ROOT, 'runtime/node'))

// Node's --env-file never overrides an inherited PATH; autostart carries the captured one separately.
if (process.env.CONCLAVE_AUTOSTART_PATH) process.env.PATH = process.env.CONCLAVE_AUTOSTART_PATH

const coreEntry = bundled ? ['packages/core/dist/main.mjs'] : ['--import', 'tsx', 'packages/core/src/main.ts']

function conclaveHome() {
  return process.env.CONCLAVE_HOME ? path.resolve(process.env.CONCLAVE_HOME) : path.join(os.homedir(), '.conclave')
}

function conclavePaths(home = conclaveHome()) {
  return {
    home,
    coreEndpoint: path.join(home, 'core.json'),
    daemonSocket: daemonSocketPath(home)
  }
}

async function readCoreEndpoint(home = conclaveHome()) {
  try {
    const file = path.join(home, 'core.json')
    const text = await readFile(file, 'utf8')
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function removeCoreEndpoint(pid, home = conclaveHome()) {
  try {
    const file = path.join(home, 'core.json')
    const current = await readCoreEndpoint(home)
    if (!pid || current?.pid === pid) {
      await rm(file, { force: true })
    }
  } catch {}
}

function probeSocket(socketPath) {
  return new Promise((resolve) => {
    const socket = net.connect(socketPath)
    socket.setTimeout(1000, () => {
      socket.destroy()
      resolve(false)
    })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      resolve(false)
    })
  })
}

function getLanIp() {
  const interfaces = os.networkInterfaces()
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address
      }
    }
  }
  return null
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function startServer(args) {
  let targetPort = 43551
  let targetHost = process.env.CONCLAVE_HOST ?? '127.0.0.1'
  let openBrowser = false
  let withDaemon = true

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) {
      targetPort = Number(args[i + 1])
      i++
    } else if (args[i] === '--host') {
      const next = args[i + 1]
      targetHost = (next && !next.startsWith('-')) ? next : '0.0.0.0'
      if (next && !next.startsWith('-')) i++
    } else if (args[i] === '--open') {
      openBrowser = true
    } else if (args[i] === '--no-daemon') {
      withDaemon = false
    }
  }

  if (process.env.CONCLAVE_PORT) targetPort = Number(process.env.CONCLAVE_PORT)
  else if (process.env.PORT) targetPort = Number(process.env.PORT)

  // The source launcher bypasses core's package script, which normally builds this asset.
  const dshRuntime = path.join(ROOT, bundled ? 'packages/core/dist/plugins/dsh/runtime.tgz' : 'packages/dsh-runtime/dist/runtime.tgz')
  if (!existsSync(dshRuntime)) {
    if (bundled) throw new Error('Conclave 节点归档缺少 DeepSeek Harness 运行时，请重新解压。')
    console.log('[conclave] 未检测到 DeepSeek Harness 运行时，正在构建...')
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-plugins.mjs')], { cwd: ROOT, stdio: 'inherit' })
  }

  const webDist = path.join(ROOT, 'packages/web/dist/index.html')
  if (!existsSync(webDist)) {
    if (bundled) throw new Error('Conclave 节点归档缺少 Web 静态资源，请重新解压。')
    console.log('[conclave] 未检测到 Web 编译资源，正在执行首次生产构建...')
    const webRoot = path.join(ROOT, 'packages/web')
    const webRequire = createRequire(path.join(webRoot, 'package.json'))
    const vite = path.join(path.dirname(webRequire.resolve('vite/package.json')), 'bin/vite.js')
    execFileSync(process.execPath, [vite, 'build'], { cwd: webRoot, stdio: 'inherit' })
  }

  const paths = conclavePaths()
  if (withDaemon) {
    const daemonLive = await probeSocket(paths.daemonSocket)
    if (!daemonLive) {
      const daemon = daemonLaunch(ROOT, process.env, { requireRust: bundled })
      console.log(`[conclave] 正在拉起 Conclave 守护进程 (${daemon.backend})...`)
      const daemonProc = spawn(daemon.command, [...daemon.args, '--reuse-existing'], {
        cwd: ROOT,
        detached: true,
        stdio: 'ignore'
      })
      let launchError
      daemonProc.on('error', (error) => { launchError = error })
      daemonProc.unref()

      // Wait up to 5s for daemon socket
      let ready = false
      for (let attempt = 0; attempt < 25; attempt++) {
        await new Promise((r) => setTimeout(r, 200))
        if (launchError) throw launchError
        if (await probeSocket(paths.daemonSocket)) {
          ready = true
          break
        }
      }
      if (ready) {
        console.log('[conclave] Conclave Daemon 守护进程就绪')
      } else {
        console.warn('[conclave] 守护进程启动超时，尝试继续启动 Core...')
      }
    } else {
      console.log('[conclave] Daemon 守护进程已就绪 (复用已有连接)')
    }
  }

  console.log(`[conclave] 正在启动 Conclave Core (端口: ${targetPort}, 监听: ${targetHost})...`)
  const coreArgs = [...coreEntry, '--port', String(targetPort), '--host', targetHost]
  const coreProc = spawn(process.execPath, coreArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...(bundled ? { CONCLAVE_MCP_JS: path.join(ROOT, 'packages/core/dist/mcp-main.mjs') } : {}),
      CONCLAVE_PORT: String(targetPort),
      CONCLAVE_HOST: targetHost
    }
  })

  if (openBrowser) {
    setTimeout(async () => {
      const endpoint = await readCoreEndpoint()
      if (endpoint?.port) {
        const url = `http://127.0.0.1:${endpoint.port}/conclave?token=${endpoint.token}`
        const openCmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open'
        spawn(openCmd, [url], { detached: true, stdio: 'ignore' }).unref()
      }
    }, 1500)
  }

  const handleExit = (signal) => {
    if (coreProc.pid) {
      try {
        process.kill(coreProc.pid, signal)
      } catch {}
    }
  }

  process.on('SIGINT', () => handleExit('SIGINT'))
  process.on('SIGTERM', () => handleExit('SIGTERM'))

  coreProc.on('exit', (code) => {
    process.exit(code ?? 0)
  })
}

async function stopServer() {
  const paths = conclavePaths()
  const endpoint = await readCoreEndpoint()
  let stoppedCore = false

  if (endpoint?.pid && isPidAlive(endpoint.pid)) {
    console.log(`[conclave] 发现正在运行的 Core 进程 (PID: ${endpoint.pid})，正在发送停止信号...`)
    try {
      process.kill(endpoint.pid, 'SIGTERM')
      stoppedCore = true
    } catch {}
    await removeCoreEndpoint(endpoint.pid)
  } else if (endpoint) {
    await removeCoreEndpoint(endpoint.pid)
  }

  const daemonLive = await probeSocket(paths.daemonSocket)
  if (daemonLive) {
    console.log(`[conclave] Daemon 守护进程仍在监听 (${paths.daemonSocket})`)
  }

  if (stoppedCore) {
    console.log('[conclave] Conclave Core 进程已成功停止')
  } else {
    console.log('[conclave] 未发现运行中的 Conclave Core 进程')
  }
}

async function checkStatus() {
  const paths = conclavePaths()
  const endpoint = await readCoreEndpoint()
  const daemonLive = await probeSocket(paths.daemonSocket)
  const lanIp = getLanIp()

  console.log('\n=== Conclave 状态概览 ===')
  console.log(`版本: ${pkg.version}`)
  console.log(`数据目录: ${paths.home}`)

  console.log('\n[Daemon 守护进程]')
  if (daemonLive) {
    console.log(`  状态: 🟢 运行中`)
    console.log(`  Socket: ${paths.daemonSocket}`)
  } else {
    console.log(`  状态: ⚪ 未运行`)
  }

  console.log('\n[Core 协调内核]')
  if (endpoint && isPidAlive(endpoint.pid)) {
    console.log(`  状态: 🟢 运行中 (PID: ${endpoint.pid})`)
    console.log(`  端口: ${endpoint.port}`)
    console.log(`  Local:   http://127.0.0.1:${endpoint.port}/conclave${bundled ? '' : `?token=${endpoint.token}`}`)
    if (lanIp && !bundled) {
      console.log(`  Network: http://${lanIp}:${endpoint.port}/conclave?token=${endpoint.token}`)
    }
  } else {
    console.log(`  状态: ⚪ 未运行`)
  }

  const webDist = path.join(ROOT, 'packages/web/dist/index.html')
  console.log('\n[Web 静态包]')
  console.log(`  状态: ${existsSync(webDist) ? '🟢 已编译' : '🟡 未编译 (首次 start 会自动构建)'}`)
  console.log()
}

async function runDoctor() {
  console.log('\n=== Conclave Agent 连通性健康自检 (Doctor) ===\n')
  try {
    execFileSync(process.execPath, bundled ? ['scripts/run-doctor.mjs'] : ['--import', 'tsx', 'scripts/run-doctor.mjs'], { cwd: ROOT, stdio: 'inherit' })
  } catch (err) {
    console.error('[conclave] 执行体检时出错:', err.message)
  }
}

function printHelp() {
  console.log(`
Conclave - 异构多智能体协作与代码编排平台 (v${pkg.version})

用法:
  conclave <命令> [选项]

会话命令:
  agents [--node ID] [--all-nodes] [--refresh] [--json]   查看 Agent 安装与就绪状态
  ls [--node ID] [--all] [--json]           列出会话，默认隐藏已归档会话
  ask --agent AGENT [启动选项] [等待选项] [--] [PROMPT]
  send ID [等待选项] [--] [MESSAGE]
  wait ID [--stream] [--progress] [--timeout SEC] [--json]
  read ID [--limit N] [--json]             读取最近的消息 (默认: 20)
  handoff ID --to AGENT [启动选项] [--stop] [等待选项] [--] [NOTE]
  stop ID [--json]                        停止指定会话的 Agent

启动选项: --node ID --dir PATH (可重复) --mode MODE --model MODEL --effort EFFORT
  MODE: readOnly | plan | ask | autoEdit | bypass
等待选项: --no-wait --stream --progress --timeout SEC (默认: 180) --json
  wait 等待当前回合结束。空闲会话立即返回最近的回复。
  --progress 将启动和运行进度写到标准错误。
  ask 和 send 支持从标准输入读入正文，可用 - 作为正文参数。
  agents 的 --refresh 用于重新探测本机 Agent。

服务命令:
  start     一键启动 Conclave (包含守护进程、内核及自托管 Web UI)
  stop      优雅停止运行中的 Conclave Core
  status    检查 Conclave 守护进程、内核状态与访问地址
  doctor    运行本地 Agent 连通性与健康体检 (Smoke Test)
  node-pack [--out FILE]                   打包 Linux x86-64 节点 (源码工作树)
  node autostart enable|disable|status [--json] [--dry-run]
                                           管理当前 CONCLAVE_HOME 的开机自启，不打断运行中的服务
  zero-gcc [ARCHIVE]                       隔离检查归档的 Core、Daemon 和 PTY
  node-pair ID LABEL URL                   从标准输入读取 Token 并配对 Core 节点
  help      显示此帮助信息

start 选项:
  --port <端口>    指定 Core 服务监听端口 (默认: 43551)
  --host [IP]      指定绑定地址 (默认: 127.0.0.1；不带 IP 或 0.0.0.0 允许局域网/手机访问)
  --open           启动完成后自动在默认浏览器中打开 Web UI
  --no-daemon      不拉起 Daemon 守护进程 (用于单独调试 Core)
`)
}

async function main() {
  const args = process.argv.slice(2)
  const command = args[0]

  switch (command) {
    case 'start':
      await startServer(args.slice(1))
      break
    case 'agents':
    case 'ls':
    case 'ask':
    case 'send':
    case 'wait':
    case 'read':
    case 'handoff':
    case 'stop': {
      if (command === 'stop' && args.length === 1) {
        await stopServer()
        break
      }
      try {
        const { runAgentCli } = await import('../scripts/agent-cli.mjs')
        await runAgentCli(conclaveHome(), command, args.slice(1))
      } catch (error) {
        console.error(`[conclave] ${error instanceof Error ? error.message : String(error)}`)
        process.exitCode = 1
      }
      break
    }
    case 'status':
      await checkStatus()
      break
    case 'doctor':
    case 'test':
      await runDoctor()
      break
    case 'node': {
      const script = 'scripts/node-autostart.mjs'
      try {
        execFileSync(process.execPath, [...(bundled ? [] : ['--import', 'tsx']), script, ...args.slice(2)], { cwd: ROOT, stdio: 'inherit' })
      } catch (error) {
        process.exitCode = typeof error.status === 'number' ? error.status : 1
      }
      break
    }
    case 'node-pack': {
      if (bundled) throw new Error('请从源码工作树打包节点。')
      const { packNode } = await import('../scripts/pack-node.mjs')
      await packNode(args.slice(1))
      break
    }
    case 'zero-gcc': {
      const { zeroGcc } = await import('../scripts/zero-gcc.mjs')
      await zeroGcc(args.slice(1))
      break
    }
    case 'node-pair': {
      const { pairNode } = await import('../scripts/node-pair.mjs')
      await pairNode(conclaveHome(), args.slice(1))
      break
    }
    case '--version':
    case '-v':
    case 'version':
      console.log(`Conclave v${pkg.version}`)
      break
    case 'help':
    case '--help':
    case '-h':
    default:
      printHelp()
      break
  }
}

main().catch((err) => {
  console.error('[conclave] 异常退出:', err)
  process.exit(1)
})
