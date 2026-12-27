import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Circle, Download, LoaderCircle, Play, Square } from 'lucide-react'
import { blockFormats, blockStages, type BlockFormat, type BlockSetup } from '@shared/block-studio'
import { alpineFormats, alpineStages, type AlpineFormat, type AlpineSetup } from '@shared/alpine'
import type { AnimationChoice } from '@shared/animation-tools'
import { shortIds, SHORTS_REVISION, type ShortId } from '@shared/shorts-studio'
import { api } from '../lib/api'
import { Button } from './ui'

function Demo({
  id,
  playing,
  onPlay,
  selected,
  disabled,
  onSelect
}: {
  id: ShortId | BlockFormat | AlpineFormat
  playing: boolean
  onPlay: () => void
  selected: boolean
  disabled: boolean
  onSelect: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const [src, setSrc] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    setFailed(false)
    api.animation
      .demo(id, playing)
      .then((data) => {
        if (live) setSrc(data)
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [id, playing])
  const name = t(`shorts.presetTitles.${id}`)
  const Icon = playing ? Square : Play
  return (
    <article
      className={`flex min-w-0 flex-col overflow-hidden rounded-xl border bg-surface-2 ${selected ? 'border-accent ring-1 ring-accent' : 'border-border hover:border-text-subtle'}`}
      data-short={shortIds.some((key) => key === id) ? id : undefined}
      data-block={id === 'skit' || id === 'in_this_world' ? id : undefined}
      data-alpine={id === 'tower' || id === 'flight' ? id : undefined}
    >
      <button
        type="button"
        className="group relative block aspect-[3/5] w-full bg-surface-2 focus-visible:inset-ring-2 focus-visible:inset-ring-accent"
        onClick={onPlay}
        aria-label={t(playing ? 'animationTools.stop' : 'animationTools.play', { name })}
      >
        {src && !failed && (
          <img
            src={src}
            alt=""
            className="absolute inset-0 size-full object-cover"
            onError={() => setFailed(true)}
          />
        )}
        {failed && (
          <span className="text-xs text-text-muted">{t('animationTools.sampleError')}</span>
        )}
        <span className="absolute right-2 bottom-2 rounded-full bg-black/65 p-2 text-white group-hover:bg-black/80">
          <Icon className="size-3 fill-current" />
        </span>
      </button>
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        disabled={disabled || selected}
        aria-label={t('animationFlow.useName', { name })}
        className={`flex flex-1 flex-col items-stretch gap-2 p-3 text-start text-xs font-medium text-text hover:bg-elevated ${selected ? 'bg-accent/10' : ''}`}
      >
        <span className="min-w-0 break-words">
          {name}
          <span className="mt-1 block text-[11px] font-normal leading-relaxed text-text-muted">
            {t(`shorts.presetDescriptions.${id}`)}
          </span>
        </span>
        <span
          className={`mt-auto flex min-h-8 items-center justify-center gap-1 rounded-lg border text-center ${selected ? 'border-accent/40 text-accent' : 'border-border-strong bg-surface'}`}
        >
          {selected && <Check className="size-3.5" />}
          {t(selected ? 'animationFlow.selected' : 'animationFlow.use')}
        </span>
      </button>
    </article>
  )
}

export function EngineSetup({
  setup,
  ready,
  disabled,
  install
}: {
  setup: BlockSetup | AlpineSetup
  ready: boolean
  disabled: boolean
  install: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const stage = setup.stage
  const alpine = !('studio' in setup)
  const steps =
    'studio' in setup
      ? blockStages.map((key) => ({
          key,
          name: t(`blocks.steps.${key}`),
          passed: setup.checks[key]
        }))
      : alpineStages.map((key) => ({
          key,
          name: t(`alpine.steps.${key}`),
          passed: setup.checks[key]
        }))
  const stageIndex = steps.findIndex((item) => item.key === stage)
  const repo = alpine
    ? 'https://github.com/nocodehack/animation-engine'
    : 'https://github.com/nocodehack/nocodehack-roblox-engine'
  return (
    <section
      className="scroll-mt-14 space-y-2 py-4"
      data-renderer={alpine ? 'alpine' : 'blocks'}
      data-block-studio={alpine ? undefined : true}
      data-alpine-studio={alpine ? true : undefined}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-[1_1_215px]">
          <h3 className="flex items-center gap-2 text-sm font-medium text-text">
            {t(alpine ? 'alpine.title' : 'blocks.title')}
            {ready && !setup.failed && <Check className="size-4 text-accent" />}
          </h3>
          <p role="status" className="mt-1 text-xs leading-relaxed text-text-muted">
            {!setup.supported
              ? t('blocks.unsupported')
              : stage
                ? t('blocks.progress', { name: steps[stageIndex].name })
                : ready
                  ? t(alpine ? 'alpine.renderInfo' : 'blocks.ready')
                  : t(alpine ? 'alpine.setup' : 'blocks.setup')}
          </p>
        </div>
        {setup.supported &&
          (stage ? (
            <Button size="sm" type="button" onClick={() => void api.animation.cancel()}>
              {t('common.cancel')}
            </Button>
          ) : (
            <Button
              data-block-download={alpine ? undefined : true}
              data-alpine-download={alpine ? true : undefined}
              type="button"
              disabled={disabled}
              variant={ready ? 'secondary' : 'primary'}
              size="sm"
              onClick={install}
            >
              {!ready && <Download className="size-3.5" />}
              {t(setup.failed ? 'blocks.repair' : ready ? 'blocks.verify' : 'blocks.download')}
            </Button>
          ))}
      </div>
      {setup.failed && (
        <p role="alert" className="text-xs text-danger">
          {t('blocks.failed', { name: steps.find((item) => item.key === setup.failed)?.name })}
        </p>
      )}
      <details className="text-xs text-text-muted" open={!!stage || !!setup.failed}>
        <summary className="cursor-pointer font-medium text-text">{t('blocks.full')}</summary>
        <ul className="my-3 grid gap-2">
          {steps.map(({ key, name, passed: checked }, i) => {
            const passed = stage ? i < stageIndex : checked && setup.failed !== key
            return (
              <li key={key} className="flex items-center gap-2">
                {stage === key ? (
                  <LoaderCircle className="size-3.5 motion-safe:animate-spin" />
                ) : passed ? (
                  <Check className="size-3.5 text-accent" />
                ) : (
                  <Circle className="size-3.5 text-text-subtle" />
                )}
                {name}
              </li>
            )
          })}
        </ul>
        <p className="leading-relaxed">
          {t(
            'studio' in setup
              ? setup.studio
                ? 'blocks.studioFound'
                : 'blocks.studio'
              : 'alpine.local'
          )}
        </p>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          {!alpine && (
            <button
              type="button"
              className="hover:underline"
              onClick={() => void api.system.openExternal('https://create.roblox.com/')}
            >
              {t('blocks.studioLink')}
            </button>
          )}
          <button
            type="button"
            className="hover:underline"
            onClick={() =>
              void api.system.openExternal(
                alpine
                  ? repo + '/blob/main/docs/installation.md'
                  : 'https://guide.nocodehack.io/guides/roblox-shorts-with-claude'
              )
            }
          >
            {t('blocks.guide')}
          </button>
        </div>
        <button
          className="mt-2 text-xs text-text-muted hover:underline"
          type="button"
          onClick={() => void api.system.openExternal(repo)}
        >
          {t('blocks.credit')}
        </button>
      </details>
    </section>
  )
}

export function Presets({
  mode,
  selected,
  disabled,
  choose
}: {
  mode: 'alpine' | 'blocks' | 'shorts'
  selected: string | undefined
  disabled: boolean
  choose: (choice: AnimationChoice) => void
}): JSX.Element {
  const { t } = useTranslation()
  const [playing, setPlaying] = useState<string>()
  const options =
    mode === 'alpine'
      ? alpineFormats.map((id) => ({ mode, id }) as const)
      : mode === 'blocks'
        ? blockFormats.map((id) => ({ mode, id }) as const)
        : shortIds.map((id) => ({ mode, id }) as const)
  return (
    <div data-preset-gallery>
      <div
        className={`grid grid-cols-2 gap-3 ${mode === 'shorts' ? '@[560px]:grid-cols-4' : 'max-w-[460px]'}`}
      >
        {options.map((option) => (
          <Demo
            key={option.id}
            id={option.id}
            playing={playing === option.id}
            onPlay={() => setPlaying(playing === option.id ? undefined : option.id)}
            selected={option.id === selected}
            disabled={disabled}
            onSelect={() => choose(option)}
          />
        ))}
      </div>
      {mode === 'shorts' && (
        <button
          type="button"
          className="mt-4 text-xs text-text-muted hover:underline"
          onClick={() =>
            void api.system.openExternal(
              'https://github.com/fahniazz/shorts-studio-skills/tree/' + SHORTS_REVISION
            )
          }
        >
          {t('shorts.credit')}
        </button>
      )}
    </div>
  )
}
