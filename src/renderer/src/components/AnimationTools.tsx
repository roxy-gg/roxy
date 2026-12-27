import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeftRight,
  Check,
  Clapperboard,
  Download,
  Play,
  Square,
  ChevronRight,
  ArrowLeft,
  MountainSnow,
  Boxes,
  Film,
  Compass,
  Search,
  LoaderCircle
} from 'lucide-react'
import { drawAnimationFrame } from '@shared/animation-frame'
import { LIBRARY_IDS, isFootage, type StyleCard } from '@shared/animation-library'
import {
  ANIMATION_PACKS,
  DEFAULT_EXPORT,
  exportSettings,
  type AnimationExport,
  PACK_IDS,
  animationGuidance,
  animationSchemas,
  type AnimationChoice,
  type AnimationPreferences,
  isBuiltin,
  type AnimationPack,
  type AnimationState
} from '@shared/animation-tools'
import { api } from '../lib/api'
import { Button, Input, Switch } from './ui'
import { EngineSetup, Presets } from './ShortsStudio'

type Mode = AnimationChoice['mode']
const paths = [
  ['alpine', MountainSnow],
  ['blocks', Boxes],
  ['shorts', Film],
  ['workshop', Compass]
] as const

function ExportDefaults({
  output,
  busy,
  save
}: {
  output: AnimationExport
  busy: boolean
  save: (value: AnimationExport) => void
}): JSX.Element {
  const { t } = useTranslation()
  const [draft, setDraft] = useState({
    width: String(output.width),
    height: String(output.height),
    fps: String(output.fps)
  })
  const fields = ['width', 'height', 'fps'] as const
  const parsed = exportSettings.safeParse({
    width: Number(draft.width),
    height: Number(draft.height),
    fps: Number(draft.fps)
  })
  const changed = fields.some((key) => Number(draft[key]) !== output[key])
  const original = fields.every((key) => output[key] === DEFAULT_EXPORT[key])
  function field(key: keyof AnimationExport): JSX.Element {
    return (
      <label className="min-w-0 space-y-1.5 text-xs text-text-muted">
        <span>{t(`animationTools.${key}`)}</span>
        <Input
          type="number"
          data-export={key}
          required
          min={key === 'fps' ? 1 : 64}
          max={key === 'fps' ? 60 : 3840}
          step={key === 'fps' ? 1 : 2}
          value={draft[key]}
          onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
          className="tabular-nums"
        />
      </label>
    )
  }
  return (
    <form
      data-export-settings
      className="space-y-3 py-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!busy && changed && parsed.success) save(parsed.data)
      }}
    >
      <h3 className="text-sm font-medium text-text">{t('animationTools.exportSettings')}</h3>
      <p className="text-xs leading-relaxed text-text-muted">{t('animationFlow.exportHint')}</p>
      <fieldset disabled={busy} className="flex min-w-0 flex-wrap items-end gap-3">
        <div className="grid min-w-0 flex-[1_1_300px] grid-cols-[1fr_auto_1fr_0.8fr] items-end gap-2">
          {field('width')}
          <Button
            type="button"
            variant="ghost"
            className="w-8 px-0"
            data-export-swap
            title={t('animationTools.swap')}
            aria-label={t('animationTools.swap')}
            onClick={() => setDraft({ ...draft, width: draft.height, height: draft.width })}
          >
            <ArrowLeftRight className="size-4" />
          </Button>
          {field('height')}
          {field('fps')}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={!changed || !parsed.success}>
            {t('animationTools.saveExport')}
          </Button>
          {(!original || changed) && (
            <Button
              size="sm"
              variant="ghost"
              type="button"
              data-export-reset
              onClick={() => {
                setDraft({
                  width: String(DEFAULT_EXPORT.width),
                  height: String(DEFAULT_EXPORT.height),
                  fps: String(DEFAULT_EXPORT.fps)
                })
                if (!original) save(DEFAULT_EXPORT)
              }}
            >
              {t('animationTools.resetExport')}
            </Button>
          )}
        </div>
      </fieldset>
      {!parsed.success && (
        <p role="alert" className="text-xs text-danger">
          {t('animationTools.exportLimits')}
        </p>
      )}
    </form>
  )
}

function Guide({ card }: { card: StyleCard }): JSX.Element {
  const { t } = useTranslation()
  const [guide, setGuide] = useState<string>()
  return (
    <details className="text-xs leading-relaxed text-text-muted">
      <summary className="cursor-pointer">{t('animationTools.prompt')}</summary>
      <p className="my-2 select-text">{card.description}</p>
      <details
        className="mb-2"
        onToggle={(event) => {
          if (event.currentTarget.open && !guide)
            void api.animation
              .guide(card.id)
              .then(setGuide)
              .catch(() => setGuide(t('animationTools.error')))
        }}
      >
        <summary className="cursor-pointer">{t('animationTools.sourceGuide')}</summary>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words select-text rounded-lg bg-surface-2 p-2 text-[11px]">
          {guide ?? t('animationTools.loading')}
        </pre>
      </details>
      <p className="mt-2 text-text-subtle">{card.credit}</p>
      <p className="text-text-subtle">{t('animationTools.licenseNote')}</p>
      {card.workshop && (
        <p className="my-2 select-text whitespace-pre-wrap break-all">{card.source}</p>
      )}
      {!card.workshop && card.source.startsWith('https://github.com/') && (
        <button
          className="text-accent hover:underline"
          onClick={() => void api.system.openExternal(card.source)}
        >
          {t('animationTools.source')}
        </button>
      )}
    </details>
  )
}

function Reference({
  card,
  playing,
  toggle
}: {
  card: StyleCard
  playing: boolean
  toggle: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)
  const [poster, setPoster] = useState(card.image)
  const [video, setVideo] = useState<string>()
  useEffect(() => {
    if (!card.workshop || card.image) return
    let live = true
    api.animation
      .media(card.id, 'thumbnail')
      .then((data) => {
        if (live) setPoster(data)
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [card.id, card.image, card.workshop])
  useEffect(() => {
    if (!card.hasPreview || !playing) {
      setVideo(undefined)
      return
    }
    let live = true
    api.animation
      .media(card.id, 'preview')
      .then((data) => {
        if (live) setVideo(data)
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [card.id, card.hasPreview, playing])
  const sample = video ?? card.sample
  const image = (
    <img
      loading="lazy"
      className="block aspect-video w-full bg-black object-contain"
      alt={card.name}
      src={poster || undefined}
    />
  )
  if (!card.sample && !card.hasPreview) return image
  const Icon = playing ? Square : Play
  const fail = (): void => {
    setFailed(true)
    if (playing) toggle()
  }
  return (
    <>
      <button
        type="button"
        className="group relative block w-full bg-black"
        aria-label={t(playing ? 'animationTools.stop' : 'animationTools.play', { name: card.name })}
        onClick={() => {
          setFailed(false)
          toggle()
        }}
      >
        {!playing || !sample ? (
          image
        ) : video || sample.endsWith('.mp4') ? (
          <video
            className="block aspect-video w-full object-contain"
            muted
            autoPlay
            loop
            playsInline
            poster={poster}
            src={sample}
            onError={fail}
          />
        ) : (
          <img
            className="block aspect-video w-full object-contain"
            referrerPolicy="no-referrer"
            src={sample}
            alt={card.name}
            onError={fail}
          />
        )}
        <span className="absolute bottom-2 right-2 rounded-full bg-black/60 p-2 text-white group-hover:bg-black/80">
          <Icon aria-hidden="true" className="size-3 fill-current" />
        </span>
      </button>
      {failed && (
        <p className="p-2 text-xs text-text-muted" role="alert">
          {t('animationTools.sampleError')}
        </p>
      )}
    </>
  )
}

function Sample({
  id,
  playing,
  toggle
}: {
  id: AnimationPack
  playing: boolean
  toggle: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const canvas = useRef<HTMLCanvasElement>(null)
  const name = t(`animationTools.builtinTitles.${id}`)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    const scene = { style: id, title: name, seconds: 4 }
    if (!playing) {
      drawAnimationFrame(ctx, scene, 0.68)
      return
    }
    const start = performance.now()
    let frame: number
    const paint = (now: number): void => {
      drawAnimationFrame(ctx, scene, (Math.max(0, now - start) % 4000) / 4000)
      frame = requestAnimationFrame(paint)
    }
    frame = requestAnimationFrame(paint)
    return () => cancelAnimationFrame(frame)
  }, [playing, id, name])
  const Icon = playing ? Square : Play
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={t(playing ? 'animationTools.stop' : 'animationTools.play', { name })}
      className="group relative block w-full focus-visible:inset-ring-2 focus-visible:inset-ring-accent"
    >
      <canvas ref={canvas} width={640} height={360} className="block aspect-video w-full" />
      <span className="absolute bottom-2 right-2 rounded-full bg-black/60 p-2 text-white group-hover:bg-black/80">
        <Icon aria-hidden="true" className="size-3 fill-current" />
      </span>
    </button>
  )
}

function Workshop({
  state,
  cards,
  busy,
  choose,
  update
}: {
  state: AnimationState
  cards: StyleCard[]
  busy: boolean
  choose: (choice: AnimationChoice) => void
  update: (patch: Partial<AnimationPreferences>) => void
}): JSX.Element {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [onlySaved, setOnlySaved] = useState(false)
  const [limit, setLimit] = useState(20)
  const [playing, setPlaying] = useState<string>()
  const [online, setOnline] = useState<StyleCard[]>([])
  const [cursor, setCursor] = useState<number | null>(0)
  const [paused, setPaused] = useState(false)
  const [fetching, setFetching] = useState(true)
  const [unavailable, setUnavailable] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (cursor === null || onlySaved || paused) return
    let current = true
    async function load(start: number) {
      setFetching(true)
      setUnavailable(false)
      try {
        const page = await api.animation.browse(query, start)
        if (!current) return
        setOnline((prev) => (start === 0 ? page.entries : [...prev, ...page.entries]))
        const more = page.nextCursor !== null && page.nextCursor > start ? page.nextCursor : null
        setCursor(more)
        // An imported library can overlap whole Workshop pages. Skip those pages.
        setPaused(
          page.entries.some(
            (item) => !cards.some((local) => local.id === item.id || local.id === item.originalId)
          )
        )
      } catch {
        if (current) setUnavailable(true)
      } finally {
        if (current) setFetching(false)
      }
    }
    const timer = setTimeout(() => void load(cursor), 200)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [attempt, cursor, onlySaved, paused, query, cards])
  const selected = state.choice?.mode === 'workshop' ? state.choice.id : null
  const library = new Map<string, StyleCard>()
  const priority = (item: StyleCard) =>
    item.id === selected ? 3 : state.installed.includes(item.id) ? 2 : item.workshop ? 0 : 1
  for (const item of [...cards, ...online]) {
    const key = item.originalId || item.id
    const old = library.get(key)
    if (!old || priority(item) > priority(old)) library.set(key, item)
  }
  const byId = new Map([...library.values()].map((item) => [item.id, item]))
  const title = (id: string) =>
    isBuiltin(id) ? t(`animationTools.builtinTitles.${id}`) : (byId.get(id)?.name ?? id)
  const normalize = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const terms = normalize(query).split(/[\s-]+/)
  const ids = [...PACK_IDS, ...byId.keys()]
    .filter((id) => {
      if (onlySaved && !state.installed.includes(id)) return false
      const card = byId.get(id)
      const text = normalize(
        [
          id,
          title(id),
          card?.originalId,
          card?.group,
          card?.dimension,
          isBuiltin(id) ? t(`animationTools.builtinDescriptions.${id}`) : card?.description
        ].join(' ')
      )
      return terms.every((word) => text.includes(word))
    })
    .sort((a, b) => Number(b === selected) - Number(a === selected))
  const reset = () => {
    setPlaying(undefined)
    setLimit(20)
  }
  return (
    <section data-style-gallery className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-[1_1_182px]">
          <Input
            type="search"
            className="ps-9"
            maxLength={100}
            value={query}
            aria-label={t('animationTools.search')}
            placeholder={t('animationTools.search')}
            onChange={(e) => {
              reset()
              setOnline([])
              setPaused(false)
              setCursor(0)
              setFetching(true)
              setQuery(e.target.value)
            }}
          />
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-text-muted" />
        </div>
        <Button
          size="sm"
          data-saved
          aria-pressed={onlySaved}
          className="aria-pressed:border-accent aria-pressed:text-accent"
          onClick={() => {
            reset()
            setOnlySaved(!onlySaved)
          }}
        >
          {onlySaved && <Check className="size-3.5" />}
          {t('animationFlow.saved', { count: state.installed.length })}
        </Button>
      </div>
      {unavailable && !onlySaved && (
        <p className="text-xs text-text-muted" role="alert">
          {t('animationFlow.unavailable')}{' '}
          <button className="underline" onClick={() => retry((n) => n + 1)}>
            {t('animationTools.retry')}
          </button>
        </p>
      )}
      {!ids.length && (onlySaved || cursor === null || unavailable || fetching) && (
        <p className="text-xs text-text-muted">
          {t(fetching && !onlySaved ? 'animationTools.browsing' : 'animationTools.noResults')}
        </p>
      )}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,200px),1fr))] items-start gap-3">
        {ids.slice(0, limit).map((id) => {
          const card = byId.get(id),
            saved = state.installed.includes(id),
            chosen = selected === id
          const playback = {
            playing: playing === id,
            toggle: () => setPlaying((prev) => (prev === id ? undefined : id))
          }
          return (
            <article
              key={id}
              data-animation-pack={id}
              className={`overflow-hidden rounded-xl border bg-surface-2 ${chosen ? 'border-accent ring-1 ring-accent' : 'border-border'}`}
            >
              {isBuiltin(id) ? (
                <Sample id={id} {...playback} />
              ) : (
                card && <Reference card={card} {...playback} />
              )}
              <div className="space-y-2 p-3">
                <h4 className="text-sm font-medium [overflow-wrap:anywhere]">{title(id)}</h4>
                {card && (
                  <p className="text-xs text-text-muted">
                    {card.group} / {card.dimension}
                  </p>
                )}
                {isFootage(id) && (
                  <p className="text-xs text-text-muted">{t('animationFlow.footage')}</p>
                )}
                <Button
                  size="sm"
                  className="w-full whitespace-normal aria-pressed:text-accent"
                  disabled={busy || chosen}
                  aria-pressed={chosen}
                  data-use-style
                  aria-label={t('animationFlow.useName', { name: title(id) })}
                  onClick={() => choose({ mode: 'workshop', id })}
                >
                  {chosen ? (
                    <Check className="size-3.5" />
                  ) : card?.workshop && !saved ? (
                    <Download className="size-3.5" />
                  ) : null}
                  {t(
                    chosen
                      ? 'animationFlow.selected'
                      : card?.workshop && !saved
                        ? 'animationFlow.downloadUse'
                        : 'animationFlow.use'
                  )}
                </Button>
                {isBuiltin(id) ? (
                  <details className="text-xs leading-relaxed text-text-muted">
                    <summary className="cursor-pointer">{t('animationTools.prompt')}</summary>
                    <p className="my-2">{t(`animationTools.builtinDescriptions.${id}`)}</p>
                    <pre className="select-text whitespace-pre-wrap text-[11px]">
                      {ANIMATION_PACKS[id]}
                    </pre>
                  </details>
                ) : (
                  card && <Guide card={card} />
                )}
                {onlySaved && saved && (
                  <button
                    disabled={busy}
                    className="text-xs text-text-muted hover:text-danger"
                    onClick={() => update({ installed: state.installed.filter((x) => x !== id) })}
                  >
                    {t('animationTools.remove')}
                  </button>
                )}
              </div>
            </article>
          )
        })}
      </div>
      {(ids.length > limit || (!onlySaved && cursor !== null && paused)) && (
        <Button
          className="w-full"
          disabled={fetching && !onlySaved}
          onClick={() => {
            if (!onlySaved && ids.length <= limit) setPaused(false)
            setLimit((n) => n + 20)
          }}
        >
          {t('animationFlow.more')}
        </Button>
      )}
      <details className="text-xs leading-relaxed text-text-muted">
        <summary className="cursor-pointer">{t('animationNav.details')}</summary>
        <p>{t('animationTools.libraryHint')}</p>
      </details>
    </section>
  )
}

export function AnimationTools({ active }: { active: boolean }): JSX.Element {
  const { t } = useTranslation()
  const [state, setState] = useState<AnimationState>()
  const [mode, setMode] = useState<Mode | null>(null)
  const [cards, setCards] = useState<StyleCard[]>([])
  const [error, setError] = useState<'error' | 'importError' | 'downloadError'>()
  const top = useRef<HTMLElement>(null)
  const advanced = useRef<HTMLDetailsElement>(null)
  const [pending, setPending] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!active) {
      setMode(null)
      if (advanced.current) advanced.current.open = false
      return
    }
    let current = true
    const off = api.animation.onChanged((next) => {
      current = false
      setState(next)
    })
    api.animation
      .state()
      .then((next) => {
        if (current) setState(next)
      })
      .catch(() => {
        if (current) setError('error')
      })
    return () => {
      current = false
      off()
    }
  }, [active, attempt])
  const installedKey = state?.installed.join(',')
  const importing = state?.importing !== undefined
  useEffect(() => {
    if (!active || importing || installedKey === undefined) return
    let current = true
    void api.animation
      .library()
      .then((items) => {
        if (current) setCards(items)
      })
      .catch(() => {
        if (current) setError('error')
      })
    return () => {
      current = false
    }
  }, [active, importing, attempt, installedKey])
  const perform = async (
    action: () => Promise<void>,
    failure: 'error' | 'downloadError' | 'importError' = 'error'
  ): Promise<void> => {
    setPending(true)
    setError(undefined)
    try {
      await action()
    } catch {
      setError(failure)
    } finally {
      setPending(false)
    }
  }
  const working =
    !!state?.downloading || importing || !!state?.blockSetup?.stage || !!state?.alpineSetup?.stage
  const busy = pending || working
  const tools = state ? animationSchemas(state) : []
  function navigate(next: Mode | null) {
    setMode(next)
    if (advanced.current) advanced.current.open = false
    setError(undefined)
    top.current?.scrollIntoView({ block: 'nearest' })
  }
  const update = (patch: Partial<AnimationPreferences>) =>
    void perform(() => api.animation.update(patch))
  const choose = (choice: AnimationChoice) =>
    void perform(async () => {
      await api.animation.update({ choice })
      navigate(null)
    })
  const choice = state?.choice
  const ready = {
    alpine: !!state?.alpineReady,
    blocks: !!state?.blockReady,
    shorts: !!state?.studioReady,
    workshop: !!state?.ready
  }
  const name =
    choice?.mode === 'workshop'
      ? isBuiltin(choice.id)
        ? t(`animationTools.builtinTitles.${choice.id}`)
        : cards.find((c) => c.id === choice.id)?.name
      : choice
        ? t(`shorts.presetTitles.${choice.id}`)
        : null
  const setup =
    mode === 'alpine' ? state?.alpineSetup : mode === 'blocks' ? state?.blockSetup : undefined
  return (
    <div
      data-animation-tools
      className="@container rounded-2xl border border-border bg-surface text-text"
    >
      <header
        ref={top}
        className="flex scroll-mt-4 items-center gap-3 border-b border-border p-4 @[480px]:p-5"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
          <Clapperboard className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="settings-animation-title" className="text-sm font-semibold">
            {t('animationTools.title')}
          </h2>
          <p
            role="status"
            data-current-style
            className="mt-0.5 break-words text-xs leading-relaxed text-text-muted"
          >
            {!state
              ? t('animationTools.loading')
              : !state.enabled
                ? t('animationNav.off')
                : !choice
                  ? t('animationFlow.none')
                  : !tools.length
                    ? t('animationFlow.repair', { mode: t(`animationFlow.${choice.mode}`) })
                    : t('animationFlow.current', {
                        mode: t(`animationFlow.${choice.mode}`),
                        name: name ?? t('animationTools.loading')
                      })}
          </p>
        </div>
        {state && (
          <Switch
            label={t('animationTools.enable')}
            checked={state.enabled}
            disabled={busy}
            onChange={(enabled) => {
              if (!enabled) navigate(null)
              update({ enabled })
            }}
          />
        )}
      </header>
      <div className="space-y-4 p-4 @[480px]:p-5">
        {error && (
          <p role="alert" className="text-xs text-danger">
            {error === 'downloadError' ? t('shorts.installError') : t(`animationTools.${error}`)}{' '}
            {error === 'error' && (
              <Button
                size="sm"
                onClick={() => {
                  setError(undefined)
                  setAttempt((n) => n + 1)
                }}
              >
                {t('animationTools.retry')}
              </Button>
            )}
          </p>
        )}
        {state && (
          <>
            <div data-animation-setup hidden={!!mode} className="space-y-4">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">
                  {t(choice ? 'animationFlow.change' : 'animationFlow.choose')}
                </h3>
                <p className="text-xs leading-relaxed text-text-muted">
                  {t(state.enabled ? 'animationFlow.one' : 'animationFlow.setupHint')}
                </p>
              </div>
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                {paths.map(([path, Icon]) => {
                  const current = choice?.mode === path && state.enabled && tools.length > 0
                  return (
                    <button
                      key={path}
                      type="button"
                      data-path={path}
                      disabled={busy || !state.enabled}
                      onClick={() => navigate(path)}
                      className={`group flex w-full items-center gap-3 px-3 py-3 text-start hover:bg-elevated disabled:cursor-not-allowed disabled:opacity-50 @[480px]:p-4 ${current ? 'bg-accent/10' : 'bg-surface-2'}`}
                    >
                      <span
                        className={`grid size-9 shrink-0 place-items-center rounded-lg border border-border-strong bg-surface ${current ? 'text-accent' : 'text-text-muted group-hover:text-text'}`}
                      >
                        <Icon className="size-[18px]" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">
                          {t(`animationFlow.${path}`)}
                        </span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-text-muted">
                          {t(`animationFlow.${path}Hint`)}
                        </span>
                      </span>
                      {current && (
                        <span
                          data-active-mode={path}
                          className="flex items-center gap-1 text-xs font-medium text-accent"
                        >
                          <Check className="size-4" />
                          <span className="hidden @[480px]:inline">
                            {t('animationFlow.active')}
                          </span>
                        </span>
                      )}
                      <ChevronRight className="size-4 shrink-0 text-text-muted rtl:rotate-180" />
                    </button>
                  )
                })}
              </div>
              <details ref={advanced} className="border-t border-border pt-4" data-advanced>
                <summary className="cursor-pointer text-xs font-medium text-text-muted hover:text-text">
                  {t('animationFlow.advanced')}
                </summary>
                <ExportDefaults
                  key={`${state.output.width}:${state.output.height}:${state.output.fps}`}
                  output={state.output}
                  busy={busy}
                  save={(output) => void perform(() => api.animation.update({ output }))}
                />

                {!cards.some((card) => !card.workshop) && (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-2 p-3">
                    <p className="flex-[1_1_240px] text-xs leading-relaxed text-text-muted">
                      {importing
                        ? t('animationTools.importing', {
                            count: state.importing ?? 0,
                            total: LIBRARY_IDS.length
                          })
                        : t('animationTools.importHint')}
                    </p>
                    {importing ? (
                      <Button size="sm" onClick={() => void api.animation.cancel()}>
                        {t('common.cancel')}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        disabled={busy}
                        data-animation-import
                        onClick={() =>
                          void perform(async () => {
                            if (await api.animation.importLibrary())
                              setCards(await api.animation.library())
                          }, 'importError')
                        }
                      >
                        {t('animationTools.import')}
                      </Button>
                    )}
                  </div>
                )}
                <section
                  data-agent-preferences
                  className="mt-4 space-y-3 border-t border-border pt-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-medium text-text">
                        {t('animationTools.prompts')}
                      </h3>
                      <p className="mt-1 text-xs text-text-muted">{t('animationFlow.guidance')}</p>
                    </div>
                    <Switch
                      label={t('animationTools.prompts')}
                      checked={state.guidance}
                      disabled={busy}
                      onChange={(guidance) =>
                        void perform(() => api.animation.update({ guidance }))
                      }
                    />
                  </div>
                  <details className="text-xs leading-relaxed text-text-muted">
                    <summary className="cursor-pointer">{t('animationTools.tools')}</summary>
                    {tools.length ? (
                      tools.map(({ function: f }) => (
                        <p key={f.name} className="mt-2">
                          <code className="block text-text">{f.name}</code>
                          {f.description}
                        </p>
                      ))
                    ) : (
                      <p>{t('animationFlow.inactive')}</p>
                    )}
                    {animationGuidance(state) && (
                      <pre className="mt-3 select-text whitespace-pre-wrap text-[11px]">
                        {animationGuidance(state)}
                      </pre>
                    )}
                  </details>
                </section>
              </details>
            </div>
            {mode && (
              <div className="space-y-4" data-mode={mode}>
                <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 bg-surface py-2">
                  <Button size="sm" variant="secondary" data-back onClick={() => navigate(null)}>
                    <ArrowLeft className="size-3.5 rtl:rotate-180" />
                    {t('animationFlow.setup')}
                  </Button>
                  <h3 className="text-sm font-medium">{t(`animationFlow.${mode}`)}</h3>
                </div>
                {ready[mode] && (
                  <>
                    <p className="text-xs text-text-muted">{t('animationFlow.chooseOne')}</p>
                    {mode === 'workshop' ? (
                      <Workshop
                        state={state}
                        cards={cards}
                        busy={busy}
                        choose={choose}
                        update={update}
                      />
                    ) : (
                      <Presets
                        mode={mode}
                        selected={choice?.mode === mode ? choice.id : undefined}
                        disabled={busy}
                        choose={choose}
                      />
                    )}
                  </>
                )}
                {setup && (
                  <details open={!ready[mode] || !!setup.stage} className="text-xs text-text-muted">
                    <summary className="cursor-pointer font-medium text-text">
                      {t('animationFlow.renderer')}
                    </summary>
                    <EngineSetup
                      setup={setup}
                      ready={ready[mode]}
                      disabled={busy}
                      install={() =>
                        void perform(
                          () =>
                            mode === 'alpine'
                              ? api.animation.installAlpine()
                              : api.animation.installBlocks(),
                          'downloadError'
                        )
                      }
                    />
                  </details>
                )}
                {(mode === 'shorts' || mode === 'workshop') && !ready[mode] && (
                  <div className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 text-xs leading-relaxed text-text-muted">
                    <p role="status">
                      {state.studioStep
                        ? t(`shorts.progress.${state.studioStep}`)
                        : state.downloading
                          ? t('animationTools.downloading')
                          : t(mode === 'shorts' ? 'shorts.setup' : 'animationFlow.workshopSetup')}
                    </p>
                    {mode === 'shorts' && (
                      <button
                        className="block underline"
                        onClick={() =>
                          void api.system.openExternal('https://www.remotion.dev/license')
                        }
                      >
                        {t('shorts.license')}
                      </button>
                    )}
                    {state.downloading ? (
                      <Button size="sm" onClick={() => void api.animation.cancel()}>
                        {t('common.cancel')}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="primary"
                        data-animation-download
                        disabled={busy}
                        onClick={() =>
                          void perform(
                            () => api.animation.install(mode === 'workshop'),
                            'downloadError'
                          )
                        }
                      >
                        <Download className="size-3.5" />
                        {t(mode === 'shorts' ? 'shorts.download' : 'animationFlow.download')}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
            {working && !mode && !importing && (
              <div role="status" className="flex items-center gap-2 text-xs text-text-muted">
                <LoaderCircle className="size-4 motion-safe:animate-spin" />
                {t('animationNav.running')}
                <Button size="sm" onClick={() => void api.animation.cancel()}>
                  {t('common.cancel')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
