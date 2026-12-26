import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { Clapperboard } from 'lucide-react'
import {
  estimateVideoCost,
  fitVideoSettings,
  VIDEO_FORMATS,
  type VideoError,
  type VideoFormat,
  type VideoPreferences,
  type VideoState,
  VIDEO_MODES,
  type VideoMode
} from '@shared/video'
import { ANIMATION_LENGTHS, type AnimationEngineState } from '@shared/animation'
import { api } from '../lib/api'
import { cn } from '../lib/cn'
import { formatUsd } from '../lib/video'
import { Button, Switch } from './ui'

const SELECT =
  'min-w-0 max-w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-text outline-accent disabled:opacity-40'

const FORMAT = {
  horizontal: { label: 'video.horizontal', help: 'video.horizontalHelp', shape: 'h-6 w-10' },
  vertical: { label: 'video.vertical', help: 'video.verticalHelp', shape: 'h-10 w-6' }
} as const satisfies Record<VideoFormat, { label: string; help: string; shape: string }>

const MODE = {
  animation: { label: 'video.animation', help: 'video.animationHelp' },
  generative: { label: 'video.generative', help: 'video.generativeHelp' }
} as const satisfies Record<VideoMode, { label: string; help: string }>

/** Install, progress and failure states of the local rendering engine. */
function EngineStatus({ engine }: { engine: AnimationEngineState }): JSX.Element {
  const { t } = useTranslation()
  if (!engine.supported)
    return <p className="text-xs text-warning">{t('video.engine.unsupported')}</p>
  if (engine.installed && !engine.phase)
    return (
      <p role="status" className="text-xs text-text-subtle">
        {t('video.engine.installed')}
      </p>
    )
  return (
    <div className="flex flex-wrap items-center gap-3" data-video-engine>
      <div className="min-w-0 flex-1">
        <p role="status" className="text-xs text-text">
          {t(engine.phase ? `video.engine.phase.${engine.phase}` : 'video.engine.missing')}
        </p>
        {!engine.phase && (
          <p className="mt-1 text-[11px] text-text-muted">{t('video.engine.missingHelp')}</p>
        )}
        {engine.error && !engine.phase && (
          <p role="alert" className="mt-1 text-xs text-danger">
            {t(`video.engine.error.${engine.error}`)}
          </p>
        )}
      </div>
      {engine.phase ? (
        <Button size="sm" onClick={() => void api.video.cancelInstall()}>
          {t('common.cancel')}
        </Button>
      ) : (
        <Button size="sm" onClick={() => void api.video.install()}>
          {t('video.engine.install')}
        </Button>
      )}
    </div>
  )
}

export function VideoTools({ active = true }: { active?: boolean }): JSX.Element {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const [state, setState] = useState<VideoState | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<VideoError | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!active) return
    let disposed = false
    const accept = (next: VideoState): void => {
      if (!disposed) setState(next)
    }
    const fail = (): void => {
      if (!disposed) setError('runtime')
    }
    setLoading(true)
    const off = api.video.onChanged(accept)
    // Show saved settings at once; the catalog needs the network.
    void api.video
      .state()
      .then(accept)
      .then(() => api.video.state(true))
      .then(accept)
      .catch(fail)
      .finally(() => {
        if (!disposed) setLoading(false)
      })
    return () => {
      disposed = true
      off()
    }
  }, [active, attempt])

  const update = async (patch: Partial<VideoPreferences>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.video.update(patch)
      if (!result.ok) setError(result.error)
      setState(await api.video.state())
    } catch {
      setError('runtime')
    } finally {
      setBusy(false)
    }
  }

  const preferences = state?.preferences
  const model = state?.models.find((m) => m.id === preferences?.model)
  const fitted = model && preferences ? fitVideoSettings(model, preferences) : undefined
  const cost = model && fitted ? estimateVideoCost(model, fitted) : null

  return (
    <div className="space-y-5" data-video-tools>
      <header>
        <h2 id="settings-video-title" className="text-sm font-semibold text-text">
          {t('video.title')}
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-text-muted">{t('video.description')}</p>
      </header>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {t(`video.errors.${error}`)}
        </p>
      )}
      {state && preferences && (
        <>
          <section
            className="space-y-3 rounded-xl border border-border bg-surface p-4"
            data-video-control
          >
            <div className="flex items-center gap-3">
              <Clapperboard aria-hidden="true" className="h-5 w-5 shrink-0 text-accent" />
              <h3 className="min-w-0 flex-1 text-sm font-medium text-text">{t('video.enable')}</h3>
              <Switch
                label={t('video.enable')}
                checked={preferences.enabled}
                disabled={busy}
                onChange={(enabled) => void update({ enabled })}
              />
            </div>
            <p className="text-xs leading-relaxed text-text-muted">{t('video.enableHelp')}</p>
            {preferences.enabled && (state.connected || state.engine.installed) && (
              <p className="text-xs leading-relaxed text-text-muted">{t('video.howTo')}</p>
            )}
          </section>

          <section
            className="space-y-4 rounded-xl border border-border bg-surface p-4"
            data-video-defaults
          >
            <div>
              <h3 className="text-sm font-medium text-text">{t('video.defaults')}</h3>
              <p className="mt-1 text-xs leading-relaxed text-text-muted">
                {t('video.defaultsHelp')}
              </p>
            </div>

            <fieldset disabled={busy} className="min-w-0">
              <legend className="mb-2 text-xs font-medium text-text">{t('video.mode')}</legend>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {VIDEO_MODES.map((mode) => (
                  <label
                    key={mode}
                    data-video-mode={mode}
                    className={cn(
                      'cursor-pointer rounded-lg border p-3 focus-within:outline-2 focus-within:outline-accent',
                      preferences.mode === mode
                        ? 'border-accent bg-accent/10 inset-ring-2 inset-ring-accent'
                        : 'border-border bg-surface-2'
                    )}
                  >
                    <input
                      type="radio"
                      name="video-mode"
                      className="sr-only"
                      checked={preferences.mode === mode}
                      onChange={() => void update({ mode })}
                    />
                    <span className="block text-xs font-medium text-text">
                      {t(MODE[mode].label)}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-text-muted">
                      {t(MODE[mode].help)}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset disabled={busy} className="min-w-0">
              <legend className="mb-2 text-xs font-medium text-text">{t('video.format')}</legend>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {(Object.keys(VIDEO_FORMATS) as VideoFormat[]).map((format) => (
                  <label
                    key={format}
                    data-video-format={format}
                    className={cn(
                      'flex cursor-pointer items-center gap-3 rounded-lg border p-3 focus-within:outline-2 focus-within:outline-accent',
                      preferences.format === format
                        ? 'border-accent bg-accent/10 inset-ring-2 inset-ring-accent'
                        : 'border-border bg-surface-2'
                    )}
                  >
                    <input
                      type="radio"
                      name="video-format"
                      className="sr-only"
                      checked={preferences.format === format}
                      onChange={() => void update({ format })}
                    />
                    <span
                      aria-hidden="true"
                      className="flex h-10 w-10 shrink-0 items-center justify-center"
                    >
                      <span
                        className={cn(
                          'rounded',
                          FORMAT[format].shape,
                          preferences.format === format ? 'bg-accent' : 'bg-text-subtle/40'
                        )}
                      />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-xs font-medium text-text">
                        {t(FORMAT[format].label)}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-text-muted">
                        {t(FORMAT[format].help)}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-medium text-text">{t('video.audio')}</p>
              <Switch
                label={t('video.audio')}
                checked={preferences.audio}
                disabled={busy}
                onChange={(audio) => void update({ audio })}
              />
            </div>
          </section>

          <section
            className="space-y-4 rounded-xl border border-border bg-surface p-4"
            data-video-animation
          >
            <h3 className="text-sm font-medium text-text">{t('video.animation')}</h3>
            <EngineStatus engine={state.engine} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="video-animation-length" className="text-xs font-medium text-text">
                {t('video.duration')}
              </label>
              <select
                id="video-animation-length"
                className={SELECT}
                disabled={busy}
                value={preferences.animationLength}
                onChange={(e) => void update({ animationLength: Number(e.target.value) })}
              >
                {ANIMATION_LENGTHS.map((length) => (
                  <option key={length} value={length}>
                    {t('video.seconds', { count: length })}
                  </option>
                ))}
              </select>
            </div>
          </section>

          <section
            className="space-y-4 rounded-xl border border-border bg-surface p-4"
            data-video-generative
          >
            <h3 className="text-sm font-medium text-text">{t('video.generative')}</h3>
            <div className="flex flex-wrap items-center gap-3">
              <p
                role="status"
                className={cn(
                  'min-w-0 flex-1 text-xs',
                  state.connected ? 'text-text-subtle' : 'text-warning'
                )}
              >
                {t(state.connected ? 'video.connected' : 'video.connect')}
              </p>
              {!state.connected && (
                <Button size="sm" onClick={() => navigate('/settings/accounts')}>
                  {t('video.connectAction')}
                </Button>
              )}
            </div>
            {!state.models.length ? (
              <div className="flex flex-wrap items-center gap-3">
                <p role="status" className="text-xs text-text-muted">
                  {t(loading ? 'video.loading' : 'video.errors.catalog')}
                </p>
                {!loading && (
                  <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
                    {t('video.retry')}
                  </Button>
                )}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="video-model" className="text-xs font-medium text-text">
                    {t('video.model')}
                  </label>
                  <select
                    id="video-model"
                    className={SELECT}
                    disabled={busy}
                    value={preferences.model}
                    onChange={(e) => {
                      const next = state.models.find((m) => m.id === e.target.value)
                      if (!next) return
                      const { resolution, duration } = fitVideoSettings(next, preferences)
                      void update({ model: next.id, resolution, duration })
                    }}
                  >
                    {!model && (
                      <option value={preferences.model}>
                        {t('video.modelUnavailable', { model: preferences.model })}
                      </option>
                    )}
                    {state.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
                {model && fitted && (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="video-resolution" className="text-xs font-medium text-text">
                        {t('video.resolution')}
                      </label>
                      <select
                        id="video-resolution"
                        className={SELECT}
                        disabled={busy}
                        value={fitted.resolution}
                        onChange={(e) => void update({ resolution: e.target.value })}
                      >
                        {model.resolutions.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="video-duration" className="text-xs font-medium text-text">
                        {t('video.duration')}
                      </label>
                      <select
                        id="video-duration"
                        className={SELECT}
                        disabled={busy}
                        value={fitted.duration}
                        onChange={(e) => void update({ duration: Number(e.target.value) })}
                      >
                        {model.durations.map((d) => (
                          <option key={d} value={d}>
                            {t('video.seconds', { count: d })}
                          </option>
                        ))}
                      </select>
                    </div>
                    {model.audio !== 'toggle' && (
                      <p className="text-[11px] text-text-muted">
                        {t(model.audio === 'always' ? 'video.audioAlways' : 'video.audioNever')}
                      </p>
                    )}
                    <div className="border-t border-border pt-3" data-video-estimate>
                      <p role="status" className="text-xs font-medium text-text">
                        {cost === null
                          ? t('video.estimateUnknown')
                          : t('video.estimate', { cost: formatUsd(cost, i18n.language) })}
                      </p>
                      <p className="mt-1 text-[11px] text-text-muted">{t('video.estimateHelp')}</p>
                    </div>
                  </>
                )}
              </>
            )}
          </section>
        </>
      )}
    </div>
  )
}
