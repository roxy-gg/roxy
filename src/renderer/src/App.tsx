import { useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useRoxyStore } from './lib/store'
import roxy from './assets/roxy.png'
import Onboarding from './routes/Onboarding'
import Chat from './routes/Chat'
import Integrations from './routes/Integrations'
import Settings from './routes/Settings'
import { VideoConfirm } from './components/VideoConfirm'

function Splash(): JSX.Element {
  return (
    <div className="flex h-full w-full items-center justify-center bg-bg">
      <img
        src={roxy}
        alt="Roxy"
        className="h-14 w-14 animate-pulse sq sq-2xl rounded-2xl object-cover inset-ring-1 inset-ring-border"
      />
    </div>
  )
}

function AppRoutes({ onboarded }: { onboarded: boolean }): JSX.Element {
  const { pathname } = useLocation()
  const chatVisible = onboarded && pathname === '/'

  return (
    <div className="relative h-full w-full overflow-hidden bg-bg">
      {/* Chat is the expensive screen: a cold mount rebuilds up to 30 markdown/tool
          messages, the whole sidebar, two ResizeObservers, and the transcript's
          scroll measurements before the first frame can paint. Settings used to
          replace this tree, so its Back button was synchronous but still looked
          frozen while all of that work ran again.

          Keep Chat mounted and laid out behind secondary routes instead.
          `visibility:hidden` suppresses paint, hit-testing, focus and accessibility
          exposure without `display:none`'s cold-layout penalty. Returning to `/`
          is now only a layer reveal, and component-local state such as transcript
          pagination and scroll position survives the trip. */}
      {onboarded && (
        <div
          className={
            chatVisible ? 'absolute inset-0' : 'pointer-events-none invisible absolute inset-0'
          }
        >
          <Chat />
        </div>
      )}

      {!chatVisible && (
        <div className="absolute inset-0 z-10 bg-bg">
          <Routes>
            <Route path="/onboarding" element={<Onboarding />} />
            <Route path="/" element={onboarded ? null : <Navigate to="/onboarding" replace />} />
            <Route path="/integrations" element={<Integrations />} />
            <Route path="/skills" element={<Navigate to="/settings/skills" replace />} />
            <Route path="/mcp" element={<Navigate to="/settings/mcp" replace />} />
            <Route path="/themes" element={<Navigate to="/settings/background" replace />} />
            <Route path="/settings/:section?" element={<Settings />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      )}
    </div>
  )
}

export default function App(): JSX.Element {
  const ready = useRoxyStore((s) => s.ready)
  const settings = useRoxyStore((s) => s.settings)
  const bootstrap = useRoxyStore((s) => s.bootstrap)
  const refreshLiveState = useRoxyStore((s) => s.refreshLiveState)
  const ensureModels = useRoxyStore((s) => s.ensureModels)
  const providers = useRoxyStore((s) => s.providers)

  useEffect(() => {
    bootstrap()
  }, [bootstrap])

  useEffect(() => {
    if (!ready) return
    const refresh = (): void => {
      if (!document.hidden) void refreshLiveState()
    }
    const timer = window.setInterval(refresh, 30_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [ready, refreshLiveState])

  useEffect(() => {
    const copilots = providers.filter((p) => p.seedId === 'github-copilot')
    if (!ready || !copilots.length) return
    const refresh = (): void => {
      if (document.visibilityState !== 'hidden') copilots.forEach((p) => void ensureModels(p.id))
    }
    refresh()
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [ready, providers, ensureModels])

  if (!ready) return <Splash />

  const onboarded = settings?.onboardingCompleted ?? false

  return (
    <HashRouter>
      <AppRoutes onboarded={onboarded} />
      <VideoConfirm />
    </HashRouter>
  )
}
