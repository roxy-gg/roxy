import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ALPINE_REVISION, type AlpineStage } from '../../shared/alpine'
import { activateRuntime, installPython } from './block-runtime'
import { extract, run } from './shorts-runtime'

export const alpineSupported = process.platform === 'win32' && process.arch === 'x64'
export const alpineRoot = (root: string) => join(root, 'alpine-' + ALPINE_REVISION.slice(0, 10))
const wheels = [
  [
    '56/85/35498b1821cf31c731b1882168db8924207ff3c06d8f0da53e1cc373a89d/moderngl-5.12.0-cp312-cp312-win_amd64.whl',
    '8698a59ad03539a2982125b7998efc1c107ba31d5d03437b6fcd72cb2c226922'
  ],
  [
    '17/d3/6619693ddad97011ca1c9aaeb82216ab2bfd54757be752b12f4e9a2fc489/glcontext-3.0.0-cp312-cp312-win_amd64.whl',
    'e80bb37ba727bd20c192f2754aea40c437a7665005c1001c10752f91913964e9'
  ],
  [
    'a2/84/dc08d77fbf3d87d3ee27f6a0c6dcce1de5829a64f2eae85a0ecc1f0daa73/scipy-1.17.1-cp312-cp312-win_amd64.whl',
    '41b71f4a3a4cab9d366cd9065b288efc4d4f3c0b37a91a8e0947fb5bd7f31d87'
  ],
  [
    '4a/90/b338326131ccb2aaa3c2c85d00f41822c0050139a4bfe723cfd95455bd2d/opencv_python_headless-4.13.0.92-cp37-abi3-win_amd64.whl',
    '77a82fe35ddcec0f62c15f2ba8a12ecc2ed4207c17b0902c7a3151ae29f37fb6'
  ],
  [
    '0b/d7/1959b9648791274998a9c3526f6d0ec8fd2233e4d4acce81bbae76b44b2a/python_dotenv-1.2.2-py3-none-any.whl',
    '1d8214789a24de455a8b8bd8ae6fe3c6b69a5e3d64aa8a8e5d68e694bbcb285a'
  ]
] as const

export function alpineChecks(root: string) {
  const dir = alpineRoot(root)
  const has = (...paths: string[]) => paths.every((file) => existsSync(join(dir, file)))
  const engine = has(
    'source/engine/__main__.py',
    'source/docs/img/tower.gif',
    'source/docs/img/flight.gif'
  )
  const python = has('python/python.exe', 'python/numpy/__init__.py', 'python/PIL/Image.py')
  const graphics = has(
    'python/moderngl/__init__.py',
    'python/glcontext/__init__.py',
    'python/scipy/__init__.py',
    'python/cv2/__init__.py',
    'python/dotenv/__init__.py'
  )
  const media = has('python/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v7.1.exe')
  const doctor = engine && python && graphics && media && has('verified')
  return { engine, python, graphics, media, doctor, test: doctor }
}

export function invokeAlpine(
  dir: string,
  args: string[],
  signal: AbortSignal,
  progress?: (chunk: string) => void
) {
  // Use the bundled ffmpeg and no cloud voice credentials, even on developer machines.
  return run(
    join(dir, 'python/python.exe'),
    ['-X', 'utf8', '-u', ...args],
    join(dir, 'source'),
    signal,
    progress,
    {
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      USERPROFILE: process.env.USERPROFILE,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      PATH: join(process.env.SystemRoot!, 'System32'),
      OPENBLAS_NUM_THREADS: '1'
    }
  )
}

export async function checkAlpine(
  dir: string,
  signal: AbortSignal,
  step: (stage: AlpineStage) => Promise<void>
) {
  await step('doctor')
  await invokeAlpine(dir, ['-m', 'engine', 'doctor'], signal)
  await step('test')
  const sample = join(dir, 'source/examples/quick-test')
  try {
    await invokeAlpine(dir, ['-m', 'engine', 'render', sample, '--quality', 'draft'], signal)
    await invokeAlpine(
      dir,
      ['-m', 'engine', 'check', sample, '--video', join(sample, 'out/draft.mp4')],
      signal
    )
  } finally {
    await rm(join(sample, 'out'), { recursive: true, force: true, maxRetries: 3 })
  }
}

export async function installAlpine(
  root: string,
  signal: AbortSignal,
  step: (stage: AlpineStage) => Promise<void>
) {
  if (!alpineSupported) throw Error('Automatic setup requires Windows x64')
  await mkdir(root, { recursive: true })
  const dir = await mkdtemp(join(root, '.alpine-'))
  try {
    await step('engine')
    await extract(
      dir,
      `https://codeload.github.com/nocodehack/animation-engine/tar.gz/${ALPINE_REVISION}`,
      '3649e6de04c074567371c633d7de4f205b51f7805b8966742318373f5ca40cb8',
      signal
    )
    await rename(join(dir, 'animation-engine-' + ALPINE_REVISION), join(dir, 'source'))
    await step('python')
    const python = await installPython(dir, signal)
    await writeFile(join(python, 'python312._pth'), 'python312.zip\n.\n../source\n', { signal })
    await step('graphics')
    for (const [path, digest] of wheels)
      await extract(python, 'https://files.pythonhosted.org/packages/' + path, digest, signal)
    await step('media')
    await extract(
      python,
      'https://files.pythonhosted.org/packages/2c/c6/fa760e12a2483469e2bf5058c5faff664acf66cadb4df2ad6205b016a73d/imageio_ffmpeg-0.6.0-py3-none-win_amd64.whl',
      '02fa47c83703c37df6bfe4896aab339013f62bf02c5ebf2dce6da56af04ffc0a',
      signal
    )
    await checkAlpine(dir, signal, step)
    await writeFile(join(dir, 'verified'), ALPINE_REVISION, { signal })
    signal.throwIfAborted()
    await activateRuntime(dir, alpineRoot(root))
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 4 })
  }
}
