import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Message, MessagePart, QueueItem } from '@shared/types'
import { getTool } from '@shared/tools'
import { streamSignature } from '@shared/parts'
import { CanvasSurface, type CanvasLayoutContext } from './CanvasSurface'
import { transcriptCache, layoutTranscript } from './transcript'
import type { HitAction } from './scene'
import { promptEntries } from './prompt-history'
import { ACTIVITY_PHRASE_ROTATION_MS } from './activity-status'
import roxyLogo from '../assets/roxy.png'
import { useRoxyStore } from '../lib/store'
import { botAvatarUrl } from '../components/BotAvatar'
import { QueuedMessage } from '../components/QueuedMessage'

export type { CanvasProbe } from './CanvasSurface'

let decodedLogo: HTMLImageElement | null = null
let loadingLogo: Promise<HTMLImageElement> | null = null

function loadLogo(): Promise<HTMLImageElement> {
  if (decodedLogo) return Promise.resolve(decodedLogo)
  if (!loadingLogo) {
    const image = new Image()
    image.src = roxyLogo
    loadingLogo = image
      .decode()
      .then(() => {
        decodedLogo = image
        return image
      })
      .catch((error: unknown) => {
        loadingLogo = null
        throw error
      })
  }
  return loadingLogo
}

export interface CanvasTranscriptProps {
  hosted?: boolean
  hostedActivityStart?: number
  transparent?: boolean
  messages: Message[]
  streaming: MessagePart[] | null
  onCancelSubagent: (subChatId: string) => void
  onCancelTool: (callId: string) => void
  onScrollStateChange?: (atBottom: boolean) => void
  pinSignal?: number
  chatId: string | null
}

export function CanvasTranscript({
  hosted = false,
  hostedActivityStart,
  transparent = false,
  messages,
  streaming,
  chatId,
  pinSignal,
  onCancelSubagent,
  onCancelTool,
  onScrollStateChange
}: CanvasTranscriptProps): JSX.Element {
  const { t } = useTranslation()
  const cache = useMemo(() => transcriptCache(chatId ?? ''), [chatId])
  const mounted = useRef(false)
  const [logo, setLogo] = useState(() => decodedLogo)
  const [clock, setClock] = useState(0)
  const [editing, setEditing] = useState<QueueItem | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const prompts = useMemo(() => promptEntries(messages), [messages])
  const bots = useRoxyStore((s) => s.bots)
  const chats = useRoxyStore((s) => s.chats)
  const selectChat = useRoxyStore((s) => s.selectChat)
  const queue = useRoxyStore((s) => s.queue)
  const editQueued = useRoxyStore((s) => s.editQueued)
  useEffect(() => {
    setEditing(null)
    setDeleteError(null)
  }, [chatId])
  const localActivity = useRoxyStore((s) => (chatId ? s.activityStartedAt[chatId] : undefined))
  const activityStartedAt = hosted ? hostedActivityStart : localActivity
  // The queue is fetched with the messages, so it is only trustworthy once
  // this chat's transcript has landed.
  const queueLoaded = useRoxyStore((s) => s.messagesChatId === chatId)
  const ownBot = bots.find((bot) => bot.chatId === chatId)
  const speaker = useRoxyStore((s) => (chatId ? s.automationSpeakers[chatId] : undefined))
  const signature = streaming === null ? null : streamSignature(streaming)

  useEffect(() => () => cache.detach(), [cache])

  useEffect(() => {
    mounted.current = true
    // A shared decode survives StrictMode and chat remounts; message updates cannot replace its listener.
    void loadLogo()
      .then((image) => {
        if (mounted.current) setLogo(image)
      })
      .catch(() => {
        /* Keep the brand fallback; a future mount can retry the asset. */
      })
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (signature === null) return
    // Reveal cancellation for a long-running tool even when it emits no new deltas.
    const reveal = setTimeout(() => setClock((n) => n + 1), 1250)
    return () => clearTimeout(reveal)
  }, [signature])

  useEffect(() => {
    if (streaming === null) return
    // Keep this independent of token signatures: active output must not postpone rotation.
    const rotation = setInterval(() => setClock((n) => n + 1), ACTIVITY_PHRASE_ROTATION_MS)
    return () => clearInterval(rotation)
  }, [streaming !== null])

  const buildScene = useCallback(
    (context: CanvasLayoutContext) => {
      void clock
      cache.prune(messages)
      if (logo) context.view.images.set('__roxy__', logo)
      return layoutTranscript(
        {
          ...context,
          messages,
          streaming,
          activityStartedAt:
            activityStartedAt === undefined
              ? undefined
              : context.now - Math.max(0, Date.now() - activityStartedAt),
          botUsername: ownBot?.username,
          streamingBot: speaker,
          bots: hosted ? [] : bots,
          subagentIds: hosted
            ? new Set<string>()
            : new Set(chats.filter((chat) => chat.kind === 'sub').map((chat) => chat.id)),
          queue: hosted ? [] : queue,
          queueLoaded: !hosted && queueLoaded,
          botAvatar: botAvatarUrl,
          canCancel: (part) => {
            if (part.tool === 'task') return Boolean(part.subChatId)
            return (
              Boolean(part.callId) &&
              (part.cancellable ?? Boolean(getTool(part.tool)?.interruptible))
            )
          }
        },
        cache
      )
    },
    [
      hosted,
      messages,
      streaming,
      activityStartedAt,
      clock,
      logo,
      cache,
      bots,
      chats,
      queue,
      queueLoaded,
      ownBot?.username,
      speaker
    ]
  )

  const onAction = (action: HitAction): void => {
    if (hosted && action.type !== 'cancel') return
    if (
      action.type === 'edit-prompt' ||
      action.type === 'resend-prompt' ||
      action.type === 'delete-prompt'
    ) {
      const item = queue.find(
        (item) => item.id === action.queueId && item.chatId === chatId && item.state === 'failed'
      )
      if (!item) return
      if (action.type === 'edit-prompt') setEditing(item)
      else if (action.type === 'delete-prompt') {
        setDeleteError(null)
        void useRoxyStore
          .getState()
          .removeQueued(item.id)
          .catch(() => {
            if (useRoxyStore.getState().activeChatId === chatId)
              setDeleteError(t('transcript.deletePromptFailed'))
          })
      } else
        void editQueued(
          item.id,
          item.content,
          item.images?.map((image) => ({
            ...image,
            id: crypto.randomUUID(),
            name: image.name ?? ''
          }))
        ).catch(() => setEditing(item))
      return
    }
    if (action.type === 'session') {
      void selectChat(action.id)
      return
    }
    if (action.type === 'cancel') {
      const [messageId, ...indices] = action.id.split('/')
      const parts =
        messageId === '__streaming__' ? streaming : messages.find((m) => m.id === messageId)?.parts
      let part = parts?.[Number(indices[0])]
      for (const index of indices.slice(1))
        part = part?.type === 'tool' ? part.children?.[Number(index)] : undefined
      if (part?.type !== 'tool') return
      if (part.tool === 'task' && part.subChatId) onCancelSubagent(part.subChatId)
      else if (part.callId) onCancelTool(part.callId)
    }
  }

  return (
    <>
      <CanvasSurface
        transparent={transparent}
        key={chatId ?? ''}
        sceneKey={chatId ?? ''}
        buildScene={buildScene}
        pinSignal={pinSignal}
        onAction={onAction}
        onScrollStateChange={onScrollStateChange}
        prompts={prompts}
      />
      {deleteError && (
        <p role="alert" className="px-4 py-2 text-xs text-danger">
          {deleteError}
        </p>
      )}
      {editing && (
        <dialog
          ref={(node) => {
            if (node && !node.open) node.showModal()
          }}
          onCancel={() => setEditing(null)}
          aria-label={editing.content}
          className="m-auto w-[min(36rem,calc(100vw-2rem))] rounded-xl border border-border bg-surface p-3 text-text backdrop:bg-black/60"
        >
          <ul>
            <QueuedMessage
              key={editing.id}
              item={editing}
              index={0}
              total={1}
              onDone={() => setEditing(null)}
            />
          </ul>
        </dialog>
      )}
    </>
  )
}
