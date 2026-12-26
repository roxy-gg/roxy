import assert from 'node:assert/strict'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { mkdtempSync, promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createServer, type ViteDevServer } from 'vite'
import {
  registerNotificationSoundIpc,
  getSoundLibrary
} from '../src/main/services/notification-sounds'
import {
  getSettings,
  setNotifyOnComplete,
  setNotifyBotsOnComplete,
  setBotNotificationIcon
} from '../src/main/db/repo'
import { closeDb } from '../src/main/db/database'
import { CHANNELS } from '../src/shared/ipc'
import { BUILTIN_NOTIFICATION_SOUNDS } from '../src/shared/notification-sounds'

const temp = mkdtempSync(path.join(os.tmpdir(), 'roxy-sound-ui-'))
app.setPath('userData', temp)
app.on('window-all-closed', () => {})
let window: BrowserWindow
let server: ViteDevServer | undefined
const errors: string[] = []
const wait = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50))
const evaluate = (code: string): Promise<any> =>
  window.webContents.executeJavaScript(`(async () => { ${code} })()`, true)
async function until(code: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await evaluate(`return !!(${code})`)) return
    await wait()
  }
  throw Error(
    `Timed out: ${code}\n${JSON.stringify(errors)}\n${await evaluate('return document.activeElement?.outerHTML')}\n${await evaluate('return document.body.innerText')}`
  )
}
async function button(label: string): Promise<void> {
  await evaluate(
    `Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(label)} || b.getAttribute('aria-label') === ${JSON.stringify(label)}).click()`
  )
  await wait()
}

async function expandPreferences(): Promise<void> {
  await until(`document.querySelector('#settings-notifications-complete')`)
  await evaluate(`for (const id of ['settings-notifications-complete', 'settings-notifications-bots']) {
    const button = document.getElementById(id);
    if (button.getAttribute('aria-expanded') === 'false') button.click();
  }`)
}

async function reload(): Promise<void> {
  await window.reload()
  await expandPreferences()
}

async function screenshot(name: string): Promise<void> {
  const rect =
    await evaluate(`const r = document.querySelector('main > div').getBoundingClientRect();
    return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) };`)
  await fs.writeFile(`test/.out/${name}.png`, (await window.webContents.capturePage(rect)).toPNG())
}

async function run(): Promise<void> {
  const base = 'http://127.0.0.1:3119'
  const url = `${base}/notification-sounds.html`
  process.env.ELECTRON_RENDERER_URL = url
  server = await createServer({
    configFile: path.resolve('test/canvas/vite.config.mjs'),
    server: { host: '127.0.0.1', port: 3119, strictPort: true }
  })
  await server.listen()
  registerNotificationSoundIpc()
  ipcMain.handle(CHANNELS.settingsGetAll, () => getSettings())
  ipcMain.handle(CHANNELS.settingsSetNotifyOnComplete, (_event, enabled) =>
    setNotifyOnComplete(enabled)
  )
  ipcMain.handle(CHANNELS.settingsSetNotifyBotsOnComplete, (_event, enabled) =>
    setNotifyBotsOnComplete(enabled)
  )
  ipcMain.handle(CHANNELS.settingsSetBotNotificationIcon, (_event, enabled) =>
    setBotNotificationIcon(enabled)
  )
  let toastCount = 0
  let lastToast: unknown[] = []
  ipcMain.handle(CHANNELS.notifyToast, (_event, ...args) => {
    lastToast = args
    toastCount++
  })
  const source = path.join(temp, 'Demo sound.mp3')
  await fs.copyFile('test/fixtures/notification.mp3', source)
  let picked = source
  dialog.showOpenDialog = async () => ({ canceled: !picked, filePaths: picked ? [picked] : [] })
  window = new BrowserWindow({
    width: 960,
    height: 800,
    show: false,
    webPreferences: {
      preload: path.resolve('test/.out/sound-preload.cjs'),
      sandbox: true,
      contextIsolation: true
    }
  })
  window.webContents.on('console-message', (_event, level, message) => {
    if (level >= 3) errors.push(message)
  })
  await window.loadURL(url)
  await until(`document.querySelector('#notification-sound:not(:disabled)')`)
  assert.equal(
    await evaluate(`return document.querySelector('#notification-sound-options').hidden`),
    true,
    'sound controls start collapsed'
  )
  assert.equal(
    await evaluate(`return document.querySelector('#bot-notification-sound-options').hidden`),
    true,
    'bot customization starts collapsed'
  )
  assert.equal(await evaluate(`return document.querySelectorAll('[role=switch]').length`), 3)
  await fs.mkdir('test/.out', { recursive: true })
  await fs.writeFile(
    'test/.out/notifications-compact.png',
    (await window.webContents.capturePage()).toPNG()
  )
  await screenshot('notifications-pr-compact')
  await expandPreferences()
  await screenshot('notifications-pr-expanded')
  await window.setContentSize(390, 800)
  await wait()
  await screenshot('notifications-pr-mobile')
  await window.setContentSize(960, 800)
  await wait()
  assert.equal(getSettings().notifyOnComplete, true, 'chats default on')
  assert.equal(getSettings().notifyBotsOnComplete, true, 'bots default on')
  assert.equal(getSoundLibrary().selectedId, null, 'chats use default chime')
  assert.equal(getSoundLibrary().botSelectedId, 'same-as-chats', 'bots inherit chat sound')
  assert.equal(
    await evaluate(
      `return document.querySelectorAll('[role=switch]')[1].getAttribute('aria-checked')`
    ),
    'true'
  )
  assert.equal(
    await evaluate(`return document.querySelector('[role=switch]').getAttribute('aria-checked')`),
    'true'
  )
  // Keep exercising sound changes and previews while both categories are disabled.
  await evaluate(`document.querySelectorAll('[role=switch]')[0].click()`)
  await until(
    `document.querySelectorAll('[role=switch]')[0].getAttribute('aria-checked') === 'false'`
  )
  await evaluate(`document.querySelectorAll('[role=switch]')[1].click()`)
  await until(
    `document.querySelectorAll('[role=switch]')[1].getAttribute('aria-checked') === 'false'`
  )
  await evaluate(`document.querySelector('#notification-sound').click()`)
  await until(`document.querySelectorAll('[role=menuitemradio]').length === 17`)
  assert.equal(
    await evaluate(`return document.querySelectorAll('[role=menu] [role=menuitem]').length`),
    0,
    'built-in sounds cannot be deleted'
  )
  await button('Bell')
  await until(`document.querySelector('#notification-sound-value').textContent.trim() === 'Bell'`)
  assert.equal(getSoundLibrary().selectedId, 'builtin:bell')
  assert.equal(getSoundLibrary().sounds.length, 0, 'built-ins do not consume import slots')
  await reload()
  await until(`document.querySelector('#notification-sound-value')?.textContent.trim() === 'Bell'`)
  assert.deepEqual(
    await evaluate(`
      const context = new AudioContext();
      try {
        const durations = [];
        for (const name of ${JSON.stringify(BUILTIN_NOTIFICATION_SOUNDS)}) {
          const source = await window.roxy.notifications.soundAudio('builtin:' + name);
          const bytes = Uint8Array.from(atob(source.split(',')[1]), c => c.charCodeAt(0));
          const buffer = await context.decodeAudioData(bytes.buffer);
          if (buffer.duration < 0.1 || buffer.duration > 5 || buffer.numberOfChannels !== 1)
            throw new Error('Invalid built-in: ' + name);
          durations.push(buffer.duration);
        }
        return durations.length;
      } finally { await context.close(); }
    `),
    16,
    'all bundled assets decode in Chromium'
  )
  await evaluate(`window.__builtinPreview = null;
    HTMLMediaElement.prototype.play = function() { window.__builtinPreview = this.src; return Promise.resolve(); };`)
  await button('Test notification')
  await until(`window.__builtinPreview?.startsWith('data:audio/wav;base64,')`)
  assert.equal(toastCount, 1)
  toastCount = 0
  await reload()
  await until(`document.querySelector('#notification-sound-value')?.textContent.trim() === 'Bell'`)
  await evaluate(`document.querySelector('#notification-sound').click()`)
  await until(`document.querySelector('[role=menu]')`)
  await button('Default')
  await until(
    `document.querySelector('#notification-sound-value').textContent.trim() === 'Default'`
  )
  await button('Import sound')
  await until(
    `document.querySelector('#notification-sound').getAttribute('aria-disabled') === 'false'`
  )
  await evaluate(`document.querySelector('#notification-sound').click()`)
  await until(`document.querySelectorAll('[role=menuitemradio]').length === 18`)
  assert.equal(getSoundLibrary().selectedId, null)
  assert.equal(getSettings().notifyOnComplete, false)
  await until(`document.activeElement === document.querySelector('[role=menuitemradio]')`)
  window.webContents.focus()
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'End' })
  await until(`document.activeElement.getAttribute('aria-label') === 'Delete Demo sound'`)
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Up' })
  await until(`document.activeElement.textContent.trim() === 'Demo sound'`)
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
  window.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' })
  await until(
    `document.querySelector('#notification-sound-value').textContent.trim() === 'Demo sound' && document.querySelector('#notification-sound').getAttribute('aria-disabled') === 'false'`
  )
  assert.equal(
    await evaluate(`return document.activeElement.id`),
    'notification-sound',
    'keyboard selection retains focus'
  )
  const selected = getSoundLibrary().selectedId
  assert.ok(selected)
  await fs.rm(source)
  await reload()
  await until(
    `document.querySelector('#notification-sound-value')?.textContent.trim() === 'Demo sound'`
  )
  await evaluate(`window.__audioSources = []; window.__audioPlays = 0; window.__audioStops = 0;
    window.__originalPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function() {
      window.__audioSources.push(this.src); window.__audioPlays++;
      return window.__originalPlay.call(this);
    };
    const pause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.pause = function() { window.__audioStops++; return pause.call(this); };`)
  assert.equal(
    await evaluate(`return document.querySelectorAll('svg.lucide-play').length`),
    2,
    'each category has a notification test'
  )
  await button('Test notification')
  await until(`window.__audioPlays === 1`)
  assert.ok(await evaluate(`return window.__audioSources[0].startsWith('data:audio/mpeg;base64,')`))
  await button('Test notification')
  await until(`window.__audioPlays === 2`)
  assert.ok(
    await evaluate(`return window.__audioStops > 0`),
    'another preview stops the previous audio'
  )
  assert.equal(getSettings().notifyOnComplete, false)
  await button('Test notification')
  await until(`window.__audioPlays === 3`)
  assert.equal(toastCount, 3)
  // Rejected custom playback retries the bundled sound, without dropping the toast.
  await evaluate(`HTMLMediaElement.prototype.play = function() {
    window.__audioSources.push(this.src); window.__audioPlays++;
    return this.src.startsWith('data:') ? Promise.reject(new Error('decode failed')) : Promise.resolve();
  };`)
  await button('Test notification')
  await until(`window.__audioPlays === 5`)
  assert.equal(toastCount, 4)
  assert.ok(await evaluate(`return window.__audioSources.at(-1).includes('chime.wav')`))
  // Missing custom copy falls back before playback.
  await fs.rm(path.join(temp, 'notification-sounds', `${selected}.mp3`))
  await button('Test notification')
  await until(`window.__audioPlays === 6`)
  assert.equal(toastCount, 5)
  assert.ok(await evaluate(`return window.__audioSources.at(-1).includes('chime.wav')`))
  await window.setContentSize(390, 800)
  await wait()
  assert.equal(
    await evaluate(`return document.documentElement.scrollWidth <= innerWidth`),
    true,
    'narrow layout does not overflow'
  )
  await evaluate(`document.querySelector('#notification-sound').click()`)
  await until(`document.querySelector('[role=menu]')`)
  assert.equal(
    await evaluate(`const rect = document.querySelector('[role=menu]').getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;`),
    true,
    'menu fits the narrow viewport'
  )
  assert.equal(
    await evaluate(`const menu = document.querySelector('[role=menu]');
      const rect = menu.getBoundingClientRect();
      const selected = document.activeElement.getBoundingClientRect();
      return menu.scrollHeight > menu.clientHeight && selected.top >= rect.top && selected.bottom <= rect.bottom;`),
    true,
    'the long menu scrolls the selected sound into view on mobile'
  )
  await evaluate(
    `document.querySelector('[role=switch]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`
  )
  await until(`!document.querySelector('[role=menu]')`)
  await fs.mkdir('test/.out', { recursive: true })
  await fs.writeFile(
    'test/.out/notification-sounds-mobile.png',
    (await window.webContents.capturePage()).toPNG()
  )
  window.setContentSize(960, 800)
  await wait()
  await fs.writeFile(
    'test/.out/notification-sounds-desktop.png',
    (await window.webContents.capturePage()).toPNG()
  )
  assert.equal(
    await evaluate(`return document.querySelector('[aria-label="Delete Demo sound"]') === null`),
    true,
    'delete is only visible inside the menu'
  )
  await evaluate(`document.querySelector('#notification-sound').focus()`)
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' })
  await until(
    `document.querySelector('[role=menuitemradio][aria-checked=true]') === document.activeElement`
  )
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' })
  await until(`document.activeElement.getAttribute('aria-label') === 'Delete Demo sound'`)
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Home' })
  await until(`document.activeElement.textContent.trim() === 'Default'`)
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
  await until(`!document.querySelector('[role=menu]')`)
  assert.equal(await evaluate(`return document.activeElement.id`), 'notification-sound')
  await evaluate(`document.querySelector('#notification-sound').click()`)
  await until(`document.querySelector('[role=menu]')`)
  await fs.writeFile(
    'test/.out/notification-sounds-menu.png',
    (await window.webContents.capturePage()).toPNG()
  )
  await button('Delete Demo sound')
  await until(
    `document.querySelector('#notification-sound-value').textContent.trim() === 'Default' && document.querySelector('#notification-sound').getAttribute('aria-disabled') === 'false'`
  )
  assert.equal(
    await evaluate(`return document.activeElement.id`),
    'notification-sound',
    'deletion retains focus'
  )
  assert.equal(getSoundLibrary().selectedId, null)
  assert.equal(getSettings().notifyOnComplete, false)
  picked = ''
  await button('Import sound')
  await until(
    `!document.querySelector('section').getAttribute('aria-busy') || document.querySelector('section').getAttribute('aria-busy') === 'false'`
  )
  assert.equal(
    await evaluate(`return document.querySelector('[role=alert]')`),
    null,
    'cancel is silent'
  )
  picked = path.join(temp, 'bad.mp3')
  await fs.writeFile(picked, 'not audio')
  await button('Import sound')
  await until(`document.querySelector('[role=alert]')`)
  assert.ok(
    await evaluate(
      `return document.querySelector('[role=alert]').textContent.includes('could not be decoded')`
    )
  )
  assert.equal(getSoundLibrary().sounds.length, 0)
  await evaluate(`document.querySelector('[role=switch]').click()`)
  await until(`document.querySelector('[role=switch]').getAttribute('aria-checked') === 'true'`)
  assert.equal(getSettings().notifyOnComplete, true)
  const unauthorized = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.resolve('test/.out/sound-preload.cjs'),
      sandbox: true,
      contextIsolation: true
    }
  })
  await unauthorized.loadURL('data:text/html,untrusted')
  assert.equal(
    await unauthorized.webContents.executeJavaScript('window.roxy.notifications.soundAudio()'),
    null
  )
  assert.deepEqual(
    await unauthorized.webContents.executeJavaScript('window.roxy.notifications.selectSound(null)'),
    { ok: false, error: 'readFailed' }
  )
  unauthorized.destroy()
  ipcMain.removeHandler(CHANNELS.notifySoundsGet)
  ipcMain.handle(CHANNELS.notifySoundsGet, () => {
    throw Error('Library unavailable')
  })
  await reload()
  await until(`document.querySelector('[role=alert]')`)
  assert.equal(
    await evaluate(`return document.querySelector('[aria-label="Test notification"]').disabled`),
    false,
    'Test remains available without the library'
  )
  await evaluate(`window.__fallbackSource = null;
    HTMLMediaElement.prototype.play = function() { window.__fallbackSource = this.src; return Promise.resolve(); };`)
  await button('Test notification')
  await until(`window.__fallbackSource?.includes('chime.wav')`)
  assert.equal(toastCount, 6, 'library load failure does not block the toast')
  ipcMain.removeHandler(CHANNELS.notifySoundsGet)
  ipcMain.handle(CHANNELS.notifySoundsGet, () => getSoundLibrary())
  await reload()
  await until(`document.querySelector('#bot-notification-sound:not(:disabled)')`)
  await evaluate(`document.querySelector('#bot-notification-sound').click()`)
  await until(`document.querySelectorAll('[role=menuitemradio]').length === 18`)
  await button('Signal')
  await until(
    `document.querySelector('#bot-notification-sound-value').textContent.trim() === 'Signal'`
  )
  assert.equal(getSoundLibrary().botSelectedId, 'builtin:signal')
  assert.equal(getSoundLibrary().selectedId, null, 'bot selection leaves project sound unchanged')
  await evaluate(`document.querySelectorAll('[role=switch]')[1].click()`)
  await until(
    `document.querySelectorAll('[role=switch]')[1].getAttribute('aria-checked') === 'true'`
  )
  assert.equal(getSettings().notifyBotsOnComplete, true)
  await evaluate(`document.querySelectorAll('[role=switch]')[0].click()`)
  await until(
    `document.querySelectorAll('[role=switch]')[0].getAttribute('aria-checked') === 'false'`
  )
  assert.equal(getSettings().notifyBotsOnComplete, true)
  await evaluate(`window.__botAudio = null;
    HTMLMediaElement.prototype.play = function() { window.__botAudio = this.src; return Promise.resolve(); };`)
  await button('Test bot notification')
  await until(`window.__botAudio?.startsWith('data:audio/wav;base64,')`)
  assert.deepEqual(lastToast, ['Roxy', 'Bot notification preview', 'Bot response ready.', '', true])
  await evaluate(`document.querySelectorAll('[role=switch]')[2].click()`)
  await until(
    `document.querySelectorAll('[role=switch]')[2].getAttribute('aria-checked') === 'false'`
  )
  await button('Test bot notification')
  assert.equal(lastToast[4], false)
  await reload()
  await until(
    `document.querySelector('#bot-notification-sound-value')?.textContent.trim() === 'Signal'`
  )
  assert.equal(
    await evaluate(
      `return document.querySelectorAll('[role=switch]')[2].getAttribute('aria-checked')`
    ),
    'false'
  )
  await window.setContentSize(390, 800)
  await evaluate(
    `document.querySelector('#bot-notification-sound').scrollIntoView({ block: 'center' }); document.querySelector('#bot-notification-sound').click()`
  )
  await until(`document.querySelector('[role=menu]')`)
  assert.equal(
    await evaluate(
      `const r = document.querySelector('[role=menu]').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.height > 100`
    ),
    true
  )
  await fs.writeFile(
    'test/.out/bot-notifications-mobile.png',
    (await window.webContents.capturePage()).toPNG()
  )
  await window.setContentSize(960, 800)
  await evaluate(
    `document.querySelector('#bot-notification-sound').click(); document.querySelector('main').scrollTo(0, 0)`
  )
  await fs.writeFile(
    'test/.out/bot-notifications-desktop.png',
    (await window.webContents.capturePage()).toPNG()
  )
  assert.deepEqual(errors, [])
  console.log(
    'Sound UI and real IPC: import, select, reload, preview, fallback, delete, cancel, errors, opt-in, untrusted caller, desktop/mobile passed'
  )
}

void app
  .whenReady()
  .then(run)
  .then(
    async () => {
      window?.destroy()
      await server?.close()
      closeDb()
      app.exit(0)
    },
    async (error) => {
      console.error(error)
      window?.destroy()
      await server?.close()
      closeDb()
      app.exit(1)
    }
  )
