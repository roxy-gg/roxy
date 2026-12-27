import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import sharp from 'sharp'

// Local preparation only. Never read a Roxy session or upload to a server.
const [, , file, target] = process.argv
if (!target) throw Error('Expected library-v1.json and an output directory outside Git')
const folder = resolve(target)
if (folder.startsWith(process.cwd())) throw Error('Choose a folder outside the repository')
const bundle = await build({
  entryPoints: ['src/main/services/animation-import.ts', 'src/shared/animation-library.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outdir: 'out/animation-export',
  write: false
})
const [sources, schema] = await Promise.all(
  bundle.outputFiles.map(
    (f) => import('data:text/javascript;base64,' + Buffer.from(f.contents).toString('base64'))
  )
)
const entries = schema.styleLibrary.parse(JSON.parse(await readFile(file, 'utf8')))
const movies = await (
  await fetch(
    'https://raw.githubusercontent.com/lemomo-ai/lemo-opuscar/439b98af08b04400f8fd8a8dd19cd773c0c96532/styleboard/films_repo.json'
  )
).json()
await mkdir(folder, { recursive: true })
const failures = []
let next = 0,
  done = 0
async function encode(input, output) {
  const child = spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-nostdin',
      '-y',
      '-threads',
      '2',
      '-filter_threads',
      '1',
      '-i',
      input,
      '-t',
      '12',
      '-an',
      '-sn',
      '-dn',
      '-map_metadata',
      '-1',
      '-vf',
      'fps=15,scale=480:270:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1',
      '-c:v',
      'libx264',
      '-threads',
      '2',
      '-preset',
      'fast',
      '-crf',
      '23',
      '-maxrate',
      '480k',
      '-bufsize',
      '500k',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      output
    ],
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
  )
  let error = ''
  child.stderr.on('data', (chunk) => {
    error = (error + chunk).slice(-300)
  })
  await new Promise((ok, fail) => {
    child.on('error', fail)
    child.on('close', (code) => (code ? fail(Error(error)) : ok()))
  })
  const size = (await stat(output)).size
  if (size > 1048576 || size < 800) throw Error('Unexpected preview size ' + size)
}
async function make(item) {
  const dest = join(folder, item.id)
  await mkdir(dest, { recursive: true })
  const url = sources.sampleUrl(item)
  const metadata = {
    title: item.name,
    description: item.description,
    collection: item.group,
    dimension: item.dimension,
    kind: schema.FOOTAGE_IDS.includes(item.id) ? 'footage' : 'style',
    credit: item.credit,
    source: item.source,
    originalId: item.id,
    sampleSource: url
  }
  for (const [name, data] of [
    ['metadata.json', JSON.stringify(metadata, null, 2) + '\n'],
    ['guide.md', item.guide],
    ['thumbnail.webp', Buffer.from(item.image.split(',')[1], 'base64')]
  ]) {
    await writeFile(join(dest, name), data, { flag: 'wx' }).catch((e) => {
      if (e.code !== 'EEXIST') throw e
    })
  }
  if (!url || (await stat(join(dest, 'preview.mp4')).catch(() => null))) return
  const tmp = join(tmpdir(), `roxy-sample-${process.pid}-${item.id}`)
  try {
    let bytes
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(85000), redirect: 'error' })
        if (!response.ok || !response.body) throw Error('HTTP ' + response.status)
        const chunks = []
        let size = 0
        for await (const chunk of response.body) {
          size += chunk.length
          if (size > 36 * 1024 * 1024) throw Error('Oversize')
          chunks.push(chunk)
        }
        bytes = Buffer.concat(chunks)
        if (
          item.group === 'Lemo-Opuscar' &&
          createHash('sha256').update(bytes).digest('hex') !== movies.films[item.id.slice(5)].sha256
        )
          throw Error('Hash mismatch')
        break
      } catch (e) {
        if (attempt === 2) throw e
      }
    }
    if (url.endsWith('.webp'))
      bytes = await sharp(bytes, { animated: true })
        .resize({ width: 480, height: 270, fit: 'inside' })
        .gif()
        .toBuffer()
    await writeFile(tmp, bytes)
    await encode(tmp, tmp + '.mp4')
    await rename(tmp + '.mp4', join(dest, 'preview.mp4'))
  } finally {
    await rm(tmp, { force: true })
    await rm(tmp + '.mp4', { force: true })
  }
}
async function worker() {
  while (next < entries.length) {
    const item = entries[next++]
    try {
      await make(item)
    } catch (e) {
      failures.push(item.id)
      console.error(item.id, e.message)
    }
    if (++done % 20 === 0) console.log(done, 'of', entries.length)
  }
}
await Promise.all(Array.from({ length: 4 }, worker))
await writeFile(
  join(folder, 'README.txt'),
  `Animation Workshop upload folder\n\nEach subfolder is one upload. Edit title in metadata.json or rename in the review page. Keep author, license and source information. guide.md contains the production reference. thumbnail.webp is required; preview.mp4 is optional, silent, and trimmed to at most 12 seconds.\n\nSign in on roxy.gg/animations/review after the server has been deployed. Select this folder or one subfolder. Check all metadata and rights before submitting. Leave auto-approval off to queue for review. No files are sent until you confirm. Do not put credentials or unrelated files here.\n`,
  { flag: 'wx' }
).catch((e) => {
  if (e.code !== 'EEXIST') throw e
})
console.log('Prepared', entries.length, 'entries. Failed:', failures)
if (failures.length) process.exitCode = 1
