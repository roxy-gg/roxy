/**
 * Turn-completion notifications - the renderer's half.
 *
 * The sound is played here because the main process has no audio output at all.
 * The OS toast is the other way round (see `main/services/notifications.ts`),
 * since only main can focus the window when the toast is clicked.
 *
 * The decision of WHETHER to notify also lives on this side: only the renderer
 * knows whether the user stopped the turn and whether the window is focused.
 * The queue belongs to main, so the store asks it (`api.queue.list`) whether
 * more work is about to run before calling in here.
 */
import chime from '../assets/chime.wav'
import { NOTIFY_VOLUME, type AppSettings, type Chat } from '@shared/types'
import i18n from '../i18n'
import { api } from './api'

/**
 * One reused element rather than a fresh `Audio` per turn, so rapid completions
 * restart the chime instead of stacking copies of it on top of each other.
 */
let element: HTMLAudioElement | null = null
let playback = 0
let subscribed = false

export function stopNotificationSound(): void {
  playback++
  element?.pause()
}

/**
 * Play the notification chime.
 *
 * Playback failures must not interrupt the turn's cleanup.
 */
export async function playNotificationSound(
  id?: string | null,
  target: 'chat' | 'bot' = 'chat'
): Promise<void> {
  if (!subscribed) {
    api.notifications.onSoundsChanged(stopNotificationSound)
    subscribed = true
  }
  stopNotificationSound()
  const revision = playback
  let source = chime
  try {
    source = (await api.notifications.soundAudio(id, target)) ?? chime
  } catch {
    // Missing assets and IPC failures fall back to the bundled chime.
  }
  if (revision !== playback) return
  try {
    element ??= new Audio()
    element.src = source
    element.volume = NOTIFY_VOLUME
    element.currentTime = 0
    await element.play()
  } catch {
    if (revision !== playback || source === chime || !element) return
    try {
      element.src = chime
      await element.play()
    } catch {
      // A silent notification is the acceptable failure here.
    }
  }
}

/**
 * Whether a finished turn may notify right now.
 *
 * Project sessions retain window-wide focus suppression. Private bots can
 * finish while you work elsewhere in Roxy; only the visible bot stays quiet.
 */
function shouldNotify(settings: AppSettings, bot: boolean, visible: boolean): boolean {
  return (
    (bot ? settings.notifyBotsOnComplete : settings.notifyOnComplete) &&
    (!document.hasFocus() || (bot && !visible))
  )
}

/**
 * Announce that a session's turn finished: chime plus an OS toast. A no-op when
 * notifications are off, or when you are already watching.
 *
 * Use the completed chat, never the currently selected one: another project's
 * turn can finish while the user has switched sessions.
 */
export function notifyTurnComplete(
  settings: AppSettings,
  chat: Pick<Chat, 'id' | 'title' | 'workspacePath' | 'kind'>,
  visible = true
): void {
  const bot = chat.kind === 'bot'
  if (!shouldNotify(settings, bot, visible)) return
  void showCompletionNotification(chat, bot ? 'bot' : 'chat', settings.botNotificationIcon)
}

/** Also used by the Settings preview, which deliberately bypasses focus suppression. */
export async function showCompletionNotification(
  chat?: Pick<Chat, 'id' | 'title' | 'workspacePath'>,
  target: 'chat' | 'bot' = 'chat',
  botIcon = true
): Promise<void> {
  const bot = target === 'bot'
  void playNotificationSound(undefined, target)
  // workspacePath is the project root; worktreePath would show an internal slug.
  const project = bot ? '' : (chat?.workspacePath?.split(/[\\/]/).filter(Boolean).at(-1) ?? '')
  const session = chat?.title.trim() ?? ''
  const body = bot
    ? i18n.t('notifications.botResponseReady')
    : project && session
      ? i18n.t('notifications.responseReadyForSession', { session })
      : i18n.t('notifications.responseReady')
  try {
    if (bot) {
      await api.notifications.toast(
        'Roxy',
        session || i18n.t('notifications.botPreview'),
        body,
        chat?.id ?? '',
        botIcon
      )
    } else {
      await api.notifications.toast('Roxy', project || session, body, chat?.id ?? '')
    }
  } catch (error) {
    console.warn('Failed to request completion notification:', error)
  }
}
