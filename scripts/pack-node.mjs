import { execFileSync } from 'node:child_process'
import { constants, existsSync } from 'node:fs'
import { access, chmod, copyFile, cp, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const platform = 'linux-x64'
const web = 'packages/web/dist'
const dsh = 'packages/dsh-runtime/dist/runtime.tgz'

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

async function copyPty(staging) {
  const require = createRequire(new URL('../packages/daemon/package.json', import.meta.url))
  const source = path.dirname(require.resolve('node-pty/package.json'))
  const native = ['build/Release', `prebuilds/${platform}`].map((dir) => path.join(source, dir))
    .find((dir) => existsSync(path.join(dir, 'pty.node')))
  if (!native) throw new Error('Linux x64 pty.node is missing. Install dependencies on the Linux build machine first.')
  const binary = path.join(native, 'pty.node')
  await requireLinuxX64(binary)

  const target = path.join(staging, 'node_modules/node-pty')
  const prebuild = path.join(target, `prebuilds/${platform}`)
  await mkdir(prebuild, { recursive: true })
  await cp(path.join(source, 'lib'), path.join(target, 'lib'), {
    recursive: true,
    filter: (file) => !file.endsWith('.map') && !/\.test\.[^.]+$/.test(file)
  })
  for (const file of ['package.json', 'LICENSE']) {
    await copyFile(path.join(source, file), path.join(target, file))
  }
  await copyFile(binary, path.join(prebuild, 'pty.node'))
  const spawnHelper = path.join(native, 'spawn-helper')
  if (existsSync(spawnHelper)) {
    const packaged = path.join(prebuild, 'spawn-helper')
    await copyFile(spawnHelper, packaged)
    await chmod(packaged, 0o755)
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

async function compile(staging) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: {
      'packages/core/dist/main': 'packages/core/src/main.ts',
      'packages/core/dist/mcp-main': 'packages/core/src/mcp-main.ts',
      'packages/core/dist/usage-scan-worker': 'packages/core/src/usage-scan-worker.ts',
      'packages/daemon/dist/main': 'packages/daemon/src/main.ts',
      'scripts/run-doctor': 'scripts/run-doctor.mjs'
    },
    outdir: staging,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    splitting: false,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['node-pty'],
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
    const builds = await Promise.allSettled([copyRuntime(staging), copyPty(staging), compile(staging)])
    for (const result of builds) if (result.status === 'rejected') throw result.reason
    for (const file of ['LICENSE', 'package.json', 'bin/conclave.mjs', 'scripts/local-core-rpc.mjs', 'scripts/node-pair.mjs', 'scripts/zero-gcc.mjs']) {
      const target = path.join(staging, file)
      await mkdir(path.dirname(target), { recursive: true })
      await copyFile(path.join(root, file), target)
    }
    await cp(path.join(root, web), path.join(staging, web), { recursive: true })
    const runtimeAsset = path.join(staging, 'packages/core/dist/plugins/dsh/runtime.tgz')
    await mkdir(path.dirname(runtimeAsset), { recursive: true })
    await copyFile(path.join(root, dsh), runtimeAsset)
    await copyFile(path.join(root, 'packages/core/src/acp-account-login.mjs'), path.join(staging, 'packages/core/acp-account-login.mjs'))
    for (const [source, name] of [['bin/conclave-node.sh', 'conclave'], ['scripts/install-node-service.sh', 'install-service']]) {
      const target = path.join(staging, name)
      await copyFile(path.join(root, source), target)
      await chmod(target, 0o755)
    }

    const pending = path.join(output, 'node.tar.gz')
    execFileSync('tar', ['-czf', pending, '-C', scratch, 'conclave-node'], { stdio: 'inherit' })
    await rename(pending, archive)
    console.log(`[node-pack] ${archive}`)
    console.log(`[node-pack] ${platform} / Node ${process.version} / Node ABI ${process.versions.modules}`)
  } finally {
    await rm(scratch, { recursive: true, force: true })
    if (output) await rm(output, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await packNode()
