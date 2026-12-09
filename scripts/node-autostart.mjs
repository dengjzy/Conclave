import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { AUTOSTART_MARKER, autostartStatus, detectSystemd, disableAutostart, enableAutostart } from '../packages/core/src/node-autostart.ts'

const execute = promisify(execFile)
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const ACTIONS = new Set(['enable', 'disable', 'status'])
const FLAGS = new Set(['--json', '--dry-run', '--help', '-h'])

async function executeCommand(argv) {
  const [file, ...args] = argv
  try {
    const result = await execute(file, args, { env: process.env, timeout: 20_000, maxBuffer: 256 * 1024, windowsHide: true })
    return { code: 0, stdout: result.stdout, stderr: result.stderr }
  } catch (error) {
    return {
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: typeof error.stdout === 'string' ? error.stdout : '',
      stderr: typeof error.stderr === 'string' ? error.stderr : error instanceof Error ? error.message : String(error),
      missing: error.code === 'ENOENT'
    }
  }
}

function resolveHome() {
  return process.env.CONCLAVE_HOME ? path.resolve(process.env.CONCLAVE_HOME) : path.join(os.homedir(), '.conclave')
}

function userName() {
  try {
    return os.userInfo().username
  } catch {
    return undefined
  }
}

async function options(conclaveHome) {
  const platform = process.platform
  const run = executeCommand
  return {
    platform,
    home: os.homedir(),
    conclaveHome,
    env: process.env,
    execPath: process.execPath,
    cliPath: path.join(ROOT, 'bin', 'conclave.mjs'),
    run,
    systemd: platform === 'linux' ? await detectSystemd(run) : false,
    uid: typeof process.getuid === 'function' ? process.getuid() : undefined,
    user: userName()
  }
}

function parseArgs(args) {
  const unknown = args.filter((arg) => arg.startsWith('-') && !FLAGS.has(arg))
  if (unknown.length) throw new Error(`Unknown option: ${unknown[0]}`)
  const words = args.filter((arg) => !arg.startsWith('-'))
  if (words.length > 1) throw new Error(`Unexpected argument: ${words[1]}`)
  const action = words[0] ?? 'status'
  return {
    action,
    json: args.includes('--json'),
    dryRun: args.includes('--dry-run'),
    help: args.includes('--help') || args.includes('-h') || action === 'help'
  }
}

function statusLines(status) {
  const lines = [`enabled: ${status.enabled ? 'yes' : 'no'}`, `kind: ${status.kind}`]
  if (status.path) lines.push(`path: ${status.path}`)
  if (status.managed !== undefined) lines.push(`managed: ${status.managed ? 'yes' : 'no'}`)
  if (status.command) lines.push(`would start: ${status.command.join(' ')}`)
  if (status.note) lines.push(`note: ${status.note}`)
  return lines
}

function printUsage() {
  console.log(`
用法: conclave node autostart <enable|disable|status> [--json] [--dry-run]

  enable    为当前 CONCLAVE_HOME 写入开机自启项 (macOS LaunchAgent / systemd --user 或 XDG / Windows Run)
  disable   取消下次开机启动，不停止正在运行的 Core 或 Agent
  status    只读报告是否启用、目标路径、归属与将要执行的命令

  --json     输出结构化状态
  --dry-run  只打印将要写入的内容和状态，不写任何文件

每个 CONCLAVE_HOME 有独立的 label / unit / 注册表值；只覆盖带 "${AUTOSTART_MARKER}" 标记的文件。
`)
}

export async function runNodeCli(conclaveHome, args = []) {
  const { action, json, dryRun, help } = parseArgs(args)
  if (help) {
    printUsage()
    return
  }
  if (!ACTIONS.has(action)) throw new Error(`Unknown autostart action: ${action}`)
  const config = await options(conclaveHome)
  const result = action === 'status'
    ? await autostartStatus(config)
    : action === 'enable'
      ? await enableAutostart(config, { dryRun })
      : await disableAutostart(config)
  if (json) {
    console.log(JSON.stringify(result, null, 2))
    return
  }
  if (dryRun && typeof result.content === 'string') {
    console.log(result.content.trimEnd())
    console.log()
  }
  console.log(statusLines(result).join('\n'))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runNodeCli(resolveHome(), process.argv.slice(2)).catch((error) => {
    console.error(`[conclave] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
