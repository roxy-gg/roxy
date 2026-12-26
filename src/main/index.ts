import { shutdownCheatTools } from './services/cheat'
import { shutdownVideoTools } from './services/video'
import { shutdownEngineeringTools } from './services/engineering-tools'
import { app, shell, BrowserWindow, session, protocol } from 'electron'
import { serveWorkspaceMedia } from './services/workspace-inspector'
import { join } from 'path'
import { optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import macDockIcon from '../../resources/icon-mac.png?asset'
import { registerIpc } from './ipc'
import { getDb } from './db/database'
import { startAutomation, stopAutomation } from './services/automation'
import { stopAllTurns } from './services/turn-state'
import { listModels } from './services/models'
import { backfillUsageFromHistory } from './services/usage'
import { listConnectedProviders } from './db/repo'
import {
  setAppIcon,
  closeAll as closeAllBrowsers,
  keyForContents as browserKeyForContents
} from './services/browser'
import {
  BROWSER_PARTITION,
  credentialsFor as browserProxyCredentials
} from './services/browser-proxy'
import {
  APP_USER_MODEL_ID,
  setToastIcon,
  setToastWindow,
  setWindowFactory
} from './services/notifications'
import { cleanupToolOutputs } from './services/tool-output-store'
import { shutdownAllLsp } from './services/lsp'
import { shutdownAllMcp } from './services/mcp'
import { shutdownRemote } from './services/remote'
import { restoreTunnel, shutdownTunnel } from './services/mcp-tunnel'
import { CHANNELS } from '../shared/ipc'
import { shutdownCliProxy } from './services/cliproxy'
import { initAutoUpdater } from './services/updater'
import { initTracking, shutdownTracking } from './services/track'
import { killAllBackground, setPromptText, setAgentPromptText } from './harness'
import { PROMPT_TEXT, AGENT_PROMPT_TEXT } from '../shared/prompt-text'
import {
  OVERLAY_HEIGHT,
  applyWindowChrome,
  chromePlatform,
  initialBackgroundColor,
  initialOverlay
} from './services/window-chrome'
import { resolveThemeById } from './services/themes'
import * as repo from './db/repo'
import { setVoiceWindow, shutdownVoice } from './services/voice'
import { isNarreteCapturing, setNarreteWindow } from './services/narrete'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'roxy-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  }
])

const hosted = process.platform === 'linux' && process.argv.includes('--hosted')
if (hosted && !app.requestSingleInstanceLock()) app.exit(1)
let primaryWindow: BrowserWindow | null = null

function createWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin'
  const mainWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 760,
    minHeight: 480,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: initialBackgroundColor(),
    title: 'Roxy',
    // Native window controls, themed to match the app (no light OS title bar).
    titleBarStyle: 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 16, y: 17 } }
      : { titleBarOverlay: initialOverlay(OVERLAY_HEIGHT.main) }),
    ...(isMac ? {} : { icon }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })

  primaryWindow = mainWindow
  restoreTunnel((state) => {
    if (!mainWindow.isDestroyed() && !mainWindow.webContents.isCrashed())
      mainWindow.webContents.send(CHANNELS.tunnelState, state)
  })
  mainWindow.webContents.on('render-process-gone', () => shutdownTunnel())
  mainWindow.on('closed', () => {
    if (primaryWindow === mainWindow) {
      shutdownTunnel()
      primaryWindow = null
    }
  })

  mainWindow.on('ready-to-show', () => {
    // Repaint the native window controls from the active theme before the
    // window is first shown. The constructor can only reach built-in themes
    // synchronously; this covers a user theme, whose file has to be read.
    void resolveThemeById(repo.getSettings().activeThemeId, chromePlatform())
      .then((theme) => applyWindowChrome(mainWindow, theme))
      .catch(() => undefined)
    mainWindow.show()
  })

  // Open external links in the user's browser instead of a new Electron window.
  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // Load the Vite dev server in development, or the built HTML in production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // Clicking a completion toast has to raise THIS window, not whichever one
  // happens to be first in getAllWindows() (the agent browser opens its own).
  setToastWindow(mainWindow)
  setVoiceWindow(mainWindow)
  setNarreteWindow(mainWindow)

  return mainWindow
}

function focusMainWindow(): void {
  if (isNarreteCapturing()) return
  if (!primaryWindow || primaryWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (primaryWindow.isMinimized()) primaryWindow.restore()
  primaryWindow.show()
  primaryWindow.focus()
}

/**
 * Warm the models.dev catalog for each connected provider (so `modelCost` can
 * price rows), then run the one-time history backfill. Fully best-effort — any
 * failure just leaves backfilled rows unpriced, which real turns fill in later.
 */
async function warmCatalogThenBackfill(): Promise<void> {
  try {
    const providers = listConnectedProviders()
    // Pull each provider's catalog once; listModels caches it process-wide, which
    // is exactly what modelCost() reads from.
    await Promise.allSettled(providers.map((p) => listModels(p.id)))
  } catch {
    // ignore — backfill still runs, just possibly unpriced
  }
  backfillUsageFromHistory()
}

app.whenReady().then(() => {
  // NOT electronApp.setAppUserModelId from @electron-toolkit/utils: in dev it
  // substitutes `process.execPath`, and Windows prints the AUMID verbatim as
  // the toast's header - which is how a full C:\Users\... path ended up above
  // every notification. The id is constant so dev matches what ships.
  app.setAppUserModelId(APP_USER_MODEL_ID)
  // Give the agent's browser window the Roxy icon too (no asset import in the
  // browser service so the smoke's esbuild bundle stays happy).
  setAppIcon(icon)
  // Same icon on the toast; see the note in services/notifications.ts.
  setToastIcon(icon)
  // Inject the tuned per-model + per-agent prompt text into the harness (imported
  // via `?raw` here in the Vite-built entry, so the esbuild smoke bundle never
  // sees it).
  setPromptText(PROMPT_TEXT)
  setAgentPromptText(AGENT_PROMPT_TEXT)

  if (process.platform === 'darwin') {
    // Use the padded variant so the dock icon matches Apple's size convention
    // (the full-bleed resources/icon.png would render oversized next to native apps).
    app.dock?.setIcon(macDockIcon)
  }

  app.on('browser-window-created', (_, window) => {
    // Browser sessions register their own page-targeted F12 handler after construction.
    queueMicrotask(() => {
      if (!window.isDestroyed() && browserKeyForContents(window.webContents) === null)
        optimizer.watchWindowShortcuts(window)
    })
  })

  app.on('login', (event, webContents, _details, authInfo, callback) => {
    if (!authInfo.isProxy || webContents.session !== session.fromPartition(BROWSER_PARTITION))
      return
    event.preventDefault()
    void browserProxyCredentials(authInfo).then((credentials) => {
      if (credentials) callback(credentials.username, credentials.password)
      else callback()
    })
  })

  // Open the database (runs migrations) and wire up IPC before the first window.
  getDb()
  protocol.handle('roxy-media', serveWorkspaceMedia)
  if (hosted) {
    // Electron handles SIGTERM on Linux and enters the will-quit path below.
    void import('./hosting/runtime')
      .then(async ({ startHostedRuntime }) => {
        await startHostedRuntime()
        startAutomation()
      })
      .catch((error) => {
        console.error('Hosting startup failed', error)
        app.exit(1)
      })
    return
  }
  registerIpc()
  // Anonymous usage tracking (opt-out in Settings). Deliberately after the DB
  // and IPC are up so nothing here can delay the first window, and it owns its
  // own storage - a failure in it can't touch either.
  initTracking()
  startAutomation()
  // Sweep tool-output spill files older than the retention window (best-effort).
  void cleanupToolOutputs()
  // One-time: seed the usage/cost table from existing message history so the
  // dashboard isn't empty after upgrading. Warm the models.dev catalog first so
  // backfilled rows can be priced (else they'd all cost $0). Best-effort + async.
  void warmCatalogThenBackfill()

  // A toast clicked with every window closed (macOS keeps the app running)
  // has to be able to open one.
  setWindowFactory(createWindow)

  const mainWindow = createWindow()
  initAutoUpdater(mainWindow)

  app.on('activate', focusMainWindow)
  // Unlike activate (Dock/reopen), this also fires for macOS app switching.
  // Always prefer Roxy itself over the agent's separate browser windows.
  if (process.platform === 'darwin') app.on('did-become-active', focusMainWindow)
})

app.on('window-all-closed', () => {
  if (!hosted && process.platform !== 'darwin') {
    app.quit()
  }
})

// Kill any agent-started background processes (dev servers/watchers) on quit,
// cancel any in-flight background subagent tasks (Phase 11), and shut down any
// warm language servers (Phase 12).
// Flush tracking before final process teardown; it is deliberately best-effort.
let engineeringQuit = false
// Wait until windows accept closing, including unsaved-editor confirmation,
// before shutting down services. A cancelled quit must leave Roxy operational.
app.on('will-quit', (event) => {
  shutdownTunnel()
  if (!engineeringQuit) {
    event.preventDefault()
    engineeringQuit = true
    shutdownCheatTools()
    shutdownVideoTools()
    void shutdownEngineeringTools()
      .catch(console.error)
      .finally(() => {
        // Without windows the promise can settle before Electron clears its
        // quitting flag, so a synchronous second quit would be ignored.
        if (hosted) setImmediate(() => app.quit())
        else app.quit()
      })
    return
  }
  shutdownVoice()
  stopAutomation()
  stopAllTurns()
  shutdownTracking()
  killAllBackground()
  closeAllBrowsers()
  shutdownAllLsp()
  void shutdownAllMcp()
  shutdownRemote()
  // The Codex sidecar holds the user's subscription tokens - never leave it
  // running (and listening on loopback) after the app that owns it is gone.
  shutdownCliProxy()
})
