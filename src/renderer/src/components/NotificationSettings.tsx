import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Bot, Check, ChevronDown, MessageSquare, Play, Upload, X } from 'lucide-react'
import { Button, Switch } from './ui'
import { useRoxyStore } from '../lib/store'
import { showCompletionNotification, stopNotificationSound } from '../lib/notify'
import { api } from '../lib/api'
import { useMenuAnchor } from '../lib/useMenuAnchor'
import {
  SOUND_MAX_COUNT,
  BUILTIN_NOTIFICATION_SOUNDS,
  type NotificationSoundError,
  type NotificationSoundLibrary,
  type NotificationSoundResult
} from '@shared/notification-sounds'

export function NotificationSettings(): JSX.Element {
  return (
    <div className="sq-frame sq-xl sq-ring divide-y divide-border rounded-xl border border-border bg-surface">
      <NotificationPreferences target="chat" />
      <NotificationPreferences target="bot" />
    </div>
  )
}

function NotificationPreferences({ target }: { target: 'chat' | 'bot' }): JSX.Element {
  const { t } = useTranslation()
  const bot = target === 'bot'
  const prefix = bot ? 'bot-notification-sound' : 'notification-sound'
  const titleKey = bot ? 'settings.notifications.botsTitle' : 'settings.notifications.chatsTitle'
  const testKey = bot
    ? 'settings.notifications.testBotNotification'
    : 'settings.notifications.testNotification'
  const settings = useRoxyStore((s) => s.settings)
  const setNotifyOnComplete = useRoxyStore((s) =>
    bot ? s.setNotifyBotsOnComplete : s.setNotifyOnComplete
  )
  const setBotNotificationIcon = useRoxyStore((s) => s.setBotNotificationIcon)
  const [library, setLibrary] = useState<NotificationSoundLibrary | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Exclude<NotificationSoundError, 'cancelled'> | null>(null)
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const anchor = useMenuAnchor(triggerRef, open, 280, { side: bot ? 'top' : 'bottom', fixed: true })

  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus()
    const onDown = (event: MouseEvent): void => {
      if (
        !triggerRef.current?.contains(event.target as Node) &&
        !menuRef.current?.contains(event.target as Node)
      )
        setOpen(false)
    }
    window.addEventListener('mousedown', onDown, true)
    return () => window.removeEventListener('mousedown', onDown, true)
  }, [open])

  function closeMenu(): void {
    setOpen(false)
    triggerRef.current?.focus()
  }

  useEffect(() => {
    let active = true
    let changed = false
    const unsubscribe = api.notifications.onSoundsChanged((state) => {
      changed = true
      if (active) setLibrary(state)
    })
    void api.notifications
      .soundLibrary()
      .then((state) => {
        if (active && !changed) setLibrary(state)
      })
      .catch(() => {
        if (active) setError('readFailed')
      })
    return () => {
      active = false
      unsubscribe()
      stopNotificationSound()
    }
  }, [])

  async function change(operation: () => Promise<NotificationSoundResult>): Promise<void> {
    if (busy) return
    closeMenu()
    setBusy(true)
    setError(null)
    stopNotificationSound()
    try {
      const result = await operation()
      if (result.ok) setLibrary(result.state)
      else if (result.error !== 'cancelled') setError(result.error)
    } catch {
      setError('saveFailed')
    } finally {
      setBusy(false)
    }
  }

  const choices = [
    ...(bot
      ? [{ id: 'same-as-chats', name: t('settings.notifications.sameAsChats'), custom: false }]
      : []),
    { id: null, name: t('settings.notifications.defaultSound'), custom: false },
    ...BUILTIN_NOTIFICATION_SOUNDS.map((sound) => ({
      id: `builtin:${sound}`,
      name: t(`settings.notifications.builtinSounds.${sound}`),
      custom: false
    })),
    ...(library?.sounds ?? []).map((sound) => ({ ...sound, custom: true }))
  ]
  const selectedId = bot ? library?.botSelectedId : library?.selectedId
  const selected = choices.find((sound) => sound.id === selectedId)
  const Icon = bot ? Bot : MessageSquare

  return (
    <section className="p-4" aria-busy={busy}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          id={bot ? 'settings-notifications-bots' : 'settings-notifications-complete'}
          aria-expanded={expanded}
          aria-controls={`${prefix}-options`}
          title={t(bot ? 'settings.notifications.botsHint' : 'settings.notifications.completeHint')}
          onClick={() => {
            setExpanded(!expanded)
            setOpen(false)
          }}
          className="group flex min-w-0 flex-1 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          <Icon className="h-4 w-4 shrink-0 text-text-muted" />
          <span className="min-w-0">
            <span className="block text-sm font-medium text-text">{t(titleKey)}</span>
            <span className="mt-0.5 block truncate text-xs text-text-muted">
              {selected?.name ?? t('settings.notifications.defaultSound')}
            </span>
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-text-subtle transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
          <span className="sr-only">{t('settings.notifications.customize')}</span>
        </button>
        <Button
          size="sm"
          variant="ghost"
          className="h-8 w-8 shrink-0 px-0"
          disabled={busy}
          aria-label={t(testKey)}
          title={t(testKey)}
          onClick={() => {
            const { chats, activeChatId } = useRoxyStore.getState()
            const matching = chats.filter((chat) => (chat.kind === 'bot') === bot)
            void showCompletionNotification(
              matching.find((chat) => chat.id === activeChatId) ?? matching[0],
              target,
              settings?.botNotificationIcon ?? true
            )
          }}
        >
          <Play className="h-3.5 w-3.5" />
        </Button>
        <Switch
          label={t(titleKey)}
          checked={(bot ? settings?.notifyBotsOnComplete : settings?.notifyOnComplete) ?? false}
          onChange={(value) => void setNotifyOnComplete(value)}
        />
      </div>

      <div id={`${prefix}-options`} hidden={!expanded}>
        <div className="mt-4 flex flex-col gap-3 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <label
              id={`${prefix}-label`}
              htmlFor={prefix}
              className="text-xs text-text-muted"
              title={t('settings.notifications.soundLimits')}
            >
              {t('settings.notifications.soundsTitle')}
            </label>
          </div>
          <div className="flex min-w-0 items-center gap-1.5 sm:max-w-[60%]">
            <button
              ref={triggerRef}
              type="button"
              id={prefix}
              disabled={!library}
              aria-disabled={busy || !library}
              aria-labelledby={`${prefix}-label ${prefix}-value`}
              aria-haspopup="menu"
              aria-expanded={open}
              aria-controls={open ? `${prefix}-menu` : undefined}
              className="sq sq-lg sq-ring flex h-9 min-w-0 flex-1 items-center gap-3 rounded-lg border border-border bg-surface-2 px-3 text-sm text-text outline-none focus-visible:border-accent/70 sm:w-44"
              onClick={() => {
                if (!busy) setOpen(!open)
              }}
              onKeyDown={(event) => {
                if (busy) return
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  setOpen(true)
                }
              }}
            >
              <span id={`${prefix}-value`} className="flex-1 truncate text-left">
                {selected?.name ?? t('settings.notifications.defaultSound')}
              </span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-text-muted" />
            </button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || !library || library.sounds.length >= SOUND_MAX_COUNT}
              aria-label={t('settings.notifications.importSound')}
              title={t(
                library && library.sounds.length >= SOUND_MAX_COUNT
                  ? 'settings.notifications.soundErrors.libraryFull'
                  : 'settings.notifications.importSound'
              )}
              onClick={() => void change(() => api.notifications.importSound())}
            >
              <Upload className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
        {bot && (
          <div
            className="mt-3 flex items-center justify-between gap-4"
            title={t('settings.notifications.botIconHint')}
          >
            <div className="text-xs text-text-muted">
              {t('settings.notifications.botIconTitle')}
            </div>
            <Switch
              label={t('settings.notifications.botIconTitle')}
              checked={settings?.botNotificationIcon ?? true}
              onChange={(value) => void setBotNotificationIcon(value)}
            />
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-xs text-danger">
          {t(`settings.notifications.soundErrors.${error}`)}
        </p>
      )}
      {!library && error && (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() =>
            void change(async () => ({
              ok: true,
              state: await api.notifications.soundLibrary()
            }))
          }
        >
          {t('common.retry')}
        </Button>
      )}
      {open &&
        library &&
        createPortal(
          <div
            ref={menuRef}
            id={`${prefix}-menu`}
            role="menu"
            aria-labelledby={`${prefix}-label`}
            style={anchor}
            className="sq-frame sq-lg sq-fill-elevated sq-ring edge edge-strong edge-panel animate-pop-in fixed z-50 overflow-y-auto rounded-lg border border-border bg-elevated p-1 shadow-float"
            onBlur={(event) => {
              if (
                !event.currentTarget.contains(event.relatedTarget as Node) &&
                !triggerRef.current?.contains(event.relatedTarget as Node)
              )
                setOpen(false)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                closeMenu()
              } else if (event.key === 'Tab') {
                closeMenu()
              } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault()
                const items = Array.from(
                  event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
                )
                const current = items.indexOf(document.activeElement as HTMLButtonElement)
                const next =
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? items.length - 1
                      : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) %
                        items.length
                items[next]?.focus()
              }
            }}
          >
            {choices.map((sound) => (
              <div
                key={sound.id ?? 'default'}
                role="none"
                className="flex items-center gap-1 rounded-md focus-within:bg-white/5 hover:bg-white/5"
              >
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={selectedId === sound.id}
                  tabIndex={-1}
                  disabled={busy}
                  title={sound.name}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2 text-left text-sm text-text outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  onClick={() => void change(() => api.notifications.selectSound(sound.id, target))}
                >
                  <span className="h-3.5 w-3.5 shrink-0">
                    {selectedId === sound.id && <Check className="h-3.5 w-3.5 text-accent" />}
                  </span>
                  <span className="truncate">{sound.name}</span>
                </button>
                {sound.custom && sound.id && (
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    disabled={busy}
                    aria-label={t('settings.notifications.deleteSound', { name: sound.name })}
                    title={t('settings.notifications.deleteSound', { name: sound.name })}
                    className="shrink-0 rounded-md p-2 text-text-subtle outline-none hover:text-danger focus-visible:text-danger focus-visible:ring-1 focus-visible:ring-accent"
                    onClick={() => void change(() => api.notifications.deleteSound(sound.id!))}
                  >
                    <X className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                )}
              </div>
            ))}
          </div>,
          document.body
        )}
    </section>
  )
}
