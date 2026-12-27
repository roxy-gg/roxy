import {
  ENGINEERING_TOOLS,
  engineeringPreferences,
  type EngineeringState
} from '../../src/shared/engineering-tools'
import { DEFAULT_EXPORT, type AnimationState } from '../../src/shared/animation-tools'
import { englishStyle, STYLE_GROUPS } from '../../src/shared/animation-library'
import { cheatPreferences, type CheatState } from '../../src/shared/cheat'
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
let importedStyles = false
let animationState: AnimationState = {
  choice: null,
  alpineReady: false,
  alpineSetup: {
    supported: true,
    checks: {
      engine: false,
      python: false,
      graphics: false,
      media: false,
      doctor: false,
      test: false
    }
  },
  blockReady: false,
  blockSetup: {
    supported: true,
    studio: false,
    checks: { engine: false, blender: false, python: false, media: false, test: false }
  },
  studioReady: false,
  output: DEFAULT_EXPORT,
  enabled: false,
  installed: [],
  guidance: true,
  ready: false,
  downloading: false
}
const animationCallbacks = new Set<(state: AnimationState) => void>()
function changeAnimation(patch: Partial<AnimationState>): void {
  animationState = { ...animationState, ...patch }
  for (const cb of animationCallbacks) cb(animationState)
}
Object.assign(window.roxy, {
  animation: {
    installAlpine: async () =>
      changeAnimation({
        alpineReady: true,
        alpineSetup: {
          supported: true,
          checks: {
            engine: true,
            python: true,
            graphics: true,
            media: true,
            doctor: true,
            test: true
          }
        }
      }),
    installBlocks: async () =>
      changeAnimation({
        blockReady: true,
        blockSetup: {
          supported: true,
          studio: false,
          checks: { engine: true, blender: true, python: true, media: true, test: true }
        }
      }),
    demo: async () => 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=',
    browse: async (query, cursor) =>
      !query && !cursor && importedStyles
        ? {
            entries: [
              {
                id: 'workshop-style-00000000-0000-4000-8000-000000000002',
                originalId: 'lemo-art-deco',
                name: 'Duplicate',
                group: 'Studio',
                dimension: '2D',
                description: '',
                credit: 'Test',
                source: '',
                image: '',
                workshop: true
              }
            ],
            nextCursor: 24
          }
        : {
            entries: [
              {
                id: 'workshop-style-00000000-0000-4000-8000-000000000001',
                name: 'Workshop test',
                group: 'Studio',
                dimension: '2D',
                description: 'Test style',
                credit: 'Test',
                source: '',
                image: '',
                workshop: true
              }
            ],
            nextCursor: null
          },
    media: async () => 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=',
    library: async () =>
      importedStyles
        ? Object.entries(STYLE_GROUPS).flatMap(([group, ids]) =>
            ids.map((id) => ({
              group,
              id,
              name: id,
              dimension: '2D' as const,
              description: 'Test description',
              credit: 'Test credit',
              ...englishStyle(id, 'Test credit'),
              source: '',
              image: 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs='
            }))
          )
        : [],
    guide: async (id) => 'Test guide for ' + id,
    importLibrary: async () => {
      importedStyles = true
      return true
    },
    state: async () => animationState,
    update: async (patch) => {
      if (patch.choice?.mode === 'workshop')
        patch.installed = [...new Set([...animationState.installed, patch.choice.id])]
      if (
        patch.installed &&
        !patch.choice &&
        animationState.choice?.mode === 'workshop' &&
        !patch.installed.includes(animationState.choice.id)
      )
        patch.choice = null
      changeAnimation(patch)
    },
    install: async (workshopOnly) =>
      changeAnimation({ ready: true, studioReady: !workshopOnly || animationState.studioReady }),
    cancel: async () => {},
    onChanged: (cb) => {
      animationCallbacks.add(cb)
      return () => animationCallbacks.delete(cb)
    }
  } satisfies typeof window.roxy.animation,
  hosting: {
    list: async () => [],
    subscriptions: async () => []
  } satisfies Pick<typeof window.roxy.hosting, 'list' | 'subscriptions'>,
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
