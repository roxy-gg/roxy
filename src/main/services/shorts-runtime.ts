import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SHORTS_REVISION, shortIds, type InstallStep } from '../../shared/shorts-studio'

const nodeHashes: Record<string, string> = {
  'win-x64': '0ae68406b42d7725661da979b1403ec9926da205c6770827f33aac9d8f26e821',
  'darwin-x64': 'dfd0dbd3e721503434df7b7205e719f61b3a3a31b2bcf9729b8b91fea240f080',
  'darwin-arm64': 'e1a97e14c99c803e96c7339403282ea05a499c32f8d83defe9ef5ec66f979ed1',
  'linux-x64': '783130984963db7ba9cbd01089eaf2c2efb055c7c1693c943174b967b3050cb8',
  'linux-arm64': '6b4484c2190274175df9aa8f28e2d758a819cb1c1fe6ab481e2f95b463ab8508'
}
const windows = process.platform === 'win32'
const platform = `${windows ? 'win' : process.platform}-${process.arch}`
const nodeDir = `node-v24.18.0-${platform}`
export const runtimeDir = (root: string) =>
  join(root, `shorts-${SHORTS_REVISION.slice(0, 10)}-${platform}`)
export const engineDir = (dir: string) => join(dir, 'studio', 'engines', 'minecraft')
const node = (dir: string) => join(dir, nodeDir, windows ? 'node.exe' : 'bin/node')

export function runtimeReady(root: string): boolean {
  const dir = runtimeDir(root)
  const engine = engineDir(dir)
  return [
    node(dir),
    join(dir, 'ready'),
    join(engine, 'runner.cjs'),
    join(engine, 'node_modules/remotion/package.json'),
    join(engine, 'node_modules/.remotion/chrome-headless-shell/VERSION'),
    join(dir, 'bundle/index.html')
  ].every((p) => existsSync(p))
}

export function run(
  command: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  progress?: (chunk: string) => void,
  environment?: NodeJS.ProcessEnv
): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      windowsHide: true,
      detached: !windows,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: environment ?? {
        ...process.env,
        NODE_OPTIONS: '',
        NODE_PATH: '',
        npm_config_registry: 'https://registry.npmjs.org',
        npm_config_ignore_scripts: 'true',
        npm_config_update_notifier: 'false'
      }
    })
    let tail = ''
    const abort = () => {
      if (!child.pid) return
      if (windows)
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        }).on('error', () => child.kill())
      else
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill()
        }
    }
    signal.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk) => {
      tail = (tail + chunk).slice(-1800)
      progress?.(chunk.toString())
    })
    child.stderr.on('data', (chunk) => {
      tail = (tail + chunk).slice(-1800)
    })
    child.on('error', reject)
    child.once('close', (code) => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) reject(signal.reason)
      else if (code !== 0) reject(Error(`Animation process exited (${code}): ${tail}`))
      else resolve()
    })
  })
}

export async function extract(
  dir: string,
  url: string,
  hash: string,
  signal: AbortSignal,
  maxMiB = 70
): Promise<void> {
  const response = await fetch(url, { signal, redirect: 'error' })
  if (!response.ok || !response.body) throw Error(`Download failed: ${response.status}`)
  const archive = join(dir, url.endsWith('.tar.gz') ? 'download.tar.gz' : 'download.zip')
  const digest = createHash('sha256')
  let size = 0
  await pipeline(
    response.body,
    async function* (source) {
      for await (const chunk of source) {
        if ((size += chunk.byteLength) > maxMiB * 1024 * 1024) throw Error('Archive too large')
        digest.update(chunk)
        yield chunk
      }
    },
    createWriteStream(archive),
    { signal }
  )
  if (digest.digest('hex') !== hash) throw Error('Archive verification failed')
  await run(
    windows ? join(process.env.SystemRoot!, 'System32', 'tar.exe') : '/usr/bin/tar',
    ['-xf', archive],
    dir,
    signal
  )
  await rm(archive)
}

export async function runStudio(
  dir: string,
  mode: 'setup' | 'preview' | 'render',
  job: string,
  signal: AbortSignal,
  progress?: (chunk: string) => void
): Promise<void> {
  await run(node(dir), ['runner.cjs', mode, job], engineDir(dir), signal, progress)
}

export async function installStudio(
  root: string,
  resources: string,
  signal: AbortSignal,
  step: (stage: InstallStep) => Promise<void>
): Promise<void> {
  if (!nodeHashes[platform]) throw Error('Unsupported platform for Shorts Studio')
  await mkdir(root, { recursive: true })
  const dir = await mkdtemp(join(root, '.shorts-'))
  try {
    await step('runtime')
    await extract(
      dir,
      `https://nodejs.org/dist/v24.18.0/${nodeDir}.${windows ? 'zip' : 'tar.gz'}`,
      nodeHashes[platform],
      signal
    )
    await step('studio')
    await extract(
      dir,
      `https://codeload.github.com/fahniazz/shorts-studio-skills/tar.gz/${SHORTS_REVISION}`,
      '47cb566395e5da0e0d5c24e4bdbbeaea268e23fa480081d9f5233a1cf1131f8f',
      signal
    )
    await rename(join(dir, 'shorts-studio-skills-' + SHORTS_REVISION), join(dir, 'studio'))
    const engine = engineDir(dir)
    // readFile also works for resources inside the packaged Electron archive.
    for (const file of ['shorts.jsx', 'runner.cjs'])
      await writeFile(join(engine, file), await readFile(join(resources, file)), { signal })
    await step('packages')
    const npm = join(
      dir,
      nodeDir,
      windows ? 'node_modules/npm/bin/npm-cli.js' : 'lib/node_modules/npm/bin/npm-cli.js'
    )
    await run(
      node(dir),
      [
        npm,
        'ci',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--include=optional',
        '--omit=dev'
      ],
      engine,
      signal
    )
    await step('browser')
    await runStudio(dir, 'setup', dir, signal)
    await step('test')
    await writeFile(
      join(dir, 'short.json'),
      JSON.stringify({
        width: 320,
        height: 568,
        fps: 24,
        scenes: [{ preset: shortIds[0], seconds: 0.25, title: '' }]
      })
    )
    await runStudio(dir, 'render', dir, signal)
    if ((await readFile(join(dir, 'short.mp4'))).toString('ascii', 4, 8) !== 'ftyp')
      throw Error('Invalid Remotion output')
    for (const file of ['short.mp4', 'short.json']) await rm(join(dir, file))
    await writeFile(join(dir, 'ready'), SHORTS_REVISION, { signal })
    signal.throwIfAborted()
    await rm(runtimeDir(root), { recursive: true, force: true, maxRetries: 3 })
    await rename(dir, runtimeDir(root))
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 4 })
  }
}
