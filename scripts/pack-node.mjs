import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { access, chmod, copyFile, cp, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { resolveNativeBinary } from '../packages/protocol/src/node/native-binary.mjs'
import { buildNative } from './build-native.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const platform = 'linux-x64'
const web = 'packages/web/dist'
const dsh = 'packages/dsh-runtime/dist/runtime.tgz'
const nativeNames = ['conclave-daemon', 'conclave-io']

async function requireLinuxX64(file) {
  const handle = await open(file)
  try {
    const header = Buffer.alloc(20)
    await handle.read(header)
    if (!header.subarray(0, 6).equals(Buffer.from([127, 69, 76, 70, 2, 1])) || header.readUInt16LE(18) !== 62) {
      throw new Error(`Expected a Linux x86-64 ELF file: ${file}`)
    }
  } finally {
    await handle.close()
  }
}

async function copyRuntime(staging) {
  await requireLinuxX64(process.execPath)
  await mkdir(path.join(staging, 'runtime'), { recursive: true })
  const node = path.join(staging, 'runtime/node')
  await copyFile(process.execPath, node)
  await chmod(node, 0o755)
  const license = path.resolve(process.execPath, '../../LICENSE')
  const distroLicense = '/usr/share/doc/nodejs/copyright'
  await copyFile(existsSync(license) ? license : distroLicense, path.join(staging, 'runtime/LICENSE'))
}

async function copyNative(staging) {
  const env = { ...process.env, CONCLAVE_DAEMON_BACKEND: 'rust', CONCLAVE_IO_BACKEND: 'rust' }
  const resolve = (name) => resolveNativeBinary(name, env, root)
  if (nativeNames.some((name) => !resolve(name))) buildNative({ required: true })
  const runtime = path.join(staging, 'runtime')
  await mkdir(runtime, { recursive: true })
  for (const name of nativeNames) {
    const binary = resolve(name)
    if (!binary) throw new Error(`The native executable ${name} was not found after cargo build.`)
    await requireLinuxX64(binary)
    const target = path.join(runtime, name)
    await copyFile(binary, target)
    await chmod(target, 0o755)
  }
}

async function compile(staging) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: {
      'packages/core/dist/main': 'packages/core/src/main.ts',
      'packages/core/dist/mcp-main': 'packages/core/src/mcp-main.ts',
      'packages/core/dist/usage-scan-worker': 'packages/core/src/usage-scan-worker.ts',
      'packages/core/dist/freehand-stdio-bridge': 'packages/core/src/agents/freehand/freehand-stdio-bridge.mjs',
      'scripts/run-doctor': 'scripts/run-doctor.mjs',
      'scripts/node-autostart': 'scripts/node-autostart.mjs'
    },
    outdir: staging,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    splitting: false,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    banner: { js: "import { createRequire as createBundleRequire } from 'node:module'; const require = createBundleRequire(import.meta.url);" },
    legalComments: 'linked',
    metafile: true
  })

  const dependencies = new Set(Object.keys(result.metafile.inputs).flatMap((input) => {
    const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input)
    return match && !match[1].endsWith('/.pnpm') ? [match[1]] : []
  }))
  const notices = await Promise.all([...dependencies].sort().map(async (dir) => {
    const absolute = path.join(root, dir)
    const pkg = JSON.parse(await readFile(path.join(absolute, 'package.json'), 'utf8'))
    for (const name of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license', 'COPYING']) {
      const file = path.join(absolute, name)
      if (existsSync(file)) return `## ${pkg.name} ${pkg.version}\n\n${await readFile(file, 'utf8')}`
    }
    return `## ${pkg.name} ${pkg.version}\n\n${pkg.license ?? ''}\n`
  }))
  await writeFile(path.join(staging, 'THIRD-PARTY-LICENSES.txt'), notices.join('\n\n'))
}

async function writeBuildInfo(staging) {
  const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
  const override = process.env.CONCLAVE_COMMIT?.trim()
  const commit = override || execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  const daemon = await readFile(path.join(staging, 'runtime/conclave-daemon'))
  const daemonSha256 = createHash('sha256').update(daemon).digest('hex')
  await writeFile(path.join(staging, 'build-info.json'),
    `${JSON.stringify({ version, commit, builtAt: new Date().toISOString(), daemonSha256 }, null, 2)}\n`)
}

export async function packNode(args = process.argv.slice(2)) {
  if (args.length && (args.length !== 2 || args[0] !== '--out' || !args[1])) {
    throw new Error('Usage: node ./bin/conclave.mjs node-pack [--out FILE]')
  }
  if (process.platform !== 'linux' || process.arch !== 'x64' || !process.report.getReport().header.glibcVersionRuntime) {
    throw new Error('Build the Ubuntu node archive on a glibc-based Linux x86-64 machine.')
  }
  const archive = path.resolve(args[1] ?? `out/conclave-node-${platform}.tar.gz`)
  await Promise.all([web + '/index.html', dsh].map((file) => access(path.join(root, file), constants.R_OK)))
    .catch(() => { throw new Error('Run pnpm build before packing the node.') })

  await mkdir(path.dirname(archive), { recursive: true })
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'conclave-pack-'))
  let output
  try {
    output = await mkdtemp(path.join(path.dirname(archive), '.conclave-pack-'))
    const staging = path.join(scratch, 'conclave-node')
    await mkdir(staging)
    const builds = await Promise.allSettled([copyRuntime(staging), copyNative(staging), compile(staging)])
    for (const result of builds) if (result.status === 'rejected') throw result.reason
    for (const file of [
      'LICENSE', 'package.json', 'bin/conclave.mjs', 'packages/protocol/src/node/daemon-endpoint.mjs',
      'packages/protocol/src/node/native-binary.mjs', 'scripts/daemon-launch.mjs', 'scripts/daemon-rpc.mjs',
      'scripts/local-core-rpc.mjs', 'scripts/agent-cli.mjs', 'scripts/node-pair.mjs', 'scripts/zero-gcc.mjs'
    ]) {
      const target = path.join(staging, file)
      await mkdir(path.dirname(target), { recursive: true })
      await copyFile(path.join(root, file), target)
    }
    await cp(path.join(root, web), path.join(staging, web), { recursive: true })
    const runtimeAsset = path.join(staging, 'packages/core/dist/plugins/dsh/runtime.tgz')
    await mkdir(path.dirname(runtimeAsset), { recursive: true })
    await copyFile(path.join(root, dsh), runtimeAsset)
    await copyFile(path.join(root, 'packages/core/src/acp-account-login.mjs'), path.join(staging, 'packages/core/acp-account-login.mjs'))
    for (const [source, name] of [
      ['bin/conclave-node.sh', 'conclave'],
      ['scripts/install-node-service.sh', 'install-service'],
      ['scripts/upgrade-node.sh', 'upgrade-node.sh']
    ]) {
      const target = path.join(staging, name)
      await copyFile(path.join(root, source), target)
      await chmod(target, 0o755)
    }
    await writeBuildInfo(staging)

    const pending = path.join(output, 'node.tar.gz')
    execFileSync('tar', ['-czf', pending, '-C', scratch, 'conclave-node'], { stdio: 'inherit' })
    await rename(pending, archive)
    console.log(`[node-pack] ${archive}`)
    console.log(`[node-pack] ${platform} / Node ${process.version} / Rust daemon and IO sidecar`)
  } finally {
    await rm(scratch, { recursive: true, force: true })
    if (output) await rm(output, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await packNode()
