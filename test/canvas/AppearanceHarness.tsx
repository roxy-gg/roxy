import {
  ENGINEERING_TOOLS,
  engineeringPreferences,
  type EngineeringState
} from '../../src/shared/engineering-tools'
import { cheatPreferences, type CheatState } from '../../src/shared/cheat'
import { videoPreferences, type VideoState } from '../../src/shared/video'
import { createRoot } from 'react-dom/client'
import { VideoConfirm } from '../../src/renderer/src/components/VideoConfirm'
import './BackgroundHarness'
import { aggregateActivityDays } from '../../src/shared/activity'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { Sidebar } from '../../src/renderer/src/components/Sidebar'
import { BackgroundFrame } from '../../src/renderer/src/components/BackgroundFrame'
import Settings from '../../src/renderer/src/routes/Settings'
import { useRoxyStore } from '../../src/renderer/src/lib/store'
import { applyTheme } from '../../src/renderer/src/lib/theme'
import {
  BUILT_IN_THEMES,
  DEFAULT_THEME_ID,
  parseTheme,
  resolveTheme,
  serializeTheme,
  starterTheme,
  toThemeView,
  type ThemeFile
} from '../../src/shared/theme'

const engineeringCallbacks = new Set<(state: EngineeringState) => void>()
const cheatCallbacks = new Set<(state: CheatState) => void>()
let cheatState: CheatState = {
  supported: true,
  preferences: cheatPreferences(null),
  sources: {},
  downloading: null
}
export function setCheatState(patch: Partial<CheatState>): void {
  cheatState = { ...cheatState, ...patch }
  for (const callback of cheatCallbacks) callback(structuredClone(cheatState))
}
const videoCallbacks = new Set<(state: VideoState) => void>()
let videoState: VideoState = {
  preferences: videoPreferences(null),
  engine: { supported: true, installed: false, phase: null, error: null },
  connected: true,
  catalogError: false,
  confirmations: [],
  models: [
    {
      id: 'google/gemini-omni-1.2-flash',
      name: 'Google: Gemini Omni 1.2 Flash',
      resolutions: ['720p', '1080p', '4K'],
      durations: [3, 4, 5, 6, 7, 8, 9, 10],
      audio: 'always',
      pricing: {
        duration_seconds_with_audio: '0.104256',
        duration_seconds_with_audio_720p: '0.069504'
      }
    },
    {
      id: 'google/veo-3.1',
      name: 'Google: Veo 3.1',
      resolutions: ['720p', '1080p', '4K'],
      durations: [4, 6, 8],
      audio: 'toggle',
      pricing: { duration_seconds_with_audio: '0.40', duration_seconds_without_audio: '0.20' }
    }
  ]
}
export const videoAnswers: { id: string; approved: boolean }[] = []
export function setVideoState(patch: Partial<VideoState>): void {
  videoState = { ...videoState, ...patch }
  for (const callback of videoCallbacks) callback(structuredClone(videoState))
}
let engineeringState: EngineeringState = {
  supported: true,
  unsupported: [],
  platform: 'win32',
  installed: [],
  preferences: engineeringPreferences(null),
  batch: null,
  job: null,
  error: null
}
const engineeringChanged = (): void => {
  for (const callback of engineeringCallbacks) callback(structuredClone(engineeringState))
}
export function setEngineeringState(patch: Partial<EngineeringState>): void {
  engineeringState = { ...engineeringState, ...patch }
  engineeringChanged()
}
Object.assign(window.roxy, {
  hosting: {
    list: async () => [],
    subscriptions: async () => []
  } satisfies Pick<typeof window.roxy.hosting, 'list' | 'subscriptions'>,
  video: {
    state: async () => structuredClone(videoState),
    update: async (patch) => {
      setVideoState({ preferences: videoPreferences({ ...videoState.preferences, ...patch }) })
      return { ok: true }
    },
    install: async () =>
      setVideoState({ engine: { ...videoState.engine, phase: 'node', error: null } }),
    cancelInstall: async () =>
      setVideoState({ engine: { ...videoState.engine, phase: null, error: 'cancelled' } }),
    confirm: async (id, approved) => {
      videoAnswers.push({ id, approved })
      setVideoState({ confirmations: videoState.confirmations.filter((c) => c.id !== id) })
    },
    onChanged: (callback) => {
      videoCallbacks.add(callback)
      return () => videoCallbacks.delete(callback)
    }
  } satisfies typeof window.roxy.video,
  cheat: {
    state: async () => structuredClone(cheatState),
    update: async (patch) => {
      setCheatState({
        preferences: cheatPreferences({ ...cheatState.preferences, ...patch })
      })
      return { ok: true }
    },
    download: async (id) => {
      setCheatState({
        sources: {
          ...cheatState.sources,
          [id]: { path: '/test/source.zip', bytes: 100, sha256: 'a'.repeat(64) }
        }
      })
      return { ok: true }
    },
    cancel: async () => {},
    onChanged: (callback) => {
      cheatCallbacks.add(callback)
      return () => cheatCallbacks.delete(callback)
    }
  } satisfies typeof window.roxy.cheat,
  engineering: {
    state: async () => structuredClone(engineeringState),
    update: async (patch) => {
      engineeringState.preferences = engineeringPreferences({
        ...engineeringState.preferences,
        ...patch
      })
      engineeringChanged()
      return { ok: true }
    },
    install: async (id) => {
      engineeringState.installed = [...new Set([...engineeringState.installed, 'rea', id])]
      engineeringChanged()
      return { ok: true }
    },
    installAll: async (consent) => {
      if (!consent && !engineeringState.installed.includes('wireshark'))
        return { ok: false, error: 'permission' }
      engineeringState.installed = ENGINEERING_TOOLS.map(({ id }) => id)
      engineeringState.preferences = {
        enabled: true,
        guidance: true,
        groups: [...engineeringState.installed],
        disabledCalls: []
      }
      engineeringChanged()
      return { ok: true }
    },
    cancel: async () => {},
    onChanged: (callback) => {
      engineeringCallbacks.add(callback)
      return () => engineeringCallbacks.delete(callback)
    }
  } satisfies typeof window.roxy.engineering,
  system: {
    ...window.roxy.system,
    getVersions: async () => ({ app: 'test', electron: 'test', chrome: 'test', node: 'test' })
  },
  browser: {
    getProxy: async () => ({
      enabled: false,
      scheme: 'http',
      host: '',
      port: 0,
      username: '',
      hasPassword: false
    }),
    onProxyChanged: () => () => {}
  },
  forge: { listHosts: async () => [] },
  notifications: {
    soundLibrary: async () => ({ selectedId: null, sounds: [] }),
    onSoundsChanged: () => () => {},
    soundAudio: async () => null,
    toast: async () => {}
  },
  activity: {
    stats: async () =>
      aggregateActivityDays(
        new Map([
          ['2026-10-17', 12],
          ['2026-10-16', 8],
          ['2026-10-14', 4]
        ]),
        new Date(2026, 9, 17, 12).getTime(),
        371
      )
  },
  remote: {
    status: async () => ({
      phase: 'live',
      guests: 0,
      rev: 0,
      url: 'https://example.com',
      pin: '123456'
    })
  }
})
useRoxyStore.setState({ providers: [], refreshProviders: async () => {} })
window.roxy.settings.setFreshWorkstream = async (enabled) => ({
  ...useRoxyStore.getState().settings!,
  freshWorkstream: enabled
})
window.roxy.settings.setWorktreeSetupCommand = async (command) => ({
  ...useRoxyStore.getState().settings!,
  worktreeSetupCommand: command.trim()
})

let activeId = DEFAULT_THEME_ID
const custom: ThemeFile[] = []
const list = () => ({
  activeId,
  themes: [
    ...BUILT_IN_THEMES.map((t) => toThemeView(t, 'builtin')),
    ...custom.map((t) => toThemeView(t, 'user'))
  ],
  directory: '/test/themes',
  warnings: []
})
window.roxy.themes = {
  list: async () => list(),
  refresh: async () => list(),
  read: async (id) => serializeTheme(custom.find((t) => t.id === id)!),
  resolve: async (id) =>
    resolveTheme([...BUILT_IN_THEMES, ...custom].find((t) => t.id === (id ?? activeId))!),
  setActive: async (id) => {
    activeId = id
    const theme = await window.roxy.themes.resolve(id)
    applyTheme(theme)
    return theme
  },
  create: async ({ name, from }) => {
    const id = `custom-${custom.length}`
    const base = [...BUILT_IN_THEMES, ...custom].find((t) => t.id === from)
    custom.push(base ? { ...base, id, name } : starterTheme(id, name))
    return { ok: true, id }
  },
  save: async (id, source) => {
    const result = parseTheme(source)
    if (!result.ok) return result
    custom.splice(
      custom.findIndex((t) => t.id === id),
      1,
      result.theme
    )
    return { ok: true, id }
  },
  remove: async (id) => {
    custom.splice(
      custom.findIndex((t) => t.id === id),
      1
    )
    return { ok: true }
  },
  reveal: async () => {},
  onChanged: () => () => {}
}

export function AppearanceHarness(): JSX.Element {
  return (
    <MemoryRouter initialEntries={['/settings']}>
      <AppearancePages />
    </MemoryRouter>
  )
}

function AppearancePages(): JSX.Element {
  const { pathname } = useLocation()
  return (
    <div className="relative h-full w-full overflow-hidden">
      {/* Match App: the real chat sidebar stays mounted under secondary screens. */}
      <div
        id="main-sidebar-harness"
        className={
          pathname === '/' ? 'absolute inset-0' : 'invisible pointer-events-none absolute inset-0'
        }
      >
        <BackgroundFrame>
          <Sidebar />
        </BackgroundFrame>
      </div>
      {pathname !== '/' && (
        <div id="appearance-page" className="absolute inset-0 bg-bg">
          <Routes>
            <Route path="/settings/:section?" element={<Settings />} />
          </Routes>
        </div>
      )}
    </div>
  )
}

/** App owns the approval dialog, and this harness renders Settings without App. */
export function mountVideoConfirm(): void {
  const request = {
    prompt:
      'Medium close-up, 50mm. A barista pours steamed milk into a ceramic cup at dawn, slow push-in, warm window light, quiet cafe ambience.',
    model: 'google/veo-3.1',
    modelName: 'Google: Veo 3.1',
    format: 'vertical' as const,
    resolution: '1080p',
    duration: 6,
    audio: true
  }
  Object.assign(window, { videoAnswers })
  createRoot(document.body.appendChild(document.createElement('div'))).render(<VideoConfirm />)
  setVideoState({
    confirmations: [
      { ...request, id: 'a', estimate: 2.4 },
      { ...request, id: 'b', estimate: null }
    ]
  })
}
