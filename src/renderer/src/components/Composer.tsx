import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
  type KeyboardEvent
} from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, LoaderCircle, Mic, MousePointer2, Plus, Square, X } from 'lucide-react'
import { api } from '../lib/api'
import { useVoiceComposer } from '../lib/voice'
import { ModelPicker } from './ModelPicker'
import { VoiceMeter } from './VoiceMeter'
import { ContextMeter, ContextPicker, ThinkingPicker, AgentPicker } from './InferenceControls'
import { imageFilesFrom, readImageFile, type ComposerImage } from '../lib/images'
import { ImagePreview } from './ImagePreview'
import {
  restoreComposerDraft,
  updateComposerDraft,
  type ComposerDraft
} from '../lib/composerDrafts'
import { useRoxyStore } from '../lib/store'
import { BotAvatar } from './BotAvatar'
import { cn } from '../lib/cn'
import roxy from '../assets/roxy.png'
import { HOST_USERNAME } from '@shared/bots'
import { MENTION, isKnownMention, mentionedBots } from '@shared/mentions'

export function Composer({
  chatId,
  onSend,
  sending,
  onStop,
  hosted,
  variant = 'session'
}: {
  chatId: string
  onSend: (text: string, images?: ComposerImage[]) => void | Promise<void>
  sending?: boolean
  onStop?: () => void
  /** Hosted sessions own their draft and account selection outside the local chat store. */
  hosted?: {
    draft?: ComposerDraft
    update: (fn: (draft: ComposerDraft) => ComposerDraft) => void
    supportsImages: boolean
    placeholder: string
    controls: ReactNode
    disabled: boolean
    pending: boolean
  }
  /**
   * `'bot'` strips the controls that only mean something for a project session,
   * so a bot's window reads as a different kind of place at a glance:
   *
   * - Build/Plan is a *code* mode (Plan narrows tools to read-only over a repo).
   *   A bot has no workstream - it already hides the workstream strip below -
   *   so the choice would name something that does not exist here.
   * - Model and effort edit the bot chat's standing inference config, including
   *   scheduled runs. Context budget remains in Bot settings.
   *
   * The meter stays - it describes the conversation you are actually looking at.
   */
  variant?: 'session' | 'bot'
}): JSX.Element {
  const { t } = useTranslation()
  const localDraft = useRoxyStore((s) => s.composerDrafts[chatId])
  const draft = hosted ? hosted.draft : localDraft
  const allowImages = !hosted || hosted.supportsImages
  const value = draft?.value ?? ''
  const images = draft?.images ?? []
  const updateDraft = (
    update: (current: { value: string; images: ComposerImage[] }) => {
      value: string
      images: ComposerImage[]
    }
  ): void => {
    if (hosted) return hosted.update(update)
    useRoxyStore.setState((state) => ({
      composerDrafts: updateComposerDraft(state.composerDrafts, state.chats, chatId, update)
    }))
  }
  const setValue = (next: string | ((current: string) => string)): void => {
    if (!hosted) voice.interrupt()
    updateDraft((current) => ({
      ...current,
      value: typeof next === 'function' ? next(current.value) : next
    }))
  }
  const setImages = (
    next: ComposerImage[] | ((current: ComposerImage[]) => ComposerImage[])
  ): void => {
    updateDraft((current) => ({
      ...current,
      images: typeof next === 'function' ? next(current.images) : next
    }))
  }
  const narreteEnabled = useRoxyStore((s) => s.settings?.narreteEnabled ?? false)
  const [narreteOpen, setNarreteOpen] = useState(false)
  const captureId = useRef<string | null>(null)
  useLayoutEffect(() => {
    setNarreteOpen(false)
    return () => {
      const id = captureId.current
      captureId.current = null
      if (id) void api.narrete.cancel(id).catch(() => undefined)
    }
  }, [chatId])
  const [dragging, setDragging] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  const voice = useVoiceComposer(chatId, ref)
  const mirror = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const bots = useRoxyStore((s) => s.bots)
  const recipients = [{ id: HOST_USERNAME, username: HOST_USERNAME }, ...bots]
  const [caret, setCaret] = useState(0)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const [focused, setFocused] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const [error, setError] = useState('')
  const syncMirrorScroll = (): void => {
    if (ref.current && mirror.current) mirror.current.scrollTop = ref.current.scrollTop
  }
  useLayoutEffect(syncMirrorScroll, [value])
  /** Explicit pick when several known @bots appear; cleared when no longer mentioned. */
  const [pickedSendId, setPickedSendId] = useState<string | null>(null)
  // A mention can start anywhere, as long as the "@" opens a word (start of
  // input or after whitespace) — matching how you actually type "ask @bob to…".
  const prefix = /(?:^|[\s,;:!?()[\]{}\u00bf\u00a1])@([a-z0-9_-]*)$/i.exec(value.slice(0, caret))
  const mentions =
    !hosted && focused && prefix && !mentionDismissed
      ? recipients.filter((bot) => bot.username.startsWith(prefix[1].toLowerCase())).slice(0, 8)
      : []
  const selectedMention = Math.min(mentionIndex, Math.max(0, mentions.length - 1))
  const chooseMention = (username: string): void => {
    if (!prefix) return
    // Replace just the partial mention, keeping whatever surrounds it.
    const head = value.slice(0, caret - prefix[1].length - 1) + `@${username} `
    const rest = value.slice(caret).replace(/^[a-z0-9_-]*\s*/i, '')
    setValue(head + rest)
    setCaret(head.length)
    setMentionDismissed(true)
    const picked = bots.find((bot) => bot.username.toLowerCase() === username.toLowerCase())
    setPickedSendId(picked?.id ?? null)
    requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.setSelectionRange(head.length, head.length)
    })
  }

  // Take the caret only for the chat that asked for it (a bot just created),
  // then clear the request so switching back later does not refocus.
  const focusChatId = useRoxyStore((s) => s.composerFocusChatId)
  const activeChatId = useRoxyStore((s) => s.activeChatId)
  useEffect(() => {
    if (!focusChatId || focusChatId !== activeChatId || focusChatId !== chatId) return
    ref.current?.focus()
    useRoxyStore.setState({ composerFocusChatId: null })
  }, [focusChatId, activeChatId, chatId])

  const addFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0) return
    const read = await Promise.all(files.map(readImageFile))
    const valid = read.filter((x): x is ComposerImage => x !== null)
    if (valid.length) setImages((prev) => [...prev, ...valid])
  }

  const removeImage = (id: string): void => setImages((prev) => prev.filter((i) => i.id !== id))

  // Project sessions only: known @bots in the draft. Mentions stay visual for
  // default Enter (Roxy); "Send to @…" is the explicit guest route.
  const knownTargets = !hosted && variant === 'session' ? mentionedBots(value, bots) : []
  const sendTarget =
    knownTargets.length === 1
      ? knownTargets[0]
      : (knownTargets.find((bot) => bot.id === pickedSendId) ?? null)

  useEffect(() => {
    if (!pickedSendId) return
    const stillMentioned = (variant === 'session' ? mentionedBots(value, bots) : []).some(
      (bot) => bot.id === pickedSendId
    )
    if (!stillMentioned) setPickedSendId(null)
  }, [pickedSendId, value, bots, variant])

  const submit = async (toBotId?: string): Promise<void> => {
    const text = value.trim()
    if (submittingRef.current || (!text && images.length === 0)) return
    if (hosted) {
      // The server acknowledges admission, not completion. Keep the draft until then.
      if (!hosted.disabled && !hosted.pending && (!images.length || allowImages))
        await onSend(text, images.length ? images : undefined)
      return
    }
    if (toBotId) {
      const allowed =
        knownTargets.length === 1
          ? knownTargets[0].id === toBotId
          : knownTargets.some((bot) => bot.id === toBotId) && sendTarget?.id === toBotId
      if (!allowed) {
        setError(t('composer.chooseSendTo'))
        return
      }
    }
    // Clear immediately so a long direct turn never locks the composer. If the
    // enqueue fails, restore this draft without dropping its image attachments.
    const snapshotImages = images
    setValue('')
    setImages([])
    setMentionDismissed(true)
    setPickedSendId(null)
    setError('')
    submittingRef.current = true
    setSubmitting(true)
    const acceptedBefore = useRoxyStore.getState().acceptedSends[chatId] ?? 0
    try {
      if (toBotId) {
        await useRoxyStore
          .getState()
          .submitToCollaborator(text, toBotId, snapshotImages.length ? snapshotImages : undefined)
      } else {
        await onSend(text, snapshotImages.length ? snapshotImages : undefined)
      }
    } catch (e) {
      // Later turn failures are not send failures: the user message may already
      // be durable. Restoring it would make retry submit a duplicate.
      if ((useRoxyStore.getState().acceptedSends[chatId] ?? 0) === acceptedBefore) {
        useRoxyStore.setState((state) => ({
          composerDrafts: restoreComposerDraft(
            state.composerDrafts,
            state.chats,
            chatId,
            text,
            snapshotImages
          )
        }))
      }
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  useEffect(() => {
    // A direct send stays pending for the whole streamed turn. Unlock once the
    // turn starts so follow-ups can queue; already-running queue sends unlock
    // in their own finally block instead.
    if (sending && submittingRef.current) {
      submittingRef.current = false
      setSubmitting(false)
    }
  }, [sending])

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && voice.phase !== 'idle') {
      event.preventDefault()
      voice.interrupt()
      return
    }
    if (mentions.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setMentionIndex(
          (selectedMention + (event.key === 'ArrowDown' ? 1 : -1) + mentions.length) %
            mentions.length
        )
        return
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault()
        chooseMention(mentions[selectedMention].username)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setMentionDismissed(true)
        return
      }
    }
    // Escape stops the turn. The button alone was not enough: it hides as soon
    // as you type (the composer switches to "add to queue"), so drafting a
    // follow-up while a turn ran left no visible way to stop it — you had to
    // clear the box first to get the button back. The draft is preserved.
    if (event.key === 'Escape' && sending && onStop) {
      event.preventDefault()
      onStop()
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void submit((event.ctrlKey || event.metaKey) && sendTarget ? sendTarget.id : undefined)
    }
  }

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = imageFilesFrom(event.clipboardData)
    if (files.length > 0) {
      event.preventDefault()
      void addFiles(files)
    }
  }

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    const files = imageFilesFrom(event.dataTransfer)
    setDragging(false)
    if (files.length > 0) {
      event.preventDefault()
      void addFiles(files)
    }
  }

  // Only known collaborators get a tint. A mention never chooses the responder.
  const placeholder = sending
    ? onStop
      ? t('composer.queuePlaceholderStop')
      : t('composer.queuePlaceholder')
    : (hosted?.placeholder ?? t('composer.placeholder'))
  const highlighted = value
    .split(new RegExp(`(${MENTION.source})`, MENTION.flags))
    .map((chunk, i) => {
      if (
        hosted ||
        i % 2 === 0 ||
        !isKnownMention(
          chunk,
          bots.map((bot) => bot.username)
        )
      )
        return (
          <span key={i} className="text-text">
            {chunk}
          </span>
        )
      return (
        <span key={i} className="text-accent">
          {chunk}
        </span>
      )
    })
    // A trailing newline is invisible in a div but real in a textarea.
    .concat(value.endsWith('\n') ? [<span key="pad">{'\u200b'}</span>] : [])

  // Stop needs a handler to be honest: a session can be busy with a turn this
  // composer doesn't own (a subagent's run is driven by its parent), and a Stop
  // button that does nothing is worse than none. Fall through to a disabled Send.
  const showStop = !!sending && !!onStop && !value.trim() && images.length === 0
  const canSend =
    !hosted?.disabled &&
    !hosted?.pending &&
    (!images.length || allowImages) &&
    (!!value.trim() || images.length > 0)

  return (
    <div className="composer-gutter bg-bg px-4 pb-1.5">
      {!hosted && voice.enabled && (voice.slowPhase || voice.error || voice.fallback) && (
        <p
          role={voice.error ? 'alert' : 'status'}
          className={cn(
            'mx-auto mb-2 max-w-3xl text-xs',
            voice.error ? 'text-danger' : 'text-text-muted'
          )}
        >
          {voice.error
            ? t(`voice.errors.${voice.error}`)
            : voice.slowPhase
              ? t(`voice.phase.${voice.slowPhase}`)
              : t('voice.fallback')}
          {voice.fallback && voice.slowPhase && !voice.error && (
            <span className="mt-1 block">{t('voice.fallback')}</span>
          )}
        </p>
      )}
      <div
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            if (allowImages && !hosted?.pending) setDragging(true)
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
        }}
        onDrop={allowImages && !hosted?.pending ? onDrop : (event) => event.preventDefault()}
        // `sq-frame`, not `sq`: the controls row below renders popovers
        // (model, mode, effort, context, usage) that open upward, well outside
        // this box. `.sq` masks, and a mask clips descendants, so it would erase
        // all five. `sq-frame` paints the fill instead of clipping.
        //
        // `sq-ring` repaints the border inside the squircle, so the color has to
        // travel as `--sq-ring` alongside each `border-*`. The drag ring is an
        // inset one so it follows the curve rather than boxing the corners.
        //
        // `edge` gives it the translucent, top-lit border, and `shadow-raised`
        // -- not `float` -- because the composer is anchored to the bottom of
        // the pane, not hovering over it. A float-weight shadow on a full-width
        // element that never moves reads as a permanent dark band under the box
        // rather than as depth. The edge already separates it from the
        // conversation; the shadow only has to sit it down.
        //
        // On focus the hairline brightens rather than changing hue: the box is
        // already the focus of the screen, so a colored ring on it is noise.
        className={`composer-panel relative mx-auto max-w-3xl sq-frame sq-2xl sq-ring sq-fill-surface-2 edge edge-panel shadow-raised rounded-2xl border bg-surface-2 transition ${
          dragging
            ? 'border-accent [--sq-ring:var(--color-accent)] inset-ring-1 inset-ring-accent/40'
            : 'border-border focus-within:border-border-strong focus-within:[--sq-ring:var(--edge-strong)]'
        }`}
      >
        {images.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-3">
            {images.map((img) => (
              <ImagePreview
                key={img.id}
                src={img.dataUrl}
                name={img.name}
                className="group relative h-16 w-16 overflow-hidden sq sq-lg sq-ring rounded-lg border border-border bg-surface"
              >
                <img
                  src={img.dataUrl}
                  alt={img.name}
                  className="h-full w-full cursor-zoom-in object-cover"
                />
                <button
                  type="button"
                  onClick={() => removeImage(img.id)}
                  title={t('composer.removeImage')}
                  className="press-scale absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/70 text-white opacity-0 transition-opacity group-hover:opacity-100"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </ImagePreview>
            ))}
          </div>
        )}

        {mentions.length > 0 && (
          <div
            id="bot-mentions"
            role="listbox"
            aria-label={t('bots.mentionLabel')}
            className="absolute bottom-full left-0 z-40 mb-2 w-64 max-w-full rounded-xl border border-border bg-surface p-1 shadow-2xl"
          >
            {mentions.map((bot, index) => (
              <button
                type="button"
                key={bot.id}
                id={`bot-mention-${bot.id}`}
                role="option"
                aria-selected={index === selectedMention}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => chooseMention(bot.username)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm',
                  index === selectedMention
                    ? 'bg-elevated text-text'
                    : 'text-text-muted hover:bg-white/5'
                )}
              >
                {bot.username === HOST_USERNAME ? (
                  <img src={roxy} alt="" aria-hidden className="h-6 w-6 shrink-0 object-cover" />
                ) : (
                  <BotAvatar username={bot.username} size={24} />
                )}
                <span className="truncate">@{bot.username}</span>
              </button>
            ))}
          </div>
        )}
        {/* A textarea can't style parts of its own value, so an identical,
            aria-hidden layer sits behind it and paints the @mentions. Every
            metric below must match the textarea's exactly or the text drifts. */}
        <div className="relative">
          <div
            ref={mirror}
            aria-hidden
            className="pointer-events-none absolute inset-0 max-h-[168px] overflow-hidden whitespace-pre-wrap break-words px-4 pt-3 text-sm text-transparent [scrollbar-gutter:stable]"
          >
            {value ? highlighted : <span className="text-text-subtle">{placeholder}</span>}
          </div>
          {/* Native content sizing avoids collapsing the flex sibling canvas to
              measure scrollHeight on every keystroke. */}
          <textarea
            ref={ref}
            value={value}
            rows={1}
            readOnly={hosted?.pending}
            aria-label={hosted?.placeholder ?? t('composer.placeholder')}
            aria-autocomplete={hosted ? undefined : 'list'}
            aria-controls={mentions.length ? 'bot-mentions' : undefined}
            aria-activedescendant={
              mentions.length ? `bot-mention-${mentions[selectedMention].id}` : undefined
            }
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onChange={(e) => {
              const nextValue = e.target.value
              const caretAtEnd =
                e.target.selectionStart === nextValue.length &&
                e.target.selectionEnd === nextValue.length
              setValue(nextValue)
              setError('')
              setCaret(e.target.selectionStart)
              setMentionIndex(0)
              setMentionDismissed(false)
              requestAnimationFrame(() => {
                // Controlled field sizing does not reliably keep a wrapped end
                // caret visible once the textarea reaches its height cap.
                if (
                  caretAtEnd &&
                  ref.current &&
                  document.activeElement === ref.current &&
                  ref.current.value === nextValue &&
                  ref.current.selectionStart === nextValue.length &&
                  ref.current.selectionEnd === nextValue.length
                ) {
                  ref.current.scrollTop = ref.current.scrollHeight
                }
                syncMirrorScroll()
              })
            }}
            onKeyDown={onKeyDown}
            onPaste={allowImages && !hosted?.pending ? onPaste : undefined}
            onScroll={() => {
              syncMirrorScroll()
            }}
            className="relative block max-h-[168px] w-full resize-none overflow-y-auto bg-transparent px-4 pt-3 text-sm text-transparent caret-text outline-none [field-sizing:content] [scrollbar-gutter:stable]"
          />
        </div>
        <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1.5">
          {/* Chrome-less controls, matching the workstream strip below. Two
              things do the work the borders used to: gap-1 (further apart and
              five bare labels just scatter across the row) and px-1.5 on every
              control, which against the row's px-2.5 puts each label's first
              glyph exactly on the textarea's px-4 text column. */}
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {allowImages && (
              <button
                type="button"
                disabled={hosted?.pending}
                onClick={() => fileRef.current?.click()}
                title={t('composer.attachImages')}
                className="press-scale flex h-6 shrink-0 items-center justify-center sq sq-md rounded-md px-1.5 text-text-muted hover:bg-white/5 hover:text-text"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            )}
            {hosted ? (
              hosted.controls
            ) : (
              <>
                <ModelPicker />
                {variant === 'session' && <AgentPicker />}
                <ThinkingPicker />
                {variant === 'session' && <ContextPicker />}
                <ContextMeter />
              </>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {!hosted && narreteEnabled && (
              <button
                type="button"
                aria-label={t('narrete.start')}
                title={t('narrete.start')}
                aria-haspopup="dialog"
                aria-pressed={narreteOpen}
                disabled={narreteOpen}
                onClick={async () => {
                  if (captureId.current) return
                  voice.interrupt()
                  const id = crypto.randomUUID()
                  captureId.current = id
                  setNarreteOpen(true)
                  setError('')
                  try {
                    const result = await api.narrete.start(id, chatId)
                    if (captureId.current !== id || useRoxyStore.getState().activeChatId !== chatId)
                      return
                    if (result.ok) {
                      const image: ComposerImage = {
                        ...result.image,
                        id: crypto.randomUUID(),
                        name: result.image.name ?? 'Narrete.png'
                      }
                      updateDraft((current) => ({
                        value: [current.value, result.text].filter(Boolean).join('\n\n'),
                        images: [...current.images, image]
                      }))
                      requestAnimationFrame(() => ref.current?.focus())
                    }
                    if (!result.ok && result.error !== 'cancelled')
                      setError(
                        t(
                          result.error === 'sendFailed'
                            ? 'narrete.errors.draftFailed'
                            : `narrete.errors.${result.error}`
                        )
                      )
                  } catch {
                    if (captureId.current === id) setError(t('narrete.errors.captureFailed'))
                  } finally {
                    if (captureId.current === id) {
                      captureId.current = null
                      setNarreteOpen(false)
                    }
                  }
                }}
                className={cn(
                  'press-scale flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
                  narreteOpen
                    ? 'bg-accent/15 text-accent'
                    : 'text-text-muted hover:bg-white/5 hover:text-text'
                )}
              >
                <MousePointer2 aria-hidden className="h-4 w-4" />
              </button>
            )}
            {!hosted && voice.enabled && voice.phase === 'recording' && (
              <VoiceMeter subscribe={voice.subscribeLevel} className="px-1 text-accent" />
            )}
            {!hosted && voice.enabled && (
              <button
                type="button"
                aria-label={t(voice.phase === 'idle' ? 'voice.start' : 'voice.stop')}
                title={t(voice.phase === 'idle' ? 'voice.start' : 'voice.stop')}
                aria-pressed={voice.phase !== 'idle'}
                aria-busy={voice.phase === 'starting' || voice.phase === 'stopping'}
                disabled={voice.phase === 'stopping'}
                onClick={voice.toggle}
                className={cn(
                  'press-scale flex h-8 w-8 shrink-0 items-center justify-center rounded-lg disabled:opacity-40',
                  voice.phase === 'idle'
                    ? 'text-text-muted hover:bg-white/5 hover:text-text'
                    : 'bg-danger/15 text-danger'
                )}
              >
                {voice.phase === 'starting' || voice.phase === 'stopping' ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </button>
            )}
            {showStop ? (
              <button
                onClick={onStop}
                title={t('composer.stop')}
                className="press-scale flex h-8 w-8 shrink-0 items-center justify-center sq sq-lg rounded-lg bg-white text-black hover:bg-white/90"
              >
                <Square className="h-3 w-3 fill-current" />
              </button>
            ) : (
              <div className="flex max-w-[min(100%,22rem)] flex-col items-end gap-1">
                {knownTargets.length > 1 && !sendTarget && (
                  <div
                    role="group"
                    aria-label={t('composer.chooseSendTo')}
                    className="flex flex-wrap justify-end gap-1"
                  >
                    <span className="px-1 text-[11px] text-text-muted">
                      {t('composer.chooseSendTo')}
                    </span>
                    {knownTargets.map((bot) => (
                      <button
                        key={bot.id}
                        type="button"
                        onClick={() => setPickedSendId(bot.id)}
                        className="press-scale rounded-md bg-white/5 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-white/10"
                      >
                        @{bot.username}
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  {sendTarget && (
                    <button
                      type="button"
                      onClick={() => void submit(sendTarget.id)}
                      disabled={!canSend || submitting}
                      title={t('composer.sendOnlyTo', { username: sendTarget.username })}
                      className="press-scale h-8 shrink-0 sq sq-lg rounded-lg bg-accent/15 px-2.5 text-xs font-medium text-accent hover:bg-accent/25 disabled:opacity-30"
                    >
                      {t('composer.sendTo', { username: sendTarget.username })}
                    </button>
                  )}
                  <button
                    onClick={() => void submit()}
                    disabled={!canSend || submitting}
                    aria-label={sending ? t('composer.addToQueue') : t('composer.send')}
                    title={sending ? t('composer.addToQueue') : t('composer.send')}
                    className="press-scale flex h-8 w-8 shrink-0 items-center justify-center sq sq-lg rounded-lg bg-white text-black hover:bg-white/90 disabled:opacity-30"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {error && (
        <p role="alert" className="mx-auto mt-2 max-w-3xl text-xs text-danger">
          {error}
        </p>
      )}
      {allowImages && (
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            void addFiles(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
      )}
    </div>
  )
}
