import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Clapperboard } from 'lucide-react'
import type { VideoConfirmation } from '@shared/video'
import { api } from '../lib/api'
import { formatUsd } from '../lib/video'
import { Button } from './ui'

/**
 * The spending gate for AI video. Mounted once for the whole app because a turn
 * keeps running, and can ask, while the user is in Settings or another chat.
 */
export function VideoConfirm(): JSX.Element | null {
  const [confirmations, setConfirmations] = useState<VideoConfirmation[]>([])
  useEffect(() => {
    let disposed = false
    const off = api.video.onChanged((state) => setConfirmations(state.confirmations))
    // A reload must not strand a request that is already waiting.
    void api.video
      .state()
      .then((state) => {
        if (!disposed) setConfirmations(state.confirmations)
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      off()
    }
  }, [])
  const current = confirmations[0]
  return current ? (
    <ConfirmDialog key={current.id} request={current} waiting={confirmations.length - 1} />
  ) : null
}

function ConfirmDialog({
  request,
  waiting
}: {
  request: VideoConfirmation
  waiting: number
}): JSX.Element {
  const { t, i18n } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const [answered, setAnswered] = useState(false)
  useEffect(() => {
    const element = dialog.current
    const previous = document.activeElement
    element?.showModal()
    // Land on the choice that costs nothing; showModal() alone picks the scrollable prompt.
    element?.querySelector<HTMLButtonElement>('[data-video-cancel]')?.focus()
    return () => {
      element?.close()
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [])
  const answer = (approved: boolean): void => {
    if (answered) return
    setAnswered(true)
    void api.video.confirm(request.id, approved).catch(() => setAnswered(false))
  }
  const rows: [string, string][] = [
    [t('video.format'), t(`video.${request.format}`)],
    [t('video.model'), request.modelName],
    [t('video.resolution'), request.resolution],
    [t('video.duration'), t('video.seconds', { count: request.duration })],
    [
      t('video.confirm.sound'),
      t(request.audio ? 'video.confirm.soundOn' : 'video.confirm.soundOff')
    ]
  ]
  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby="video-confirm-title"
      data-video-confirm
      className="m-auto w-full max-w-md rounded-2xl border border-border bg-surface p-0 text-text backdrop:bg-black/50"
      onCancel={(e) => {
        e.preventDefault()
        answer(false)
      }}
    >
      <div className="flex items-center gap-3 border-b border-border px-5 py-4">
        <Clapperboard aria-hidden="true" className="h-5 w-5 shrink-0 text-accent" />
        <h2 id="video-confirm-title" className="text-base font-semibold">
          {t('video.confirm.title')}
        </h2>
      </div>
      <div className="space-y-4 px-5 py-4">
        <div>
          <h3 className="text-xs font-medium text-text-muted">{t('video.confirm.prompt')}</h3>
          <p
            tabIndex={0}
            className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-relaxed"
          >
            {request.prompt}
          </p>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-xs">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-text-muted">{label}</dt>
              <dd className="text-right">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="flex items-baseline justify-between gap-3 border-t border-border pt-3">
          <span className="text-sm font-medium">{t('video.confirm.cost')}</span>
          <span className="text-base font-semibold" data-video-cost>
            {request.estimate === null
              ? t('video.confirm.costUnknown')
              : formatUsd(request.estimate, i18n.language)}
          </span>
        </div>
        <p className="text-[11px] leading-relaxed text-text-muted">{t('video.confirm.billing')}</p>
        {waiting > 0 && (
          <p role="status" className="text-[11px] text-text-subtle">
            {t('video.confirm.waiting', { count: waiting })}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t border-border px-5 py-4">
        <Button data-video-cancel disabled={answered} onClick={() => answer(false)}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" disabled={answered} onClick={() => answer(true)}>
          {t('video.confirm.approve')}
        </Button>
      </div>
    </dialog>,
    document.body
  )
}
