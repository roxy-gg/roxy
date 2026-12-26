import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronRight,
  CornerUpLeft,
  FolderOpen,
  Hammer,
  ListTree,
  Loader2,
  RotateCw,
  Settings,
  Square
} from 'lucide-react'
import type { Chat } from '@shared/types'
import { isVisibleQueueItem } from '@shared/queue'
import { backgroundOpacity } from '@shared/background'
import { useBackground } from '../lib/background'
import { ChatBackground } from './ChatBackground'
import { resolveSessionConfig } from '@shared/session-config'
import { useRoxyStore } from '../lib/store'
import { visibleMessages, visibleQueue } from '../lib/optimistic-messages'
import { taskTranscript } from '../lib/task-transcript'
import { useTranslation } from 'react-i18next'
import { cn } from '../lib/cn'
import { CanvasTranscript } from '../canvas/CanvasTranscript'
import { Composer } from './Composer'
import { BotSettingsPane } from './BotSettingsPane'
import { BotAvatar } from './BotAvatar'
import { CopilotReconnect } from './CopilotReconnect'
import { SessionInfo } from './SessionInfo'
import { WorkstreamStrip } from './WorkstreamStrip'
import { QueuedMessage } from './QueuedMessage'
import { UsageMeter } from './UsageMeter'
import { QuotaMeter } from './QuotaMeter'
import {
  useWorkspaceInspection,
  WorkspaceFileCanvas,
  WorkspaceInspector,
  WorkspaceSummary,
  type WorkspaceSelection
} from './WorkspaceInspector'
import { upstreamFor } from '@shared/cliproxy'
import { planSource } from '@shared/quota'
import {
  Queue,
  QueueList,
  QueueSection,
  QueueSectionContent,
  QueueSectionLabel,
  QueueSectionTrigger
} from './Queue'
import { Button } from './ui'
import roxy from '../assets/roxy.png'

/**
 * The transcript renders to a CANVAS, not to the DOM.
 *
 * The DOM version's cost grew with how much conversation EXISTED rather than
 * with how much of it you could see. A single agent turn can carry dozens of
 * tool cards, each with its own borders, its own scroll container and a
 * syntax-highlighted body living in a shadow root, and every streamed token
 * re-rendered the live turn and re-laid out the page around it. It needed a hard
 * 30-message window just to stay usable -- which is why an ordinary session
 * showed "showing the last 30 of N" while its own content did not even fill the
 * viewport.
 *
 * The canvas renderer is retained-mode: layout runs when content actually
 * changes, paint touches only the blocks the viewport intersects, and a settled
 * message's layout is cached by REFERENCE (its parts array never changes once
 * written to SQLite) so a streaming turn never re-measures the history above it.
 *
 * Large histories retain a height index for every message, but only nearby
 * parts are measured into scene nodes. This includes long single-turn agent
 * transcripts: opening a session must not re-layout thousands of old steps.
 *
 * The renderer lives in src/renderer/src/canvas/ -- text measurement, the
 * markdown and syntax-highlighting layers, the tool-card layouts, and the
 * painter.
 */

export function ChatView(): JSX.Element {
  const { t } = useTranslation()
  const background = useBackground()
  const storedMessages = useRoxyStore((s) => s.messages)
  const optimisticMessages = useRoxyStore((s) =>
    s.activeChatId ? s.optimisticMessages[s.activeChatId] : undefined
  )
  const mergedMessages = useMemo(
    () => visibleMessages(storedMessages, optimisticMessages),
    [storedMessages, optimisticMessages]
  )
  const sentMessageSignal = useRoxyStore((s) =>
    s.activeChatId ? (s.sentMessageSignal[s.activeChatId] ?? 0) : 0
  )
  const messagesChatId = useRoxyStore((s) => s.messagesChatId)
  const messagesError = useRoxyStore((s) => s.messagesError)
  const storedStreaming = useRoxyStore((s) =>
    s.activeChatId ? (s.streamingChats[s.activeChatId] ?? null) : null
  )
  const subagentPreviews = useRoxyStore((s) => s.subagentPreviews)
  const { messages, streaming } = useMemo(
    () => taskTranscript(mergedMessages, storedStreaming, subagentPreviews),
    [mergedMessages, storedStreaming, subagentPreviews]
  )
  const sending = useRoxyStore((s) =>
    s.activeChatId
      ? !!s.sendingChats[s.activeChatId] || !!s.runningAutomation[s.activeChatId]
      : false
  )
  const submit = useRoxyStore((s) => s.submit)
  const stop = useRoxyStore((s) => s.stop)
  const storedQueue = useRoxyStore((s) => s.queue)
  const optimisticQueue = useRoxyStore((s) =>
    s.activeChatId ? s.optimisticQueue[s.activeChatId] : undefined
  )
  const allQueued = useMemo(
    () => visibleQueue(storedQueue, optimisticQueue),
    [storedQueue, optimisticQueue]
  )
  // A running item's prompt is already persisted to the transcript by the main
  // process, so showing its queue row too renders the same message twice.
  // Only user requests appear here; automated handoffs and schedules stay hidden.
  const queue = useMemo(() => allQueued.filter(isVisibleQueueItem), [allQueued])
  const deliveryIssues = allQueued.filter(
    (item) => item.state === 'failed' && !messages.some((message) => message.id === item.messageId)
  )
  const newSession = useRoxyStore((s) => s.newSession)
  const selectChat = useRoxyStore((s) => s.selectChat)
  const activeChatId = useRoxyStore((s) => s.activeChatId)
  const chats = useRoxyStore((s) => s.chats)
  const bots = useRoxyStore((s) => s.bots)
  const settings = useRoxyStore((s) => s.settings)
  const providers = useRoxyStore((s) => s.providers)
  const copilotNeedsReauthentication = useRoxyStore((s) => s.copilotNeedsReauthentication)
  const refreshProviders = useRoxyStore((s) => s.refreshProviders)
  // A subagent working in ITS OWN session. Tracked separately from `sending`
  // (which is per-chat local-send state): nobody "sent" this turn from the UI —
  // the parent agent delegated it — so the only signal is the live run itself.
  const subagentRunning = useRoxyStore((s) =>
    s.activeChatId ? !!s.runningSubagents[s.activeChatId] : false
  )
  const [subagentSeconds, setSubagentSeconds] = useState(0)
  useEffect(() => {
    setSubagentSeconds(0)
    if (!subagentRunning) return
    const startedAt = Date.now()
    const clock = setInterval(
      () => setSubagentSeconds(Math.floor((Date.now() - startedAt) / 1000)),
      1000
    )
    return () => clearInterval(clock)
  }, [activeChatId, subagentRunning])
  const cancelSubagent = useRoxyStore((s) => s.cancelSubagent)
  const cancelToolCall = useRoxyStore((s) => s.cancelToolCall)

  const hasContent = messages.length > 0 || (streaming !== null && streaming.length > 0)
  // Wait for history even when live tokens are available, so arrival paints the complete tail once.
  const loading = !messagesError && messagesChatId !== activeChatId
  const isEmpty = !hasContent && !loading
  // History loading must not remove/reload media or flash a different opacity.
  const [lastBackgroundEmpty, setLastBackgroundEmpty] = useState(true)
  const backgroundEmpty = loading ? lastBackgroundEmpty : isEmpty
  if (!loading && !messagesError && lastBackgroundEmpty !== isEmpty) {
    setLastBackgroundEmpty(isEmpty)
  }
  const wallpaper =
    !!background.rendered &&
    !messagesError &&
    backgroundOpacity(background.settings, backgroundEmpty) > 0
  const botSettings = useRoxyStore((s) => s.botSettings)
  const setBotSettings = useRoxyStore((s) => s.setBotSettings)
  const botCloseRequest = useRef<(() => void) | null>(null)
  const [infoOpen, setInfoOpen] = useState(false)

  // The keyed canvas owns bottom-first arrival and resize anchoring. Queue changes must not re-pin it.
  useLayoutEffect(() => {
    setInfoOpen(false)
  }, [activeChatId])
  const activeChat = chats.find((c) => c.id === activeChatId)
  const [inspectorSession, setInspectorSession] = useState<string | null>(null)
  const inspectorOpen = inspectorSession === activeChatId && !!activeChatId
  const inspection = useWorkspaceInspection(activeChat, inspectorOpen)
  const [selectedFile, setSelectedFile] = useState<{
    sessionId: string
    selection: WorkspaceSelection
  } | null>(null)
  const fileSelection =
    inspectorOpen &&
    selectedFile?.sessionId === activeChatId &&
    inspection.snapshot?.roots.some((root) => root.id === selectedFile.selection.rootId)
      ? selectedFile.selection
      : null
  const queueHasUserRequests = queue.some(
    (item) => !item.scheduleId && (item.fromUser || !item.sourceChatId)
  )
  const sessionConfig = settings ? resolveSessionConfig(activeChat, settings) : null
  const selectedProvider = sessionConfig?.providerId ?? null
  const provider = selectedProvider
    ? providers.find((p) => p.id === selectedProvider)
    : providers[0]
  const isSub = activeChat?.kind === 'sub'
  const parentChat = activeChat?.parentId
    ? chats.find((c) => c.id === activeChat.parentId)
    : undefined
  const previousFile = useRef(false)
  useLayoutEffect(() => {
    if (previousFile.current && !fileSelection) {
      document.querySelector<HTMLButtonElement>('[data-workspace-toggle]')?.focus()
    }
    previousFile.current = !!fileSelection
  }, [fileSelection])
  const activeBot = bots.find((bot) => bot.chatId === activeChatId)
  const botPaneOpen = !!activeBot && botSettings?.botId === activeBot.id
  const sessionTasks = activeChat?.tasks ?? []
  const tasksDone = sessionTasks.filter((t) => t.status === 'completed').length
  // Any session can carry a description + checklist: the Explore subagent has
  // the metadata tool too, and its plan is exactly what you open its session to
  // read. Gate on having something to show, not on the session's kind.
  const hasSessionInfo = !!activeChat?.description?.trim() || sessionTasks.length > 0

  // No workspace open — prompt to open a folder to start a session.
  if (!activeChat) {
    return (
      <div
        data-wallpaper={
          (!!background.rendered && backgroundOpacity(background.settings, true) > 0) || undefined
        }
        className="chat-background-host relative isolate flex h-full min-w-0 flex-1 flex-col bg-bg"
        style={
          {
            '--chat-wallpaper-opacity': backgroundOpacity(background.settings, true)
          } as React.CSSProperties
        }
      >
        {background.settings.sidebarStyle === 'default' && <ChatBackground empty />}
        <div className="titlebar reserve-controls-right h-12 shrink-0" />
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <img
            src={roxy}
            alt="Roxy"
            className="h-16 w-16 rounded-2xl object-cover shadow-lg ring-1 ring-border"
          />
          <h1 className="mt-5 text-xl font-semibold">{t('chat.emptyTitle')}</h1>
          <p className="mt-1.5 max-w-xs text-sm text-text-muted">{t('chat.emptyBody')}</p>
          <Button variant="primary" className="mt-5" onClick={newSession}>
            <FolderOpen className="h-4 w-4" /> {t('chat.openFolder')}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div
      className="@container/chat relative flex h-full min-w-0 flex-1 bg-bg"
      data-inspector-open={inspectorOpen || undefined}
      data-file-open={!!fileSelection || undefined}
      data-shared-pane={
        (background.settings.sidebarStyle !== 'default' && !!background.rendered) || undefined
      }
    >
      {botPaneOpen && activeBot && (
        <BotSettingsPane
          key={activeBot.id}
          bot={activeBot}
          onClose={() => setBotSettings(null)}
          closeRequest={botCloseRequest}
        />
      )}
      <div
        key="conversation"
        className="chat-background-host relative isolate flex min-h-0 min-w-0 flex-1 flex-col"
        data-wallpaper={wallpaper || undefined}
        style={
          {
            '--chat-wallpaper-opacity': backgroundOpacity(background.settings, backgroundEmpty)
          } as React.CSSProperties
        }
        data-glass={(wallpaper && background.settings.glass) || undefined}
      >
        {wallpaper && background.settings.sidebarStyle === 'default' && (
          <ChatBackground empty={backgroundEmpty} />
        )}
        <header
          {...(fileSelection ? { inert: '' } : {})}
          className="titlebar reserve-controls-right flex h-12 shrink-0 items-center justify-between gap-3 px-4"
        >
          {activeBot ? (
            <div className="flex min-w-0 items-center gap-2">
              <BotAvatar username={activeBot.username} size={28} />
              <div className="min-w-0 truncate text-sm font-medium">@{activeBot.username}</div>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              {isSub ? (
                <Hammer className="h-4 w-4 shrink-0 text-text-muted" />
              ) : (
                <FolderOpen className="h-4 w-4 shrink-0 text-text-muted" />
              )}
              <span className="min-w-0 truncate text-sm font-medium">{activeChat.title}</span>
              {/* A delegate's session is only legible in context — who sent it, and
                a way back. The folder path is the parent's business. */}
              {isSub ? (
                parentChat && (
                  <button
                    onClick={() => void selectChat(parentChat.id)}
                    title={t('chat.backTo', { title: parentChat.title })}
                    className="flex min-w-0 items-center gap-1 truncate text-xs text-text-subtle transition-colors hover:text-text"
                  >
                    <CornerUpLeft className="h-3 w-3 shrink-0" />
                    <span className="truncate">{parentChat.title}</span>
                  </button>
                )
              ) : (
                <WorkspacePath chat={activeChat} />
              )}
              {subagentRunning && activeChatId && (
                // Clickable, because this used to be the one running thing in the
                // app with no way to stop it: a subagent's turn is driven by its
                // parent, so the composer's Stop was deliberately withheld here
                // (it had no request of its own to abort) and the session was
                // simply uninterruptible from its own view.
                <button
                  onClick={() => void cancelSubagent(activeChatId)}
                  title={t('chat.cancelSubagent')}
                  className="press-scale group flex shrink-0 items-center gap-1 sq sq-md rounded-md bg-accent/10 px-1.5 py-0.5 text-[11px] text-accent transition-colors hover:bg-accent/20"
                >
                  <Loader2 className="h-3 w-3 animate-spin group-hover:hidden" />
                  <Square className="hidden h-2.5 w-2.5 fill-current group-hover:block" />
                  <span className="group-hover:hidden">{t('chat.working')}</span>
                  {subagentSeconds > 0 && (
                    <span className="font-mono tabular-nums text-accent/70 group-hover:hidden">
                      {subagentSeconds}s
                    </span>
                  )}
                  <span className="hidden group-hover:inline">{t('chat.cancel')}</span>
                </button>
              )}
              {hasSessionInfo && (
                <button
                  onClick={() => setInfoOpen((o) => !o)}
                  title={t('chat.descriptionAndTasks')}
                  className={cn(
                    'flex shrink-0 items-center gap-1 sq sq-md rounded-md px-1.5 py-0.5 text-[11px] transition-colors',
                    infoOpen
                      ? 'bg-elevated text-text'
                      : 'text-text-muted hover:bg-white/5 hover:text-text'
                  )}
                >
                  <ListTree className="h-3.5 w-3.5" />
                  {sessionTasks.length > 0 && (
                    <span className="tabular-nums">
                      {tasksDone}/{sessionTasks.length}
                    </span>
                  )}
                  <ChevronRight
                    className={cn(
                      'h-3 w-3 transition-transform duration-200 ease-out-quart',
                      infoOpen && 'rotate-90'
                    )}
                  />
                </button>
              )}
            </div>
          )}
          <div className="flex shrink-0 items-center gap-2">
            {activeBot && (
              <button
                onClick={() => {
                  if (botPaneOpen) botCloseRequest.current?.()
                  else setBotSettings(activeBot.id)
                }}
                title={t('bots.settings')}
                aria-expanded={botPaneOpen}
                aria-controls={botPaneOpen ? 'bot-settings-pane' : undefined}
                className={cn(
                  'press-scale flex h-7 shrink-0 items-center gap-1.5 sq sq-lg rounded-lg px-2 text-xs',
                  botPaneOpen
                    ? 'bg-elevated text-text'
                    : 'text-text-muted hover:bg-white/5 hover:text-text'
                )}
              >
                <Settings className="h-3.5 w-3.5" /> {t('bots.settings')}
              </button>
            )}
            {/* Plan-billed (subscriptions, Copilot): remaining allowance. Per-token: recent spend. */}
            {activeChat && provider && selectedProvider ? (
              planSource(provider.seedId, upstreamFor) ? (
                <QuotaMeter provider={provider} model={sessionConfig?.model} />
              ) : (
                <UsageMeter provider={provider} />
              )
            ) : null}
            {!activeBot &&
              activeChat.kind !== 'bot' &&
              (activeChat.workspacePath || parentChat?.workspacePath) && (
                <WorkspaceSummary
                  snapshot={inspection.snapshot}
                  failed={inspection.failed}
                  open={inspectorOpen}
                  onToggle={() => {
                    setInspectorSession(inspectorOpen ? null : activeChat.id)
                    if (inspectorOpen) setSelectedFile(null)
                  }}
                />
              )}
          </div>
        </header>

        <div className="relative isolate flex min-h-0 min-w-0 flex-1">
          <div
            {...(fileSelection ? { inert: '' } : {})}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {infoOpen && <SessionInfo chat={activeChat} />}

            {messagesError ? (
              // A failed load used to be indistinguishable from an empty session:
              // silent, blank, and with no way back other than clicking away and
              // returning. Name it and make it recoverable.
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                <p className="max-w-xs text-sm text-text-muted">{t('chat.loadFailed')}</p>
                <Button variant="ghost" onClick={() => void selectChat(activeChat.id)}>
                  <RotateCw className="h-4 w-4" /> {t('common.retry')}
                </Button>
              </div>
            ) : loading ? (
              // Deliberately blank: a transcript read is a local SQLite query, so it
              // resolves within a frame or two and a spinner would be a flash of
              // chrome rather than information. This branch exists to stop the EMPTY
              // state from claiming the session has no messages
              // before we know that.
              <div className="min-h-0 flex-1" />
            ) : isEmpty ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
                {activeBot ? (
                  <div className="flex flex-col items-center gap-4">
                    <BotAvatar username={activeBot.username} size={56} />
                    <div className="flex max-w-xs flex-col gap-2">
                      <p className="text-sm font-medium text-text">
                        {t('bots.talkingTo', { username: activeBot.username })}
                      </p>
                      <p className="text-sm text-text-muted">{t('bots.intro')}</p>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-text-muted"></p>
                )}
              </div>
            ) : (
              <CanvasTranscript
                transparent={wallpaper}
                messages={messages}
                streaming={streaming}
                chatId={activeChatId}
                pinSignal={sentMessageSignal}
                onCancelSubagent={(subChatId) => void cancelSubagent(subChatId)}
                onCancelTool={(callId) => void cancelToolCall(callId)}
              />
            )}
            {/* The fade overlaps the scroller without adding layout space. The last
          message's own bottom padding keeps its text clear of the fade, and
          mr-2.5 leaves the scrollbar uncovered. */}
            <div
              aria-hidden
              className={cn(
                'pointer-events-none relative z-10 -mt-2 mr-2.5 h-2 shrink-0',
                !wallpaper && 'bg-gradient-to-b from-transparent to-bg'
              )}
            />

            {deliveryIssues.length > 0 && (
              <div className={cn('px-4 pt-2', !wallpaper && 'bg-bg')}>
                <div className="mx-auto max-w-3xl">
                  <p className="mb-1 text-xs text-danger">{t('queue.deliveryIssues')}</p>
                  <QueueList>
                    {deliveryIssues.map((item, i) => (
                      <QueuedMessage
                        key={item.id}
                        item={item}
                        index={i}
                        total={deliveryIssues.length}
                      />
                    ))}
                  </QueueList>
                </div>
              </div>
            )}
            {queue.length > 0 && (
              <div data-waiting-queue className={cn('px-4 pt-2', !wallpaper && 'bg-bg')}>
                <div className="mx-auto max-w-3xl">
                  <Queue>
                    <QueueSection defaultOpen>
                      <QueueSectionTrigger>
                        <QueueSectionLabel
                          label={t('chat.queued')}
                          count={queue.length}
                          icon={<ListTree className="h-3.5 w-3.5 text-text-subtle" />}
                        />
                        {sending && queueHasUserRequests && (
                          <span className="ml-auto text-[10px] text-text-subtle">
                            {t('chat.runsAfterReply')}
                          </span>
                        )}
                      </QueueSectionTrigger>
                      <QueueSectionContent>
                        <QueueList>
                          {queue.map((item, i) => (
                            <QueuedMessage
                              key={item.id}
                              item={item}
                              index={i}
                              total={queue.length}
                              pending={!!optimisticQueue?.some((entry) => entry.id === item.id)}
                            />
                          ))}
                        </QueueList>
                      </QueueSectionContent>
                    </QueueSection>
                  </Queue>
                </div>
              </div>
            )}

            {provider?.seedId === 'github-copilot' && (
              <CopilotReconnect
                key={provider.id}
                connectionId={provider.id}
                needed={copilotNeedsReauthentication[provider.id] ?? false}
                onConnected={refreshProviders}
              />
            )}

            {/* A subagent's session can now be stopped from its own composer: the Stop
          cancels the DELEGATE (there is no local request here to abort), which
          is what the button visibly means in this view. */}
            <Composer
              key={activeChatId}
              chatId={activeChat.id}
              onSend={submit}
              variant={activeChat.kind === 'bot' ? 'bot' : 'session'}
              sending={sending || subagentRunning}
              onStop={
                subagentRunning && activeChatId
                  ? () => void cancelSubagent(activeChatId)
                  : () => stop()
              }
            />

            {!activeBot && activeChat.kind !== 'bot' && <WorkstreamStrip />}
          </div>
        </div>
        {fileSelection && (
          <WorkspaceFileCanvas
            key={
              activeChat.id + fileSelection.rootId + fileSelection.path + fileSelection.comparison
            }
            sessionId={activeChat.id}
            selection={fileSelection}
            snapshot={inspection.snapshot}
            onEdit={() =>
              setSelectedFile({
                sessionId: activeChat.id,
                selection: { ...fileSelection, comparison: false }
              })
            }
            onBack={() => {
              setSelectedFile(null)
            }}
          />
        )}
      </div>
      {inspectorOpen && (
        <WorkspaceInspector
          key={activeChat.id + (inspection.snapshot?.roots.map((root) => root.id).join(',') ?? '')}
          sessionId={activeChat.id}
          snapshot={inspection.snapshot}
          failed={inspection.failed}
          onSelect={(selection) => setSelectedFile({ sessionId: activeChat.id, selection })}
          onClose={() => {
            setInspectorSession(null)
            setSelectedFile(null)
          }}
        />
      )}
    </div>
  )
}

/**
 * The folder this session's agent actually runs in, click to copy.
 *
 * Shows `worktreePath` in preference to `workspacePath`. Those differ for every
 * workstream: the project folder is the repo you opened, but the agent's cwd is
 * an isolated checkout under `worktrees/`. Showing the project path meant the
 * header named a directory the session was NOT editing — actively misleading
 * when several workstreams are open and you are trying to work out which
 * checkout a dev server or an editor tab belongs to.
 *
 * Copying is the point: these paths are long, truncated by the header, and
 * mostly wanted for pasting into a terminal. Selecting truncated text by hand
 * is fiddly, so the whole thing is one click.
 */
export function WorkspacePath({
  chat
}: {
  chat: Pick<Chat, 'workspacePath' | 'worktreePath' | 'repos'>
}): JSX.Element | null {
  const { t } = useTranslation()
  const path = chat.worktreePath ?? chat.workspacePath
  const [copied, setCopied] = useState(0)

  // Keyed on the click COUNT, not a boolean: clicking again while the
  // confirmation is still up restarts the window, instead of the first click's
  // timer cutting the second one short.
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(0), 1200)
    return () => clearTimeout(t)
  }, [copied])

  if (!path) return null

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(path)
      setCopied((n) => n + 1)
    } catch {
      // Clipboard can be denied; the path stays readable in the tooltip.
    }
  }

  // For a multi-repo session this path is a COMPOSITE root: not a checkout
  // itself, but the folder holding one per repo. It is still the right thing to
  // copy (it is what you open in an editor to see the whole workstream), but
  // the tooltip has to say so - on its own it names a directory that contains
  // none of the code directly and is not even a git repository.
  const repos = chat.repos ?? []
  const detail =
    repos.length > 1 ? t('chat.pathContains', { names: repos.map((r) => r.name).join(', ') }) : ''

  return (
    <button
      onClick={() => void copy()}
      // The label is truncated, so the tooltip carries the full path.
      title={t('chat.pathTooltip', { path, detail })}
      className="press-scale relative flex min-w-0 items-center sq sq-md rounded-md px-1 py-0.5 text-xs text-text-subtle hover:bg-white/5 hover:text-text-muted"
    >
      {/* The path fades rather than unmounting, so the button keeps its width
          and nothing in the header shifts while the confirmation shows. */}
      <span
        className={cn(
          'truncate transition-opacity duration-150 ease-out-quart',
          copied && 'opacity-0'
        )}
      >
        {path}
      </span>
      {/* Confirmation sits ON TOP of the path, left-aligned to it, so it reads
          as the same object changing state. Fires often enough that a moving
          toast would be noise -- this is the smallest thing that still answers
          "did that work?". */}
      <span
        aria-live="polite"
        className={cn(
          'absolute inset-y-0 left-1 flex items-center gap-1 text-success transition-[opacity,transform] duration-150 ease-out-quart',
          copied ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-0.5 opacity-0'
        )}
      >
        <Check className="h-3 w-3 shrink-0" />
        {t('chat.copied')}
      </span>
    </button>
  )
}
