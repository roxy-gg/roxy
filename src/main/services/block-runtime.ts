import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile, readFile } from 'node:fs/promises'
import { join, delimiter } from 'node:path'
import { extract, run } from './shorts-runtime'
import { BLOCK_REVISION, type BlockStage } from '../../shared/block-studio'

export const blockSupported = process.platform === 'win32' && process.arch === 'x64'
export const blockRoot = (root: string) => join(root, 'blocks-' + BLOCK_REVISION.slice(0, 10))
export const blockEngine = (dir: string) => join(dir, 'source', 'skills', 'roblox-engine', 'engine')
const blender = 'blender-5.2.6-windows-x64'
const media = 'ffmpeg-9.1-essentials_build'
export function blockFiles(dir: string) {
  const bin = join(dir, media, 'bin')
  return {
    engine: join(blockEngine(dir), 'story.py'),
    python: join(dir, 'python', 'python.exe'),
    numpy: join(dir, 'python/numpy/__init__.py'),
    pillow: join(dir, 'python/PIL/Image.py'),
    media: join(bin, 'ffmpeg.exe'),
    probe: join(bin, 'ffprobe.exe'),
    blender: join(dir, blender, 'blender.exe'),
    test: join(dir, 'verified')
  }
}
export function blockChecks(root: string) {
  const files = blockFiles(blockRoot(root))
  return {
    engine: existsSync(files.engine),
    python: existsSync(files.python) && existsSync(files.numpy) && existsSync(files.pillow),
    media: existsSync(files.media) && existsSync(files.probe),
    blender: existsSync(files.blender),
    test: existsSync(files.test)
  }
}
export function blocksReady(root: string) {
  return blockSupported && Object.values(blockChecks(root)).every(Boolean)
}

export async function invokeBlock(
  dir: string,
  program: 'python' | 'blender' | 'media' | 'probe',
  args: string[],
  signal: AbortSignal,
  progress?: (message: string) => void
) {
  const files = blockFiles(dir)
  let stdout = ''
  await run(
    files[program],
    args,
    blockEngine(dir),
    signal,
    (chunk) => {
      stdout = (stdout + chunk).slice(-16000)
      progress?.(chunk)
    },
    {
      ...process.env,
      PATH: [join(dir, media, 'bin'), join(dir, 'python'), process.env.PATH].join(delimiter),
      BLENDER: files.blender,
      PYTHONUTF8: '1',
      SETS_DRESS: '0',
      ENGINE_UPSCALE: 'lanczos'
    }
  )
  return stdout
}

export async function checkBlock(dir: string, signal: AbortSignal) {
  await invokeBlock(
    dir,
    'python',
    ['-X', 'utf8', '-c', 'import numpy, PIL.Image, story; print(numpy.__version__)'],
    signal
  )
  await invokeBlock(dir, 'blender', ['--version'], signal)
  await invokeBlock(dir, 'probe', ['-version'], signal)
  await invokeBlock(
    dir,
    'media',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=size=64x64:rate=1',
      '-frames:v',
      '1',
      '-c:v',
      'libx264',
      '-f',
      'null',
      '-'
    ],
    signal
  )
  const job = await mkdtemp(join(dir, 'check-'))
  try {
    const path = join(job, 'story.json')
    await writeFile(
      path,
      JSON.stringify({
        title: 'A small hello',
        fps: 24,
        auto_acting: false,
        camera: 'static_wide',
        cast: [
          {
            name: 'Pip',
            shirt: '#288B87',
            pants: '#364568',
            skin: '#C78C65',
            hair_style: 'none',
            face_family: 'drawn',
            face: 'smile'
          }
        ],
        scenes: [
          {
            set: { preset: 'classroom', desks: [] },
            seconds: 2,
            cast: [{ name: 'Pip', at: [0, 0], yaw: 0 }],
            beats: [
              { t: 0.25, who: 'Pip', pose: 'wave_R', face: 'grin' },
              { t: 1.35, who: 'Pip', pose: 'idle', face: 'smile' }
            ]
          }
        ]
      })
    )
    const result = await invokeBlock(
      dir,
      'python',
      ['-X', 'utf8', 'story.py', path, '--tier', 'draft', '--jobs', '1', '--frames', '0-1'],
      signal
    )
    if (!result.includes('STORY PASS') || !existsSync(join(job, 'scenes/s01/out/draft/0000.png')))
      throw Error(
        'Scene test failed: ' +
          result +
          ' ' +
          (await readFile(join(job, 'scenes/s01/log.txt'), 'utf8').catch(() => '')).slice(-1200)
      )
  } finally {
    await rm(job, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function activateBlocks(root: string, dir: string, signal: AbortSignal) {
  await checkBlock(dir, signal)
  await writeFile(join(dir, 'verified'), BLOCK_REVISION, { signal })
  signal.throwIfAborted()
  await activateRuntime(dir, blockRoot(root))
}

export async function activateRuntime(dir: string, target: string) {
  const previous = dir + '-previous'
  const replacing = existsSync(target)
  if (replacing) await rename(target, previous)
  try {
    await rename(dir, target)
  } catch (e) {
    if (replacing) await rename(previous, target)
    throw e
  }
  if (replacing) await rm(previous, { recursive: true, force: true, maxRetries: 3 })
}

export async function installBlocks(
  root: string,
  signal: AbortSignal,
  step: (stage: BlockStage) => Promise<void>
) {
  if (!blockSupported) throw Error('Automatic setup requires Windows x64')
  await mkdir(root, { recursive: true })
  const dir = await mkdtemp(join(root, '.blocks-'))
  try {
    await step('engine')
    await extract(
      dir,
      `https://codeload.github.com/nocodehack/nocodehack-roblox-engine/tar.gz/${BLOCK_REVISION}`,
      '604c04fcc1e657ed9043089c7e9b126601854c1c112497bb7c6eb95bf16c2db7',
      signal
    )
    await rename(join(dir, 'nocodehack-roblox-engine-' + BLOCK_REVISION), join(dir, 'source'))
    await step('python')
    await installPython(dir, signal)
    // Embedded Python only imports from this explicit, relocatable list.
    await writeFile(
      join(dir, 'python', 'python312._pth'),
      'python312.zip\n.\n../source/skills/roblox-engine/engine\n../source/skills/roblox-engine/engine/tools\n'
    )
    await step('media')
    await extract(
      dir,
      `https://www.gyan.dev/ffmpeg/builds/packages/${media}.zip`,
      'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
      signal,
      125
    )
    await step('blender')
    await extract(
      dir,
      `https://mirrors.ocf.berkeley.edu/blender/release/Blender5.2/${blender}.zip`,
      '005457c5228eb777adadc3587a8d8eef864cac730b92001f6cffd1918c1f033e',
      signal,
      400
    )
    await step('test')
    await activateBlocks(root, dir, signal)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 4 })
  }
}

export async function installPython(dir: string, signal: AbortSignal) {
  const python = join(dir, 'python')
  await mkdir(python)
  await extract(
    python,
    'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip',
    '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3',
    signal
  )
  await extract(
    python,
    'https://files.pythonhosted.org/packages/2d/57/8aeaf160312f7f489dea47ab61e430b5cb051f59a98ae68b7133ce8fa06a/numpy-2.3.5-cp312-cp312-win_amd64.whl',
    '86945f2ee6d10cdfd67bcb4069c1662dd711f7e2a4343db5cecec06b87cf31aa',
    signal
  )
  await extract(
    python,
    'https://files.pythonhosted.org/packages/3d/17/688626d192d7261bbbf98846fc98995726bddc2c945344b65bec3a29d731/pillow-12.1.1-cp312-cp312-win_amd64.whl',
    '21329ec8c96c6e979cd0dfd29406c40c1d52521a90544463057d2aaa937d66a6',
    signal
  )
  return python
}
