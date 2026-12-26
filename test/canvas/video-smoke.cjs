const assert = require('node:assert/strict')
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
let server, win
const errors = []
const wait = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms))
const evaluate = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`, true)
const click = async (selector) => {
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  await wait()
}
const until = async (code) => {
  for (let i = 0; i < 150; i++) {
    if (await evaluate(`return ${code}`)) return
    await wait()
  }
  throw new Error(code)
}
const shot = async (name) => {
  const out = path.join(__dirname, '../.out')
  await fs.mkdir(out, { recursive: true })
  await wait(400)
  // A hidden window hands back its previous frame first.
  await win.webContents.capturePage()
  await wait(400)
  await fs.writeFile(path.join(out, name), (await win.webContents.capturePage()).toPNG())
}
app
  .whenReady()
  .then(async () => {
    const { createServer } = await import('vite')
    server = await createServer({
      configFile: path.join(__dirname, 'vite.config.mjs'),
      server: {
        host: '127.0.0.1',
        port: 3117,
        strictPort: true,
        fs: {
          allow: [
            path.join(__dirname, '../..'),
            await fs.realpath(path.join(__dirname, '../../node_modules'))
          ]
        }
      }
    })
    await server.listen()
    win = new BrowserWindow({
      width: 1100,
      height: 900,
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false }
    })
    win.webContents.on('console-message', (_event, level, text) => {
      if (level >= 3) errors.push(text)
    })
    await win.loadURL('http://127.0.0.1:3117/?appearance')
    await until(`!!document.querySelector('#settings-video')`)
    await click('#settings-video')
    await until(`!!document.querySelector('[data-video-estimate]')`)
    const prefs = () => evaluate('return (await window.roxy.video.state()).preferences')
    assert.equal((await prefs()).enabled, false, 'off by default')

    await click('[data-video-control] [role="switch"]')
    await click('[data-video-format="vertical"] input')
    assert.equal((await prefs()).enabled, true)
    assert.equal((await prefs()).format, 'vertical')
    assert.equal((await prefs()).mode, 'animation', 'the free method is the default')
    await click('[data-video-mode="generative"] input')
    assert.equal((await prefs()).mode, 'generative')
    const engine = () =>
      evaluate(`return document.querySelector('[data-video-animation]').textContent`)
    await click('[data-video-engine] button')
    assert.match(await engine(), /Downloading Node\.js/)
    await click('[data-video-engine] button')
    assert.match(await engine(), /Installation cancelled/)
    await shot('video-settings-engine.png')
    const estimate = () =>
      evaluate(`return document.querySelector('[data-video-estimate]').textContent`)
    assert.match(await estimate(), /\$0\.63/)
    await evaluate(`
      const select = document.querySelector('#video-model')
      select.value = 'google/veo-3.1'
      select.dispatchEvent(new Event('change', { bubbles: true }))`)
    await wait()
    assert.match(await estimate(), /\$2\.40/)
    await click('[data-video-defaults] [role="switch"]')
    assert.match(await estimate(), /\$1\.20/, 'turning sound off changes the price')
    await shot('video-settings.png')

    // The dialog is mounted by App, which this harness does not render; mount it here.
    const root = '/@fs/' + path.resolve(__dirname, '../..').replaceAll('\\', '/')
    await evaluate(`
      const { mountVideoConfirm } = await import(${JSON.stringify(root + '/test/canvas/AppearanceHarness.tsx')})
      mountVideoConfirm()`)
    await until(`!!document.querySelector('[data-video-confirm][open]')`)
    assert.equal(await evaluate('return document.activeElement.textContent'), 'Cancel')
    assert.match(
      await evaluate(`return document.querySelector('[data-video-confirm]').textContent`),
      /Vertical.*\$2\.40.*1 more video/s
    )
    await shot('video-confirm.png')
    await click('[data-video-confirm] button:last-child')
    await until(`!document.querySelector('[data-video-confirm]').textContent.includes('1 more')`)
    assert.equal(
      await evaluate(`return document.querySelector('[data-video-cost]').textContent`),
      'Unknown'
    )
    await click('[data-video-confirm] button:first-child')
    await until(`!document.querySelector('[data-video-confirm]')`)
    assert.deepEqual(await evaluate('return window.videoAnswers'), [
      { id: 'a', approved: true },
      { id: 'b', approved: false }
    ])
    assert.deepEqual(errors, [])
    console.log('AI video UI smoke passed')
  })
  .catch((error) => {
    console.error(error, errors)
    process.exitCode = 1
  })
  .finally(async () => {
    await server?.close()
    app.exit(process.exitCode ?? 0)
  })
