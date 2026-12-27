const path = require('node:path')
const fs = require('node:fs/promises')
const { ensureBrowser, selectComposition, renderMedia, renderStill } = require('@remotion/renderer')
const [, , mode, job] = process.argv
const bundle = path.resolve(__dirname, '../../..', 'bundle')
async function main() {
  if (mode === 'setup') {
    await ensureBrowser()
    await require('@remotion/bundler').bundle({
      entryPoint: path.join(__dirname, 'shorts.jsx'),
      outDir: bundle,
      publicDir: null
    })
    return
  }
  const inputProps = JSON.parse(await fs.readFile(path.join(job, 'short.json'), 'utf8'))
  const options = {
    serveUrl: bundle,
    inputProps,
    chromiumOptions: { gl: 'swangle' },
    timeoutInMilliseconds: 90000
  }
  const composition = await selectComposition({ ...options, id: 'ShortsStudio' })
  if (mode === 'preview') {
    await renderStill({
      ...options,
      composition,
      frame: Math.floor(composition.durationInFrames * 0.5),
      scale: Math.min(1, 800 / Math.max(composition.width, composition.height)),
      imageFormat: 'png',
      output: path.join(job, 'preview.png')
    })
  } else {
    let last = -1
    await renderMedia({
      ...options,
      composition,
      codec: 'h264',
      concurrency: 2,
      outputLocation: path.join(job, 'short.mp4'),
      onProgress: ({ progress }) => {
        const percent = Math.floor(progress * 20) * 5
        if (percent > last) {
          console.log(`${percent}%`)
          last = percent
        }
      }
    })
  }
}
main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
