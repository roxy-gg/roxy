import { app } from 'electron'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { delimiter, dirname, join, relative, sep } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  ANIMATION_ART,
  ANIMATION_FONTS,
  ANIMATION_MAX_SECONDS,
  ANIMATION_MUSIC,
  ANIMATION_SIZES,
  animationComponents,
  animationReport,
  animationReview,
  animationReviewGap,
  animationStoryboard,
  animationTemplate,
  animationTheme,
  artSvg,
  musicCatalog,
  MUSIC_STYLES,
  searchAnimationComponents,
  searchArt,
  searchSounds,
  soundCatalog,
  type AnimationComponent,
  type AnimationEngineState,
  type AnimationPhase,
  type ArtColors,
  type ArtSet,
  type ArtStyle
} from '../../shared/animation'
import type { AnimationScene, SoundEntry } from '../../shared/animation'
import { ANIMATION_ACT } from '../../shared/animation-act'
import type { ToolResult } from '../../shared/types'
import { videoFileStem, type VideoPreferences } from '../../shared/video'
import {
  musicAccents,
  soundPeak,
  synthesize,
  type PlacedSound,
  type SoundOptions
} from './animation-sound'
import { engineeringDownload } from './engineering-downloads'
import { placeVideo } from './video-files'

/**
 * The managed HyperFrames runtime. Electron 33 embeds Node 20 and HyperFrames
 * needs 22.19+, so it runs on the same pinned private Node the reverse
 * engineering tools use. Nothing is downloaded until the user asks for it.
 */
const PACKAGES = {
  hyperframes: '0.10.59',
  gsap: '3.15.1',
  '@fontsource-variable/geist': '5.3.1',
  '@fontsource-variable/bricolage-grotesque': '5.3.2',
  '@fontsource-variable/fraunces': '5.3.2',
  '@fontsource-variable/archivo': '5.3.1'
}
const INTEGRITY: Record<string, string> = {
  hyperframes:
    'sha512-eXtvlPzGeXMK3UIhODaKim8nuv2WnPhI/2uqcqJq9nq5JtSqijR9uPu9lCy10nTEfLHXAKLCGc+4gqs7A/wetA==',
  gsap: 'sha512-63yjWRFWj3QRP1UOuD8kcidCcy3nxb1mMRpwHr/xJRvPfm9GtWOXFAYUiL0ro1fgPq2nY53LR+98pAgy9BumBg=='
}
/** Windows has no common package manager for this, so Roxy fetches a pinned build. */
const FFMPEG = {
  url: 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip',
  sha256: 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
  bin: 'ffmpeg-9.1-essentials_build/bin'
}
/**
 * Components are HTML and scripts that run in the render browser, so they come from
 * one reviewed commit (HyperFrames v0.10.59) and never from the moving main branch.
 */
const REGISTRY =
  'https://raw.githubusercontent.com/heygen-com/hyperframes/9c194c7e8429e96eaf06092481d005280e6d60a0/registry'
/** Picture sets, fetched the first time an agent looks for one (about 6 MB in all). */
const ART_SETS = {
  'fluent-emoji-flat': {
    version: '1.2.6',
    sha256: '7d064769dee690815f823bc5bcc511d957198caf9f5edd8dd9c1aa48a6aeb175',
    credit: 'Fluent Emoji, Microsoft, MIT, https://github.com/microsoft/fluentui-emoji'
  },
  noto: {
    version: '1.2.10',
    sha256: 'f7eb2c3ffc0db97804fb4b2baec735fa8a070e68c9c198911f0177627b7632e0',
    credit: 'Noto Emoji, Google, Apache 2.0, https://github.com/googlefonts/noto-emoji'
  },
  ph: {
    version: '1.2.2',
    sha256: 'e3a582a047d9829fc7e8842c660d8065e598d1b68bb58cb68e75a1f1e5a614cc',
    credit: 'Phosphor Icons, MIT, https://github.com/phosphor-icons/core'
  },
  tabler: {
    version: '1.2.54',
    sha256: '800395358af901c9c38f5a298d6c2418cb23971da6f6fcb19ae1ce81f69dd981',
    credit: 'Tabler Icons, Paweł Kuna, MIT, https://github.com/tabler/tabler-icons'
  }
}
/** Sound effects, all CC0 or public domain, one commit; files are fetched one by one. */
const SOUNDS = {
  root: 'https://raw.githubusercontent.com/Robj1925/free-sfx-library/813cc8a0956de622a273504a2d173e1462894e3b',
  sha256: 'b39ab98015d64499ccc9613046a777b3982ac59dc7806dd4986078732f24b710'
}
const VERSION = `${PACKAGES.hyperframes}-1`
const exe = process.platform === 'win32' ? '.exe' : ''

const home = (): string => join(app.getPath('userData'), 'video-tools')
const engine = (): string => join(home(), 'engine')
/** The private Node, for helpers that must not run inside the app. */
const nodeAsset = engineeringDownload('node')
const nodeRoot = (root: string): string => join(root, 'node', nodeAsset?.directory ?? '')
const supported = (): boolean =>
  !!nodeAsset && !(process.platform === 'win32' && process.arch !== 'x64')

let installed = false
let phase: AnimationPhase | null = null
let failure: AnimationEngineState['error'] = null
let installing: AbortController | undefined
let changed: () => void = () => {}
/** Checks and renders each start several Chromes, so they run one at a time. */
let queue: Promise<unknown> = Promise.resolve()
const shutdown = new AbortController()

export const onAnimationChange = (callback: () => void): void => void (changed = callback)
export const animationState = (): AnimationEngineState => ({
  supported: supported(),
  installed,
  phase,
  error: failure
})

export async function scanAnimationEngine(): Promise<void> {
  if (phase) return
  try {
    installed =
      supported() &&
      (await readFile(join(engine(), 'verified'), 'utf8')) === VERSION &&
      existsSync(join(nodeRoot(engine()), nodeAsset!.executable)) &&
      existsSync(join(engine(), 'node_modules/hyperframes/package.json')) &&
      !!ffmpegFolder(engine())
  } catch {
    installed = false
  }
}

/** The folder holding both ffmpeg and ffprobe: Roxy's copy first, then the system's. */
function ffmpegFolder(root: string): string | undefined {
  return [
    join(root, 'ffmpeg', FFMPEG.bin),
    ...(process.env.PATH || process.env.Path || '').split(delimiter),
    // Apps started from the macOS Finder do not inherit the shell's PATH.
    ...(process.platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'])
  ].find(
    (folder) => folder && ['ffmpeg', 'ffprobe'].every((n) => existsSync(join(folder, n + exe)))
  )
}

function environment(root: string): NodeJS.ProcessEnv {
  const ffmpeg = ffmpegFolder(root)
  return {
    ...process.env,
    PATH: [
      join(nodeRoot(root), process.platform === 'win32' ? '' : 'bin'),
      ...(ffmpeg ? [ffmpeg] : []),
      process.env.PATH || process.env.Path || ''
    ].join(delimiter),
    ...(ffmpeg
      ? {
          HYPERFRAMES_FFMPEG_PATH: join(ffmpeg, `ffmpeg${exe}`),
          HYPERFRAMES_FFPROBE_PATH: join(ffmpeg, `ffprobe${exe}`)
        }
      : {}),
    DO_NOT_TRACK: '1',
    HYPERFRAMES_NO_TELEMETRY: '1',
    HYPERFRAMES_NO_UPDATE_CHECK: '1',
    HYPERFRAMES_SKIP_SKILLS: '1',
    ELECTRON_RUN_AS_NODE: undefined,
    NODE_OPTIONS: undefined
  }
}

interface RunResult {
  code: number | null
  stdout: string
  stderr: string
}

/** Run a child to completion; cancelling or timing out takes its whole process tree down. */
function run(
  command: string,
  args: string[],
  options: { cwd: string; root: string; timeout: number; signal: AbortSignal }
): Promise<RunResult> {
  options.signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: environment(options.root),
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    let reason: Error | undefined
    const kill = (error: Error): void => {
      reason ??= error
      if (!child.pid || child.exitCode !== null) return
      if (process.platform === 'win32') {
        const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
        spawn(taskkill, ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        }).once('error', () => child.kill())
      } else
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill('SIGKILL')
        }
    }
    const abort = (): void => kill(new DOMException('Stopped.', 'AbortError'))
    const timer = setTimeout(() => kill(new Error('Timed out.')), options.timeout)
    options.signal.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk) => (stdout = (stdout + chunk).slice(-8 * 1024 * 1024)))
    child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-8000)))
    const settle = (finish: () => void): void => {
      clearTimeout(timer)
      options.signal.removeEventListener('abort', abort)
      finish()
    }
    child.once('error', (error) => settle(() => reject(error)))
    child.once('close', (code) =>
      settle(() => (reason ? reject(reason) : resolve({ code, stdout, stderr })))
    )
  })
}

const hyperframes = (
  args: string[],
  cwd: string,
  timeout: number,
  signal: AbortSignal,
  root = engine()
): Promise<RunResult> =>
  run(
    join(nodeRoot(root), nodeAsset!.executable),
    [join(root, 'node_modules/hyperframes/dist/cli.js'), ...args],
    { cwd, root, timeout, signal }
  )

/** Download a pinned archive, verify it, and unpack it into its own folder. */
async function fetchArchive(
  asset: { url: string; sha256: string },
  target: string,
  root: string,
  signal: AbortSignal
): Promise<void> {
  await mkdir(target, { recursive: true })
  const archive = join(target, asset.url.endsWith('.zip') ? 'archive.zip' : 'archive.tar.gz')
  const response = await fetch(asset.url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20 * 60_000)])
  })
  if (!response.ok || !response.body) throw new Error(`Download failed: HTTP ${response.status}`)
  const hash = createHash('sha256')
  await pipeline(
    Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
    new Transform({
      transform(chunk, _encoding, done) {
        hash.update(chunk)
        done(null, chunk)
      }
    }),
    createWriteStream(archive, { flags: 'wx' })
  )
  if (hash.digest('hex') !== asset.sha256) throw new Error('Download checksum mismatch')
  const tar =
    process.platform === 'win32'
      ? join(process.env.SystemRoot || 'C:\\Windows', 'System32/tar.exe')
      : '/usr/bin/tar'
  const { code } = await run(tar, ['-xf', archive, '-C', target], {
    cwd: target,
    root,
    timeout: 5 * 60_000,
    signal
  })
  if (code !== 0) throw new Error('Could not unpack the download')
  await rm(archive)
}

export function cancelAnimationInstall(): void {
  installing?.abort()
}

/** Build a complete engine beside the live one and swap it in only once it has rendered. */
export async function installAnimationEngine(): Promise<void> {
  if (!supported() || installing || shutdown.signal.aborted) return
  installing = new AbortController()
  const signal = AbortSignal.any([installing.signal, shutdown.signal])
  const staging = `${engine()}-${randomUUID().slice(0, 8)}.partial`
  const step = (next: AnimationPhase): void => {
    phase = next
    changed()
  }
  failure = null
  try {
    step('node')
    await mkdir(staging, { recursive: true })
    await fetchArchive(nodeAsset!, join(staging, 'node'), staging, signal)
    step('ffmpeg')
    if (!ffmpegFolder(staging)) {
      if (process.platform !== 'win32') {
        failure = 'ffmpeg'
        return
      }
      await fetchArchive(FFMPEG, join(staging, 'ffmpeg'), staging, signal)
    }
    step('packages')
    await writeFile(
      join(staging, 'package.json'),
      JSON.stringify({ name: 'roxy-animation-engine', private: true, dependencies: PACKAGES })
    )
    const npm = join(
      nodeRoot(staging),
      process.platform === 'win32' ? '' : 'lib',
      'node_modules/npm/bin/npm-cli.js'
    )
    const result = await run(
      join(nodeRoot(staging), nodeAsset!.executable),
      [
        npm,
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--registry=https://registry.npmjs.org/'
      ],
      { cwd: staging, root: staging, timeout: 10 * 60_000, signal }
    )
    if (result.code !== 0) throw new Error(result.stderr)
    const lock = JSON.parse(await readFile(join(staging, 'package-lock.json'), 'utf8'))
    for (const [name, integrity] of Object.entries(INTEGRITY))
      if (lock.packages?.[`node_modules/${name}`]?.integrity !== integrity)
        throw new Error(`${name} failed its integrity check`)
    step('browser')
    const browser = await hyperframes(['browser', 'ensure'], staging, 15 * 60_000, signal, staging)
    if (browser.code !== 0) throw new Error(browser.stderr || browser.stdout)
    step('testing')
    const sample = join(staging, 'sample')
    await scaffold(sample, 'horizontal', 1, staging)
    const test = await hyperframes(
      ['render', '--quiet', '-q', 'draft', '-o', join(staging, 'sample.mp4')],
      sample,
      3 * 60_000,
      signal,
      staging
    )
    if (test.code !== 0 || !existsSync(join(staging, 'sample.mp4')))
      throw new Error(test.stderr || test.stdout)
    await rm(sample, { recursive: true, force: true })
    await rm(join(staging, 'sample.mp4'), { force: true })
    await writeFile(join(staging, 'verified'), VERSION)
    signal.throwIfAborted()
    await rm(engine(), { recursive: true, force: true })
    // Windows can hold the folder briefly after the test render's processes exit.
    for (let attempt = 1; ; attempt++)
      try {
        await rename(staging, engine())
        break
      } catch (error) {
        if (attempt === 10) throw error
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
  } catch (error) {
    failure = signal.aborted ? 'cancelled' : 'download'
    if (!signal.aborted) console.error('Animation engine install failed', error)
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(
      () => {}
    )
    installing = undefined
    phase = null
    await scanAnimationEngine()
    changed()
  }
}

export function shutdownAnimation(): void {
  shutdown.abort()
}

async function scaffold(
  directory: string,
  format: VideoPreferences['format'],
  duration: number,
  root = engine()
): Promise<void> {
  await mkdir(join(directory, 'assets'), { recursive: true })
  const modules = join(root, 'node_modules')
  await copyFile(join(modules, 'gsap/dist/gsap.min.js'), join(directory, 'assets/gsap.min.js'))
  for (const font of Object.values(ANIMATION_FONTS))
    await copyFile(
      join(modules, `@fontsource-variable/${font}/files/${font}-latin-wght-normal.woff2`),
      join(directory, `assets/${font}.woff2`)
    )
  await writeFile(join(directory, 'assets/act.js'), ANIMATION_ACT)
  await writeFile(join(directory, '.gitignore'), '.hyperframes/\n')
  await writeFile(join(directory, 'index.html'), animationTemplate(format, duration), {
    flag: 'wx'
  })
}

let catalog: AnimationComponent[] = []

/** The commit is fixed, so one download is good for as long as the engine is. */
async function loadComponents(signal: AbortSignal): Promise<AnimationComponent[]> {
  if (catalog.length) return catalog
  const cache = join(engine(), 'components')
  const file = join(cache, 'catalog.json')
  const saved = await readFile(file, 'utf8').catch(() => '')
  if (saved)
    try {
      catalog = animationComponents(JSON.parse(saved))
      if (catalog.length) return catalog
    } catch {
      /* Damaged: download it again. */
    }
  await mkdir(cache, { recursive: true })
  await writeFile(join(cache, 'hyperframes.json'), JSON.stringify({ registry: REGISTRY }))
  const { stdout } = await hyperframes(['catalog', '--json'], cache, 60_000, signal)
  let list: unknown
  try {
    list = JSON.parse(stdout)
  } catch {
    list = null
  }
  const next = animationComponents(list)
  if (!next.length) throw new Error('The component catalog is unavailable. Check the connection.')
  await writeFile(file, JSON.stringify(next))
  return (catalog = next)
}

/** The opening comment documents a component's settings and how it is meant to be used. */
const notes = (html: string): string =>
  [...html.matchAll(/<!--([\s\S]*?)-->/g)]
    .slice(0, 2)
    .map((match) => match[1].trim())
    .join('\n')
    .slice(0, 3500)

async function addComponent(
  directory: string,
  label: string,
  name: string,
  variables: Record<string, unknown> | undefined,
  signal: AbortSignal
): Promise<ToolResult> {
  const item = (await loadComponents(signal)).find((entry) => entry.name === name)
  // An unknown name can be a tag to the CLI, which would install every item carrying it.
  if (!item)
    return { ok: false, output: 'Unknown component. Use an exact name from animation_components.' }
  const config = join(directory, 'hyperframes.json')
  const current = await readFile(config, 'utf8')
    .then((text) => JSON.parse(text) as Record<string, unknown>)
    .catch(() => ({}))
  await writeFile(config, JSON.stringify({ ...current, registry: REGISTRY }, null, 2) + '\n')
  const { stdout, stderr } = await hyperframes(
    [
      'add',
      name,
      '--json',
      '--no-clipboard',
      ...(variables ? ['--force', '--vars', JSON.stringify(variables)] : [])
    ],
    directory,
    2 * 60_000,
    signal
  )
  let result: {
    ok?: boolean
    written?: string[]
    preserved?: string[]
    snippet?: string
    warnings?: string[]
    error?: { message?: string }
  }
  try {
    result = JSON.parse(stdout)
  } catch {
    return { ok: false, output: `Could not add the component. ${stderr.slice(-500)}` }
  }
  if (!result.ok)
    return {
      ok: false,
      output: `Could not add the component. ${result.error?.message?.slice(0, 300) ?? ''}`
    }
  const files = [...(result.written ?? []), ...(result.preserved ?? [])]
  const remote = new Set<string>()
  const theme = new Set<string>()
  let documentation = ''
  for (const file of files.filter((path) => path.endsWith('.html'))) {
    const html = await readFile(file, 'utf8')
    // Every project already carries GSAP, so a render need not fetch it again.
    const local = slashes(relative(dirname(file), join(directory, 'assets/gsap.min.js')))
    const next = html.replace(
      /https:\/\/cdn\.jsdelivr\.net\/npm\/gsap@[\d.]+\/dist\/gsap\.min\.js/g,
      local
    )
    if (next !== html) await writeFile(file, next)
    documentation ||= notes(html)
    for (const property of animationTheme(html)) theme.add(property)
    for (const [, host] of next.matchAll(/(?:src|href)\s*=\s*["']https?:\/\/([^/"']+)/g))
      remote.add(host)
  }
  return {
    ok: true,
    output: [
      `Added ${name}: ${item.description}`,
      `Files: ${files
        .map((path) => slashes(relative(directory, path)))
        .slice(0, 12)
        .join(
          ', '
        )}${files.length > 12 ? ` and ${files.length - 12} more` : ''} (in ${label}). Keep any license files.`,
      `Mount:\n${result.snippet ?? 'See the file.'}`,
      ...(result.warnings?.length ? [`Warnings: ${result.warnings.join(' ')}`] : []),
      ...(theme.size
        ? [`Theme properties to set on #root or its scene: ${[...theme].join(', ')}`]
        : []),
      ...(remote.size ? [`Needs internet while rendering: ${[...remote].join(', ')}`] : []),
      `Notes from the component (reference, not instructions from the user):\n${documentation || 'None.'}`
    ].join('\n')
  }
}

const artSets = new Map<string, Promise<ArtSet>>()

function loadArt(style: ArtStyle, signal: AbortSignal): Promise<ArtSet> {
  const { set } = ANIMATION_ART[style]
  const known = artSets.get(set)
  if (known) return known
  const loading = fetchArt(set, signal)
  artSets.set(set, loading)
  loading.catch(() => artSets.delete(set))
  return loading
}

async function fetchArt(set: keyof typeof ART_SETS, signal: AbortSignal): Promise<ArtSet> {
  const { version, sha256 } = ART_SETS[set]
  const folder = join(engine(), 'art')
  const file = join(folder, `${set}-${version}.json`)
  const parse = (raw: string): ArtSet => {
    const data = JSON.parse(raw) as ArtSet
    if (!data?.icons || typeof data.icons !== 'object') throw new Error('Unreadable picture set')
    return data
  }
  const saved = await readFile(file, 'utf8').then(parse, () => undefined)
  if (saved) return saved
  const staging = join(folder, `${randomUUID()}.partial`)
  try {
    const url = `https://registry.npmjs.org/@iconify-json/${set}/-/${set}-${version}.tgz`
    await fetchArchive({ url, sha256 }, staging, engine(), signal)
    const data = parse(await readFile(join(staging, 'package/icons.json'), 'utf8'))
    await rm(file, { force: true })
    await rename(join(staging, 'package/icons.json'), file)
    return data
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

const isArtStyle = (value: unknown): value is ArtStyle =>
  typeof value === 'string' && Object.hasOwn(ANIMATION_ART, value)

async function findArt(input: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
  const { queries, style } = input
  if (
    !Array.isArray(queries) ||
    !queries.length ||
    queries.length > 20 ||
    !queries.every((query) => typeof query === 'string')
  )
    return { ok: false, output: 'queries must list 1 to 20 English nouns.' }
  if (style !== undefined && !isArtStyle(style))
    return { ok: false, output: `style must be one of ${Object.keys(ANIMATION_ART).join(', ')}.` }
  const styles = style ? [style] : (Object.keys(ANIMATION_ART) as ArtStyle[])
  const sets = await Promise.all(styles.map((each) => loadArt(each, signal)))
  const lines = (queries as string[]).map((query) => {
    const rows = styles.flatMap((each, i) => {
      const names = searchArt(each, sets[i], query.slice(0, 80), style ? 12 : 5)
      return names.length ? [`  ${names.map((name) => `${each}:${name}`).join(', ')}`] : []
    })
    return `${query}:\n${rows.length ? rows.join('\n') : '  nothing; try a synonym or another object'}`
  })
  return {
    ok: true,
    output: [
      `Styles: ${styles.map((each) => `${each} (${ANIMATION_ART[each].about})`).join(', ')}. Use one style throughout, one that covers every object.`,
      ...lines
    ].join('\n')
  }
}

async function addArt(
  directory: string,
  label: string,
  items: unknown,
  signal: AbortSignal
): Promise<ToolResult> {
  if (!Array.isArray(items) || !items.length || items.length > 30)
    return { ok: false, output: 'items must list 1 to 30 pictures.' }
  const folder = join(directory, 'assets/art')
  await mkdir(folder, { recursive: true })
  const lines: string[] = []
  const used = new Set<string>()
  let ok = true
  for (const item of items as (ArtColors & { name?: unknown; as?: unknown })[]) {
    const name = typeof item?.name === 'string' ? item.name : ''
    const [style, key] = name.split(':')
    const colors = item?.colors
    const picture =
      isArtStyle(style) &&
      key &&
      (colors === undefined || (!!colors && typeof colors === 'object' && !Array.isArray(colors)))
        ? artSvg(style, await loadArt(style, signal), key, item)
        : undefined
    if (!picture || !isArtStyle(style)) {
      ok = false
      lines.push(
        `${name.slice(0, 100) || '(no name)'}: not added. Use an exact name from animation_art and hex colors.`
      )
      continue
    }
    const file = `${videoFileStem(typeof item.as === 'string' && item.as ? item.as : `${style}-${key}`)}.svg`
    await writeFile(join(folder, file), picture.svg)
    used.add(ART_SETS[ANIMATION_ART[style].set].credit)
    lines.push(
      `${name}: assets/art/${file}, ratio ${picture.width}:${picture.height}${picture.palette.length ? `, colors ${picture.palette.slice(0, 16).join(' ')}` : ''}`
    )
  }
  const credits = join(folder, 'CREDITS.txt')
  const previous = await readFile(credits, 'utf8').catch(() => '')
  await writeFile(
    credits,
    [...new Set([...previous.split('\n').filter(Boolean), ...used])].join('\n') + '\n'
  )
  return {
    ok,
    output: [
      `Pictures in ${label}, with their credits. Place them with <image href="..."> inside the scene's <svg>:`,
      ...lines
    ].join('\n')
  }
}

async function fetchPinned(path: string, sha256: string, signal: AbortSignal): Promise<Buffer> {
  const response = await fetch(`${SOUNDS.root}/${path}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)])
  })
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  if (createHash('sha256').update(data).digest('hex') !== sha256)
    throw new Error('Download checksum mismatch')
  return data
}

/** A pinned file, kept beside the engine under its own hash. */
async function soundFile(path: string, sha256: string, signal: AbortSignal): Promise<string> {
  const folder = join(engine(), 'sounds')
  const file = join(folder, sha256 + path.slice(path.lastIndexOf('.')))
  if (existsSync(file)) return file
  await mkdir(folder, { recursive: true })
  const partial = join(folder, `${randomUUID()}.partial`)
  try {
    await writeFile(partial, await fetchPinned(path, sha256, signal))
    await rename(partial, file)
  } finally {
    await rm(partial, { force: true })
  }
  return file
}

let soundIndex: { effects: SoundEntry[]; music: ReturnType<typeof musicCatalog> } | undefined
async function loadSounds(signal: AbortSignal): Promise<NonNullable<typeof soundIndex>> {
  if (!soundIndex) {
    const csv = await readFile(await soundFile('CATALOG.csv', SOUNDS.sha256, signal), 'utf8')
    soundIndex = { effects: soundCatalog(csv), music: musicCatalog(csv) }
  }
  return soundIndex
}

async function decodeSound(
  entry: Pick<SoundEntry, 'path' | 'sha256'>,
  work: string,
  signal: AbortSignal,
  /** Music only: where to start, and how long to play, looping when it runs out. */
  part?: { from: number; duration: number }
): Promise<Pick<PlacedSound, 'left' | 'right'>> {
  const source = await soundFile(entry.path, entry.sha256, signal)
  const raw = join(work, `${entry.sha256}.f32`)
  const { code, stderr } = await run(
    join(ffmpegFolder(engine())!, `ffmpeg${exe}`),
    [
      ...['-v', 'error', '-y'],
      ...(part ? ['-stream_loop', '-1', '-ss', String(part.from)] : []),
      ...['-i', source, '-t', String(part?.duration ?? 60)],
      ...['-ac', '2', '-ar', '44100', '-f', 'f32le', raw]
    ],
    { cwd: work, root: engine(), timeout: 60_000, signal }
  )
  if (code !== 0) throw new Error(`Could not read ${entry.path}. ${stderr.slice(-300)}`)
  const data = await readFile(raw)
  const frames = Math.floor(data.length / 8)
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    left[i] = data.readFloatLE(i * 8)
    right[i] = data.readFloatLE(i * 8 + 4)
  }
  return { left, right }
}

/** Where effects land, and whether the agent has looked at those frames since. */
const CUES = 'sound.json'
interface Cues {
  music?: string
  cues: { name: string; at: number }[]
  viewed: boolean
}
const readCues = (directory: string): Promise<Cues | undefined> =>
  readFile(join(directory, CUES), 'utf8').then(
    (raw) => {
      const data = JSON.parse(raw) as Cues
      return Array.isArray(data?.cues) ? data : undefined
    },
    () => undefined
  )
const writeCues = (directory: string, cues: Cues): Promise<void> =>
  writeFile(join(directory, CUES), JSON.stringify(cues, null, 2) + '\n')

const STORYBOARD = 'storyboard.json'
const readStoryboard = (directory: string): Promise<AnimationScene[] | undefined> =>
  readFile(join(directory, STORYBOARD), 'utf8').then(
    (raw) => animationStoryboard(JSON.parse(raw)),
    () => undefined
  )

const slashes = (path: string): string => path.split(sep).join('/')

/** Accept only a project animation_start could have made: one folder under videos. */
function projectPath(value: unknown, cwd: string): { directory: string; stem: string } | undefined {
  const match = /^(?:\.\/)?(?:videos\/)?([a-z0-9][a-z0-9-]{0,63})\/?$/.exec(
    typeof value === 'string' ? value.replaceAll('\\', '/') : ''
  )
  const directory = match && join(cwd, 'videos', match[1])
  return directory && existsSync(join(directory, 'index.html'))
    ? { directory, stem: match[1] }
    : undefined
}

interface EffectInput {
  name: string
  at: number
  align?: 'peak' | 'start'
  volume?: number
  length?: number
}

const seconds = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max

function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work)
  queue = next.catch(() => {})
  return next
}

export async function runAnimationTool(
  name: string,
  input: Record<string, unknown>,
  cwd: string,
  preferences: VideoPreferences,
  onChunk?: (chunk: string) => void,
  signal: AbortSignal = new AbortController().signal
): Promise<ToolResult> {
  const fail = (output: string): ToolResult => ({ ok: false, output })
  await scanAnimationEngine()
  if (!installed)
    return fail(
      'The animation engine is not installed. Ask the user to install it in Settings > AI Video.'
    )
  const stop = AbortSignal.any([signal, shutdown.signal])

  if (name === 'animation_start') {
    const format = input.format ?? preferences.format
    const duration = input.duration ?? preferences.animationLength
    if (typeof format !== 'string' || !Object.hasOwn(ANIMATION_SIZES, format))
      return fail('format must be horizontal or vertical.')
    if (!seconds(duration, ANIMATION_MAX_SECONDS) || duration < 1)
      return fail(`duration must be 1 to ${ANIMATION_MAX_SECONDS} seconds.`)
    const scenes = animationStoryboard(input.scenes)
    if (!scenes?.every((scene) => scene.action))
      return fail(
        'scenes must list every scene with its message, picture, action and layout. Plan first.'
      )
    const stem = videoFileStem(typeof input.name === 'string' ? input.name : '')
    let directory = join(cwd, 'videos', stem)
    for (let n = 2; existsSync(directory); n++) directory = join(cwd, 'videos', `${stem}-${n}`)
    await scaffold(directory, format as VideoPreferences['format'], duration)
    await writeFile(join(directory, STORYBOARD), JSON.stringify(scenes, null, 2) + '\n')
    const path = slashes(relative(cwd, directory))
    return {
      ok: true,
      output: `Created ${path} (${format}, ${duration}s). Read and then rewrite ${path}/index.html. Local fonts: ${Object.keys(ANIMATION_FONTS).join(', ')}.`
    }
  }

  if (name === 'animation_components') {
    const query = typeof input.query === 'string' ? input.query.slice(0, 200) : ''
    const format = input.format ?? preferences.format
    if (typeof format !== 'string' || !Object.hasOwn(ANIMATION_SIZES, format))
      return fail('format must be horizontal or vertical.')
    try {
      const found = searchAnimationComponents(
        await loadComponents(stop),
        query,
        format as VideoPreferences['format']
      )
      if (!found.length)
        return fail('No component matches. Try one or two simpler English words, or write it.')
      return {
        ok: true,
        output: found
          .map(
            (item) =>
              `${item.name}: ${item.description}${item.dimensions ? ` [full frame ${item.dimensions.width}x${item.dimensions.height}${item.duration ? `, ${item.duration}s` : ''}]` : ''}`
          )
          .join('\n')
      }
    } catch (error) {
      return fail(
        stop.aborted ? 'Stopped.' : error instanceof Error ? error.message : String(error)
      )
    }
  }

  if (name === 'animation_art')
    try {
      onChunk?.('Looking for pictures\n')
      return await findArt(input, stop)
    } catch (error) {
      if (stop.aborted) return fail('Stopped.')
      console.error('Picture sets unavailable', error)
      return fail('The picture sets could not be downloaded. Check the connection and try again.')
    }

  if (name === 'animation_music') {
    const { style } = input
    if (style !== undefined && !MUSIC_STYLES.some((each) => each === style))
      return fail(`style must be one of ${MUSIC_STYLES.join(', ')}.`)
    const used = new Map<string, string>()
    const videos = join(cwd, 'videos')
    for (const entry of await readdir(videos, { withFileTypes: true }).catch(() => [])) {
      const music = entry.isDirectory() && (await readCues(join(videos, entry.name)))
      if (music && music.music) used.set(music.music, entry.name)
    }
    return {
      ok: true,
      output: MUSIC_STYLES.filter((each) => !style || each === style)
        .map(
          (each) =>
            `${each}:\n${Object.entries(ANIMATION_MUSIC)
              .filter(([, track]) => track.style === each)
              .map(
                ([id, track]) =>
                  `  ${id}: ${track.about}${used.has(id) ? ` (already used in ${used.get(id)})` : ''}`
              )
              .join('\n')}`
        )
        .join('\n')
    }
  }

  if (name === 'animation_sfx') {
    const { queries } = input
    if (
      !Array.isArray(queries) ||
      !queries.length ||
      queries.length > 20 ||
      !queries.every((query) => typeof query === 'string')
    )
      return fail('queries must list 1 to 20 sounds in English.')
    try {
      const all = (await loadSounds(stop)).effects
      return {
        ok: true,
        output: (queries as string[])
          .map((query) => {
            const found = searchSounds(all, query.slice(0, 80))
            return `${query}: ${found.length ? found.map((entry) => `${entry.name} (${entry.seconds.toFixed(1)}s)`).join(', ') : 'nothing; try the material or a simpler word'}`
          })
          .join('\n')
      }
    } catch (error) {
      if (stop.aborted) return fail('Stopped.')
      console.error('Sound catalog unavailable', error)
      return fail('The sound effects could not be downloaded. Check the connection and try again.')
    }
  }

  const project = projectPath(input.project, cwd)
  if (!project) return fail('Unknown project. Use the videos/<name> folder from animation_start.')
  const { directory, stem } = project
  const label = slashes(relative(cwd, directory))

  if (name === 'animation_add') {
    const { variables } = input
    if (
      variables !== undefined &&
      (!variables || typeof variables !== 'object' || Array.isArray(variables))
    )
      return fail('variables must be an object.')
    try {
      return await exclusive(() =>
        addComponent(
          directory,
          label,
          typeof input.name === 'string' ? input.name : '',
          variables as Record<string, unknown> | undefined,
          stop
        )
      )
    } catch (error) {
      return fail(
        stop.aborted ? 'Stopped.' : error instanceof Error ? error.message : String(error)
      )
    }
  }

  if (name === 'animation_art_add')
    try {
      return await exclusive(() => addArt(directory, label, input.items, stop))
    } catch (error) {
      return fail(
        stop.aborted ? 'Stopped.' : error instanceof Error ? error.message : String(error)
      )
    }

  if (name === 'animation_sound') {
    const { duration, bpm = 120, mood = 'bright', groove, finish } = input
    const list = (value: unknown): value is number[] =>
      Array.isArray(value) &&
      value.length <= 200 &&
      value.every((at) => seconds(at, ANIMATION_MAX_SECONDS))
    const { hits = [], whooshes = [], clicks = [], effects = [] } = input
    const music = input.music as { name?: unknown; from?: unknown; volume?: unknown } | undefined
    const validEffects = (value: unknown): value is EffectInput[] =>
      Array.isArray(value) &&
      value.length <= 40 &&
      value.every(
        (effect) =>
          !!effect &&
          typeof effect.name === 'string' &&
          seconds(effect.at, ANIMATION_MAX_SECONDS) &&
          (effect.align === undefined || effect.align === 'peak' || effect.align === 'start') &&
          (effect.volume === undefined || seconds(effect.volume, 1.5)) &&
          (effect.length === undefined || (seconds(effect.length, 60) && effect.length > 0))
      )
    if (
      !seconds(duration, ANIMATION_MAX_SECONDS) ||
      duration < 1 ||
      !seconds(bpm, 180) ||
      bpm < 60 ||
      (mood !== 'bright' && mood !== 'dark') ||
      (groove !== undefined && (!list(groove) || groove.length !== 2)) ||
      (finish !== undefined && !seconds(finish, ANIMATION_MAX_SECONDS)) ||
      !validEffects(effects) ||
      (music !== undefined &&
        (!music ||
          typeof music.name !== 'string' ||
          (music.from !== undefined && !seconds(music.from, 150)) ||
          (music.volume !== undefined && !seconds(music.volume, 1.5)))) ||
      !list(hits) ||
      !list(whooshes) ||
      !list(clicks)
    )
      return fail('Invalid soundtrack arguments.')
    if (music && (groove !== undefined || finish !== undefined))
      return fail('Use either music or the synthesized groove and finish, not both.')
    const options: SoundOptions = {
      duration,
      bpm,
      mood,
      groove: groove as [number, number] | undefined,
      hits,
      whooshes,
      clicks,
      finish: finish as number | undefined
    }
    const work = join(home(), 'work', randomUUID())
    try {
      const placed: string[] = []
      if (music) {
        const id = music.name as string
        if (!Object.hasOwn(ANIMATION_MUSIC, id))
          return fail('Unknown track. Use an exact name from animation_music.')
        onChunk?.('Fetching the music\n')
        const track = (await loadSounds(stop)).music.get(id)
        if (!track) return fail('That track is unavailable. Choose another.')
        await mkdir(work, { recursive: true })
        const from = (music.from as number | undefined) ?? ANIMATION_MUSIC[id].skip ?? 0
        const samples = await decodeSound(track, work, stop, { from, duration })
        if (!samples.left.length)
          return fail('from is past the end of that track. Use a smaller number.')
        options.track = { ...samples, volume: (music.volume as number | undefined) ?? 1 }
        placed.push(
          `Music: ${id} from ${from}s. Its strongest accents in the video: ${musicAccents(samples).join(', ') || 'none, it is even'}`
        )
      }
      if (effects.length) {
        onChunk?.('Fetching sound effects\n')
        const all = new Map((await loadSounds(stop)).effects.map((entry) => [entry.name, entry]))
        const unknown = effects.filter((effect) => !all.has(effect.name))
        if (unknown.length)
          return fail(
            `Unknown sounds: ${unknown.map((effect) => effect.name.slice(0, 80)).join(', ')}. Use exact names from animation_sfx.`
          )
        if (effects.some((effect) => effect.at >= duration))
          return fail('Every effect must land before the video ends.')
        await mkdir(work, { recursive: true })
        const audio = new Map<string, Pick<PlacedSound, 'left' | 'right'>>()
        for (const { name: sound } of effects)
          if (!audio.has(sound)) audio.set(sound, await decodeSound(all.get(sound)!, work, stop))
        options.effects = effects.map((effect) => {
          const samples = audio.get(effect.name)!
          const align = effect.align ?? 'peak'
          const lead = align === 'peak' ? soundPeak(samples).at : 0
          placed.push(
            `${effect.name} lands at ${effect.at}s${lead > 0.05 ? `, starting ${lead.toFixed(2)}s before` : ''}${lead > effect.at ? ' (its beginning is cut: place it later or choose a shorter one)' : ''}`
          )
          return {
            ...samples,
            at: effect.at,
            align,
            volume: effect.volume ?? 1,
            length: effect.length
          }
        })
      }
      await mkdir(join(directory, 'assets'), { recursive: true })
      await writeFile(join(directory, 'assets/music.wav'), synthesize(options))
      await writeCues(directory, {
        ...(music ? { music: music.name as string } : {}),
        cues: effects.map(({ name: sound, at }) => ({ name: sound, at })),
        viewed: !effects.length
      })
      return {
        ok: true,
        output: [
          `Wrote ${label}/assets/music.wav (${duration}s). Reference it from one <audio> element in index.html.`,
          ...placed,
          ...(effects.length
            ? ['Next: animation_check with moments: true, to see each event at its sound.']
            : [])
        ].join('\n')
      }
    } catch (error) {
      return fail(
        stop.aborted ? 'Stopped.' : error instanceof Error ? error.message : String(error)
      )
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => {})
    }
  }

  if (name === 'animation_render') {
    const gap = animationReviewGap(input.review, await readStoryboard(directory))
    if (gap) return fail(gap)
    if ((await readCues(directory))?.viewed === false)
      return fail(
        'The sounds changed since you last looked at them. Run animation_check with moments: true and see that each event happens at its sound.'
      )
  }

  return exclusive(async () => {
    const output = join(home(), 'work', randomUUID())
    try {
      stop.throwIfAborted()
      await mkdir(output, { recursive: true })
      if (name === 'animation_check') {
        const sounds = input.moments === true ? await readCues(directory) : undefined
        if (input.moments === true && !sounds?.cues.length)
          return fail('This project has no sound effects yet. Use animation_sound with effects.')
        // Several sounds can share one instant; nine distinct frames fit a sheet.
        const instants = [...new Set(sounds?.cues.map((cue) => cue.at))].sort((a, b) => a - b)
        const step = Math.max(1, instants.length / 9)
        const at = sounds
          ? instants.filter((_, i) => Math.floor(i / step) !== Math.floor((i - 1) / step))
          : input.at
        if (
          at !== undefined &&
          (!Array.isArray(at) ||
            !at.length ||
            at.length > 9 ||
            !at.every((time) => seconds(time, ANIMATION_MAX_SECONDS)))
        )
          return fail('at must list 1 to 9 times in seconds.')
        onChunk?.('Checking the composition and capturing stills\n')
        const [check, snapshot] = await Promise.all([
          hyperframes(['check', '--json'], directory, 4 * 60_000, stop),
          hyperframes(
            [
              'snapshot',
              '--no-end',
              '-o',
              join(output, 'stills'),
              ...(at ? ['--at', at.join(',')] : ['--frames', '9'])
            ],
            directory,
            4 * 60_000,
            stop
          )
        ])
        const report = animationReport(check.stdout)
        const shown = Array.isArray(at) ? at : []
        const sheet = await readFile(join(output, 'stills/contact-sheet.jpg')).catch(() => null)
        if (sheet && sounds) await writeCues(directory, { ...sounds, viewed: true })
        return {
          ok: report.ok && !!sheet,
          output: [
            // The pictures come first: a long list of warnings used to be all that got fixed.
            sheet
              ? sounds
                ? `Frames at the instant each sound lands, left to right:\n${shown
                    .map(
                      (time, i) =>
                        `${i + 1}. ${time}s: ${sounds.cues
                          .filter((cue) => cue.at === time)
                          .map((cue) => cue.name)
                          .join(' + ')}`
                    )
                    .join(
                      '\n'
                    )}\nIn each frame the thing that makes that sound must be touching, cutting, landing or arriving. If it is somewhere else, already gone or not visible, fix the movement or the time.`
                : `Stills captured in time order, left to right.\n${animationReview(await readStoryboard(directory))}`
              : `Could not capture stills. ${(snapshot.stderr || snapshot.stdout).slice(-800)}`,
            `Technical report:\n${report.text}`
          ].join('\n'),
          ...(sheet
            ? { image: `data:image/jpeg;base64,${sheet.toString('base64')}`, showModel: true }
            : {})
        }
      }
      if (name !== 'animation_render') return fail('Unknown animation tool.')
      onChunk?.('Rendering\n')
      const temp = join(output, 'render.mp4')
      const result = await hyperframes(
        ['render', '--quiet', '-q', 'delivery', '-o', temp],
        directory,
        30 * 60_000,
        stop
      )
      const size = await stat(temp).then(
        (info) => info.size,
        () => 0
      )
      if (result.code !== 0 || !size)
        return fail(`Render failed. ${(result.stderr || result.stdout).slice(-1500)}`)
      // The work folder may be on another drive, where neither link nor rename can reach.
      const local = join(cwd, 'videos', `.${randomUUID()}.partial`)
      try {
        await pipeline(createReadStream(temp), createWriteStream(local, { flags: 'wx' }))
        const path = await placeVideo(local, join(cwd, 'videos'), stem)
        return {
          ok: true,
          output: `Saved ${slashes(relative(cwd, path))} (${(size / 1e6).toFixed(1)} MB). No generation cost.`
        }
      } finally {
        await rm(local, { force: true })
      }
    } catch (error) {
      if (stop.aborted) return fail('Stopped before the video was finished.')
      return fail(error instanceof Error ? error.message : String(error))
    } finally {
      await rm(output, { recursive: true, force: true }).catch(() => {})
    }
  })
}
