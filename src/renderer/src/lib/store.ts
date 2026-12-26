import { create } from 'zustand'
import { DEFAULT_AGENT_ID, getAgent } from '@shared/agents'
import type { Language } from '@shared/i18n'
import { isClaimedQueueItem, moveVisibleQueueItem, nextQueueItem } from '@shared/queue'
import i18n, { applyLanguage } from '../i18n'
import type {
  AppSettings,
  Chat,
  ConnectedProvider,
  Message,
  MessagePart,
  QueueItem,
  ReasoningEffort,
  UsageStats
} from '@shared/types'
import type {
  AutomationDelta,
  ChatMessage,
  LlmEvent,
  LlmResult,
  ModelInfo,
  ModelCatalogResult,
  RemoteDelta,
  RemoteState,
  McpTunnelState,
  SessionsUpdated,
  SetWorktreeRootResult,
  SubagentDelta
} from '@shared/api'
import { selectPromptName, buildEnvironment, assembleSystemPrompt } from '@shared/prompt'
import { PROMPT_TEXT, AGENT_PROMPT_TEXT } from '@shared/prompt-text'
import { reconstructTurn, REPLAY_OUTPUT_CAP } from '@shared/tool-history'
import { PartsFold, partsToContent, restorePartsSnapshot, taskPreview } from '@shared/parts'
import { isOverflow, pruneToolMessages, KEEP_RECENT_TOKENS } from '@shared/context'
import { resolveProviderModel } from '@shared/models'
import {
  clampReasoningEffort,
  contextBudgetFor,
  resolveSessionConfig,
  type SessionConfig,
  type SessionConfigPatch
} from '@shared/session-config'
import { uniqueSlug } from '@shared/slugs'
import { shouldAutoWorkstream, statusKeyForSession } from '@shared/workstream'
import { api } from './api'
import { applyMotion, motionSnapshot, type MotionPreference } from './motion'
import { createStreamPublisher, type StreamPublisher } from './stream-publisher'
import { notifyTurnComplete } from './notify'
import type { ComposerImage } from './images'
import { pruneComposerDrafts, type ComposerDrafts } from './composerDrafts'
import { remainingOptimisticMessages, visibleMessages } from './optimistic-messages'
import type {
  GitStatusView,
  MultiSyncOutcome,
  RepoStatusView,
  ServiceView,
  SyncOutcome,
  WorktreeView
} from '@shared/api'
import { aggregateLifecycle, aggregateRepoStatus, describeCompositeLifecycle } from '@shared/repos'
import type { ForgeStatusView } from '@shared/forge'
import { loadRepoStatusCache, retainForgeStatus, saveRepoStatusCache } from './repo-status-cache'
import type { Bot } from '@shared/bots'

interface RoxyStore {
  /** Bounded live transcripts for task cards, including detached delegates. */
  subagentPreviews: Record<string, MessagePart[]>
  ready: boolean
  settings: AppSettings | null
  /**
   * Anonymous usage tracking. Not part of settings because the main process
   * stores it outside the database, so a factory reset can't opt someone back in.
   */
  telemetryEnabled: boolean
  providers: ConnectedProvider[]
  copilotNeedsReauthentication: Record<string, boolean>
  /** Provider model lists; Copilot availability is refreshed from the account. */
  modelCatalog: Record<string, ModelInfo[]>
  /**
   * Providers whose catalog has been REQUESTED and settled, however it settled.
   *
   * Distinct from `modelCatalog` having a key, because empty public/proxy lists
   * are retried rather than cached. Without this the picker
   * cannot tell "still fetching" from "genuinely has no models", and blanked
   * the whole menu behind whichever provider was slowest.
   */
  modelsTried: Record<string, boolean>
  /** Safe catalog failure per connection; cleared when discovery is retried. */
  modelErrors: Record<string, ModelCatalogResult['error']>
  /** Actual in-flight discovery, including retries after a previous attempt. */
  modelsLoading: Record<string, boolean>
  /** Last 5 distinct model picks per provider, lazy-loaded + refreshed on selection. */
  recentModels: Record<string, { model: string; usedAt: number }[]>
  /**
   * Models omitted from the picker, as `providerId:model` keys. A Set:
   * membership is queried once per row over a long list, and there is no order to preserve.
   */
  hiddenModels: Set<string>
  chats: Chat[]
  activeChatId: string | null
  /** Unsent text and image attachments, scoped to the chat they belong to. */
  composerDrafts: ComposerDrafts
  messages: Message[]
  /** User writes waiting for SQLite, scoped so transcript reloads cannot erase them. */
  optimisticMessages: Record<string, Message[]>
  /** Increments on direct submission to pin the transcript to the newly sent prompt. */
  sentMessageSignal: Record<string, number>
  /** Incremented only after a user write succeeds, for composer retry safety. */
  acceptedSends: Record<string, number>
  /**
   * Which chat `messages` actually holds, or `null` while a load is in flight.
   *
   * `selectChat` blanks `messages` synchronously and refills it only after an
   * await, so in between `messages: []` means "not loaded yet" — indistinguishable
   * from "this session is genuinely empty" if you only look at the array. The
   * transcript rendered its empty state for both, so every switch flashed a blank
   * pane, and a load that rejected left it blank permanently (nothing retried, and
   * the rejection surfaced nowhere).
   *
   * Keyed on the chat id rather than a boolean because it also has to be wrong in
   * the right way: during a switch it names the PREVIOUS chat, which is still not
   * `activeChatId`, so the pane knows it is stale without a second flag.
   */
  messagesChatId: string | null
  /** Set when a transcript load failed, so the pane can offer a retry. */
  messagesError: boolean
  /** Chats with an in-flight send, keyed by chat id. Survives switching chats. */
  sendingChats: Record<string, boolean>
  /** In-progress assistant parts per chat while a reply streams in. */
  streamingChats: Record<string, MessagePart[]>
  /** Turn start or latest tool start per chat, retained while switching views. */
  activityStartedAt: Record<string, number>
  /**
   * The open session's mode, mirrored from its `chat.agentId` for synchronous
   * reads (the composer + the context meter re-render on every keystroke, and
   * a store lookup is cheaper than finding the chat each time). `selectChat`
   * loads it from the session; `setActiveAgent` writes both back.
   */
  activeAgentId: string
  /** Project instruction blocks (AGENTS.md etc.) cached per workspace path. */
  projectInstructions: Record<string, string[]>
  /** Workspace paths in the user's chosen sidebar order (top → bottom). */
  projectOrder: string[]
  bots: Bot[]
  botSettings: { botId: string; confirmDelete: boolean } | null
  setBotSettings: (botId: string | null, confirmDelete?: boolean) => void
  /** Main-owned queued turns, distinct from renderer-owned direct sends. */
  runningAutomation: Record<string, true>
  startingAutomation: Record<string, boolean>
  automationSpeakers: Record<string, { botId?: string; botUsername?: string }>
  /**
   * The chat whose composer should take focus, because it was opened for
   * someone to start TYPING immediately (creating a bot is the only such case
   * today). A plain `selectChat` deliberately leaves this alone, so clicking
   * through the sidebar to read never steals the caret.
   *
   * It names the CHAT rather than counting requests: the composer is keyed by
   * chat id and remounts on every switch, so a counter read at mount time is
   * indistinguishable from one that was already consumed. The composer clears
   * this once it has focused.
   */
  composerFocusChatId: string | null
  /** Pending prompts queued on the active chat (FIFO). */
  queue: QueueItem[]
  /** Queue submissions awaiting IPC, displayed separately from editable durable rows. */
  optimisticQueue: Record<string, QueueItem[]>
  /** Chats with a pending stop request, keyed by chat id. */
  stopChats: Record<string, boolean>
  /** Chats currently being compacted, keyed by chat id. */
  compactingChats: Record<string, boolean>
  /** Running background subagent tasks, keyed by parent session id (Phase 11). */
  /**
   * Subagent sessions with a run in flight, by SUB chat id. Drives the live
   * bubble in a subagent's own chat view and its sidebar spinner — both of which
   * used to be impossible, since a subagent's work only ever streamed into its
   * parent's `task` card.
   */
  runningSubagents: Record<string, true>
  /** Remote Workspace sharing status — mirrors the main process's RemoteState. */
  remote: RemoteState
  mcpTunnel: McpTunnelState | null
  /** Background processes for the active session (the Services panel). */
  services: ServiceView[]
  /** Is a `git` binary available at all? null until probed once. */
  gitAvailable: boolean | null
  /**
   * Git state per WORKTREE path (or project folder for sessions without one),
   * so N sessions sharing a worktree share one poll instead of N.
   */
  gitStatus: Record<string, GitStatusView>
  /**
   * Remote/PR state, keyed by the same worktree path as `gitStatus` so the two
   * always agree. Populated by the same poll - a separate one would double the
   * git spawns for a strictly worse result.
   */
  forgeStatus: Record<string, ForgeStatusView>
  /**
   * Per-repo git state for MULTI-REPO sessions, keyed by the same composite
   * path as `gitStatus`.
   *
   * A separate map rather than a field on `gitStatus` because the two answer
   * different questions and arrive from different calls: `gitStatus[composite]`
   * is the aggregate the row displays, this is the breakdown behind it. Empty
   * or absent means single-repo, which is every session that isn't composite.
   */
  repoStatus: Record<string, RepoStatusView[]>
  /**
   * Which project folders are folders OF repos, keyed by project path.
   *
   * Cached because it gates the workstream strip on EVERY render for a
   * multi-repo project, and the answer is a filesystem scan. Undefined means
   * "not probed yet", which must not be read as false: doing so is what hid the
   * strip for multi-repo projects in the first place.
   */
  projectRepos: Record<string, boolean>
  /** Live worktrees per project folder, for the workstream menu. */
  worktrees: Record<string, WorktreeView[]>
  /** Branches per project folder, loaded lazily when the menu opens. */
  gitBranches: Record<string, string[]>
  /** Token-usage + cost dashboard (last 30 days); null until first fetched. */
  usageStats: UsageStats | null

  bootstrap: () => Promise<void>
  refreshChats: () => Promise<void>
  refreshBots: () => Promise<void>
  reorderBots: (ids: string[]) => Promise<void>
  refreshQueue: () => Promise<void>
  refreshProviders: () => Promise<void>
  /** Persist the connected provider order (optimistic). `ids` = full list, top-to-bottom. */
  reorderProviders: (ids: string[]) => Promise<void>
  /**
   * The config the OPEN session runs with: its own pinned values, falling back
   * to the global last-used ones. The single read path for the composer
   * pickers and the send path - never read `settings.activeModel` directly.
   */
  sessionConfig: () => SessionConfig
  /**
   * Change part of the open session's config.
   *
   * Writes TWICE, on purpose: the session row (so the change is scoped to this
   * session and survives a restart) and the matching global setting (so the
   * next NEW session inherits it). That is the whole feature - sessions are
   * independent, and new ones start from whatever you last picked.
   */
  setSessionConfig: (patch: SessionConfigPatch) => Promise<void>
  selectModel: (providerId: string, model: string) => Promise<void>
  ensureModels: (providerId: string) => Promise<void>
  ensureRecentModels: (providerId: string) => Promise<void>
  /** Load the hidden-model deny-list once (cached until toggled). */
  ensureHiddenModels: () => Promise<void>
  /** Hide or show one model in the picker. */
  setModelHidden: (providerId: string, model: string, hidden: boolean) => Promise<void>
  /** Replace one provider's entire hidden set — Hide all / Show all, in one write. */
  setProviderHiddenModels: (providerId: string, models: string[]) => Promise<void>
  setReasoningEffort: (level: ReasoningEffort) => Promise<void>
  setContextLimit: (limit: number | null) => Promise<void>
  setAutoWorkstream: (enabled: boolean) => Promise<void>
  setFreshWorkstream: (enabled: boolean) => Promise<void>
  setWorktreeSetupCommand: (command: string) => Promise<void>
  setTelemetryEnabled: (enabled: boolean) => Promise<void>
  setBranchPrefix: (prefix: string) => Promise<void>
  setNotifyOnComplete: (enabled: boolean) => Promise<void>
  setNotifyBotsOnComplete: (enabled: boolean) => Promise<void>
  setBotNotificationIcon: (enabled: boolean) => Promise<void>
  setNarreteEnabled: (enabled: boolean) => Promise<void>
  setWorktreeRoot: (dir: string | null) => Promise<SetWorktreeRootResult>
  setLanguage: (language: Language) => Promise<void>
  setMotion: (preference: MotionPreference) => Promise<void>
  selectChat: (id: string) => Promise<void>
  clearActive: () => void
  newSession: () => Promise<void>
  newSessionInProject: (workspacePath: string) => Promise<void>
  /**
   * Whether a new session in this folder should get its own workstream.
   * Resolves the setting against a live git probe (async: most folders are not
   * repos, and only git can say).
   */
  autoWorkstreamFor: (workspacePath: string | null) => Promise<boolean>
  /** Create a bot and open its chat. With no username it gets a free one and is
   *  named in conversation; returns it so schedules can be attached. */
  createBot: (username?: string, instructions?: string) => Promise<Bot>
  removeBot: (id: string) => Promise<void>
  setActiveAgent: (id: string) => Promise<void>
  /** Load + cache a workspace's instruction files (AGENTS.md etc.) for sizing. */
  ensureProjectInstructions: (workspacePath: string) => Promise<void>
  deleteChat: (id: string) => Promise<void>
  /**
   * Copy a session's history into a new session and open it. Use it to take a
   * line of work somewhere else without starting from scratch or disturbing
   * what's already running there.
   */
  forkChat: (id: string) => Promise<void>
  renameChat: (id: string, title: string) => Promise<void>
  /** Persist a project's session order (optimistic). `ids` = full project list, top-to-bottom. */
  reorderSessions: (workspacePath: string | null, ids: string[]) => Promise<void>
  /** Persist the project (workspace) order (optimistic). `paths` = full list, top → bottom. */
  reorderProjects: (paths: string[]) => Promise<void>
  submit: (content: string, images?: ComposerImage[]) => Promise<void>
  /** Reconcile main-owned turns after window suspension or a missed terminal event. */
  refreshLiveState: () => Promise<void>
  /**
   * Explicit composer action: queue the prompt so ONLY this collaborator answers
   * as a guest in the shared project session. Default Enter / submit still goes
   * to Roxy.
   */
  submitToCollaborator: (content: string, botId: string, images?: ComposerImage[]) => Promise<void>
  sendMessage: (content: string, chatId?: string, images?: ComposerImage[]) => Promise<void>
  removeQueued: (id: string) => Promise<void>
  moveQueued: (id: string, direction: 'up' | 'down') => Promise<void>
  /** Edit a queued prompt in place (text + images), keeping its queue position. */
  editQueued: (id: string, content: string, images?: ComposerImage[]) => Promise<void>
  /** Refresh the usage/cost dashboard (called on turn end + when the pill opens). */
  refreshUsage: () => Promise<void>
  /**
   * Stop a session's turn. Defaults to the active chat; pass an id to stop a
   * session that isn't on screen (a background turn used to be unstoppable —
   * the only Stop button was the composer's, which only ever knew the open one).
   */
  stop: (targetChatId?: string) => void
  /** Cancel ONE running subagent by its session id, leaving its parent turn alive. */
  cancelSubagent: (subChatId: string) => Promise<void>
  /**
   * Cancel ONE running tool call by its call id, leaving the turn alive.
   *
   * The narrow-gauge Stop: kill the wedged `bash` or the fetch that will never
   * answer, and let the model keep the rest of the step and carry on.
   */
  cancelToolCall: (callId: string) => Promise<void>
  /** Cancel one detached background task launched by a session. */
  /** Start sharing the active session to a phone via the roxy.gg relay. */
  startRemote: () => Promise<void>
  /** Stop sharing + revoke the room/token (Stop sharing). */
  stopRemote: () => Promise<void>
  /** Sync the current sharing status from main (e.g. after a window reload). */
  refreshRemote: () => Promise<void>
  compactConversation: (chatId?: string) => Promise<void>
  /** Reload the active session's background processes. */
  refreshServices: (sessionId: string) => Promise<void>
  /**
   * Refresh git status for a session's cwd. Cheap and idempotent — the strip
   * calls it on a timer and on window focus. Polling, not fs.watch: with N
   * worktrees watchers multiply, and fs.watch is unreliable on Windows.
   */
  refreshGitStatus: (chatId: string) => Promise<void>
  /** Probe (once, cached) whether a project folder is a folder OF repos. */
  ensureProjectRepos: (workspacePath: string) => Promise<void>
  /**
   * Refresh git + PR status for EVERY session, so the sidebar can show where
   * each workstream stands without the user opening it.
   *
   * Deduped by cwd, because that is the unit of work: ten sessions in one
   * worktree are one git spawn, not ten. The forge side is deduped again in
   * the main process (60s TTL, shared in-flight promise), so a sweep over a
   * dozen sessions costs a dozen local `git status` calls and, at most, one
   * network request per distinct branch per minute.
   */
  refreshAllGitStatus: () => Promise<void>
  /** Push this session's branch to origin, then refresh its status. */
  pushBranch: (chatId: string) => Promise<{ ok: boolean; error?: string }>
  /**
   * Fast-forward this session's branch onto its upstream. Refuses (rather than
   * merges) when the branch has local commits, and refuses outright while a
   * turn is running - see `syncBranch`.
   */
  pullBranch: (chatId: string) => Promise<SyncOutcome>
  /**
   * Update / reset EVERY repo of a multi-repo session.
   *
   * Separate from `pullBranch`/`resetBranch` because the outcome is per-repo -
   * see `syncAllRepos`. Callers pick by whether the session has `repos`.
   */
  pullAllRepos: (chatId: string) => Promise<MultiSyncOutcome>
  resetAllRepos: (chatId: string) => Promise<MultiSyncOutcome>
  /**
   * Push EVERY repo of a multi-repo session.
   *
   * Separate from `pushBranch` for the same reason `pullAllRepos` is separate
   * from `pullBranch`: four repos produce four outcomes, and there is no single
   * `ok` that is true when three pushed and one was rejected.
   */
  pushAllRepos: (chatId: string) => Promise<MultiSyncOutcome>
  /** Hard-reset onto the upstream, stashing uncommitted work first. */
  resetBranch: (chatId: string) => Promise<SyncOutcome>
  /** Load the worktrees + branches for a project (menu open). */
  refreshWorktrees: (workspacePath: string) => Promise<void>
  /**
   * Create a workstream and open a NEW SESSION in it. Never relocates the
   * current session — a workstream is a parallel line of work, not a move.
   */
  newWorkstream: (input: {
    workspacePath: string
    mode: 'new' | 'fromBranch' | 'attach'
    branch?: string
  }) => Promise<void>
  /** Handle a background subagent task state change (Phase 11). */
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Accept a session id only if it really is one.
 *
 * Actions shaped `(chatId?: string) => …` are the natural thing to hand
 * straight to an onClick — and React then calls them with the SyntheticEvent,
 * which silently becomes the "session" to act on. TypeScript does not catch it:
 * `(id?: string) => void` is assignable to `() => void`, so `onClick={stop}`
 * compiles clean. The failure mode is ugly and remote from the cause — the event
 * keys state as "[object Object]", matches no session, and blows up as
 * "An object could not be cloned" when it reaches an IPC boundary, leaving the
 * button looking stuck.
 *
 * So every such action funnels its argument through here: anything that is not a
 * string means "the active session".
 */
const asChatId = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined

let botsSubscribed = false
let automationSubscribed = false
let notifyActivatedSubscribed = false
let llmDeltaSubscribed = false
let remoteStateSubscribed = false
let remoteDeltaSubscribed = false
let subagentDeltaSubscribed = false
let chatsUpdatedSubscribed = false
/** Routes streamed completion events to the in-flight send for a request id. */
const deltaHandlers = new Map<string, (event: LlmEvent) => void>()
/** The active llm request id per chat, so stop() can abort the right stream. */
const chatRequests = new Map<string, string>()
/**
 * In-flight `ensureModels` calls, keyed by provider.
 *
 * The picker asks for every connected provider in one tick, and the composer's
 * other controls ask for the active one on the same tick. Without this each
 * caller awaits its own IPC round trip - and for a subscription provider
 * `models:list` can BOOT THE SIDECAR, so the duplicates aren't merely wasteful,
 * they queue behind a process launch. One promise per provider, shared.
 */
const modelCatalogInflight = new Map<string, Promise<void>>()
/** Same, for the hidden-model deny-list — every ModelPicker and Settings mount asks. */
let hiddenModelsLoaded = false
/** Events buffered until the automation snapshot supplies their missing prefix. */
let automationSnapshotEvents: AutomationDelta[] | null = null
let automationRefresh: Promise<void> | null = null
const automationEnded = new Set<string>()
let subagentRevision = 0
const subagentRunRevisions = new Map<string, number>()
const subagentHydrations = new Map<string, SubagentDelta[]>()
/** Bumped on every turn start/end per session, so a completion can tell it went stale. */
const automationTurnRevisions = new Map<string, number>()
const transcriptLoads = new Map<string, number>()
const queueLoads = new Map<string, number>()

/** A persisted reply must exist locally before its live bubble is cleared. */
function rememberMessage(message: Message): void {
  useRoxyStore.setState((s) =>
    s.activeChatId !== message.chatId
      ? s
      : {
          optimisticMessages: {
            ...s.optimisticMessages,
            [message.chatId]: [
              ...(s.optimisticMessages[message.chatId] ?? []).filter((m) => m.id !== message.id),
              message
            ]
          },
          ...(s.messagesChatId === message.chatId
            ? { messages: visibleMessages(s.messages, [message]) }
            : {})
        }
  )
}

/** One ordering guard for every transcript read, including navigation and task completion. */
async function loadTranscript(chatId: string): Promise<void> {
  if (useRoxyStore.getState().activeChatId !== chatId) return
  const revision = (transcriptLoads.get(chatId) ?? 0) + 1
  transcriptLoads.set(chatId, revision)
  const queueRevision = (queueLoads.get(chatId) ?? 0) + 1
  queueLoads.set(chatId, queueRevision)
  try {
    const acknowledged = new Set(
      (useRoxyStore.getState().optimisticQueue[chatId] ?? [])
        .filter((item) => !item.id.startsWith('optimistic:'))
        .map((item) => item.id)
    )
    const [messages, queue] = await Promise.all([api.messages.list(chatId), api.queue.list(chatId)])
    const state = useRoxyStore.getState()
    if (state.activeChatId !== chatId || transcriptLoads.get(chatId) !== revision) return
    useRoxyStore.setState((s) => {
      const optimisticQueue = { ...s.optimisticQueue }
      optimisticQueue[chatId] = (optimisticQueue[chatId] ?? []).filter(
        (item) => !queue.some((saved) => saved.id === item.id) && !acknowledged.has(item.id)
      )
      if (!optimisticQueue[chatId].length) delete optimisticQueue[chatId]
      const optimisticMessages = { ...s.optimisticMessages }
      optimisticMessages[chatId] = remainingOptimisticMessages(
        messages,
        optimisticMessages[chatId] ?? []
      )
      if (!optimisticMessages[chatId].length) delete optimisticMessages[chatId]
      return {
        messages,
        queue: queueLoads.get(chatId) === queueRevision ? queue : s.queue,
        messagesChatId: chatId,
        messagesError: false,
        optimisticQueue,
        optimisticMessages
      }
    })
  } catch {
    const state = useRoxyStore.getState()
    if (
      state.activeChatId === chatId &&
      transcriptLoads.get(chatId) === revision &&
      state.messagesChatId !== chatId
    )
      useRoxyStore.setState({ messagesError: true })
  }
}

function applyAutomationDelta(payload: AutomationDelta): void {
  const id = payload.sessionId
  automationSnapshotEvents?.push(payload)
  // A new run has an explicit boundary; stray output cannot reopen an ended one.
  if (payload.kind !== 'turn' && automationEnded.has(id)) return
  if (payload.kind === 'turn') {
    if (payload.state === 'running') automationEnded.delete(id)
    else automationEnded.add(id)
  }

  if (payload.kind === 'phase') {
    useRoxyStore.setState((s) => ({
      startingAutomation: { ...s.startingAutomation, [id]: payload.phase === 'starting' }
    }))
    return
  }
  if (payload.kind === 'turn') {
    automationTurnRevisions.set(id, (automationTurnRevisions.get(id) ?? 0) + 1)
    if (payload.message) rememberMessage(payload.message)
    useRoxyStore.setState((s) => {
      const automationSpeakers = { ...s.automationSpeakers }
      if (payload.state === 'running')
        automationSpeakers[id] = { botId: payload.botId, botUsername: payload.botUsername }
      else delete automationSpeakers[id]
      // A new turn starts clean, like clearStop() in sendMessage: a Stop left
      // over from an idle session or a compaction must not silence this one.
      const stopChats = { ...s.stopChats }
      if (payload.state === 'running') delete stopChats[id]
      return {
        automationSpeakers,
        stopChats,
        startingAutomation: {
          ...s.startingAutomation,
          [id]: payload.state === 'running' && payload.phase === 'starting'
        }
      }
    })
  }
  // Reuse the remote fold and publisher; never keep a second live parts tree.
  applyRemoteDelta(payload)
  useRoxyStore.setState((s) => {
    const running = payload.kind !== 'turn' || payload.state === 'running'
    if (Boolean(s.runningAutomation[id]) === running) return s
    const runningAutomation = { ...s.runningAutomation }
    if (running) runningAutomation[id] = true
    else delete runningAutomation[id]
    return { runningAutomation }
  })
  if (payload.kind === 'turn') {
    void loadTranscript(id)
    if (payload.state !== 'running') {
      // Queued, bot and scheduled turns run in main; this is the renderer's only
      // sign that one ended. A Stop pressed on it is consumed here, so the next
      // turn in this session is not silenced by a stale flag.
      const stopped = Boolean(payload.stopped || useRoxyStore.getState().stopChats[id])
      if (stopped)
        useRoxyStore.setState((s) => {
          const stopChats = { ...s.stopChats }
          delete stopChats[id]
          return { stopChats }
        })
      // Captured now: if another turn starts while these round trips are in
      // flight, this completion is stale and must not announce itself.
      const turnRevision = automationTurnRevisions.get(id)
      void useRoxyStore
        .getState()
        .refreshChats()
        .then(() => (stopped ? undefined : notifyIfSessionIdle(id, { turnRevision })))
        .catch((error) => console.warn('Failed to notify turn completion:', error))
      void useRoxyStore.getState().refreshUsage()
    }
  }
}

/**
 * Notify that a session's turn finished, unless queued work is about to start.
 *
 * Checking the queue keeps a chain of prompts (or a bot handoff) from chiming
 * once per step: only the turn that leaves the session idle announces itself.
 * Reuse main's `nextQueueItem` admission policy: blocked automation can yield
 * to user prompts, and claimed work anywhere in the queue keeps it busy.
 *
 * `turnRevision` pins the turn being announced. Main can start the next turn
 * while the queue is being read; that one will announce itself later.
 *
 * Main reports Stop on the completion event itself, not through old failed
 * queue rows: those can outlive the turn that was stopped.
 */
async function notifyIfSessionIdle(
  chatId: string,
  { turnRevision = automationTurnRevisions.get(chatId) }: { turnRevision?: number } = {}
): Promise<void> {
  const initial = useRoxyStore.getState()
  const bot = initial.chats.some((chat) => chat.id === chatId && chat.kind === 'bot')
  if (!(bot ? initial.settings?.notifyBotsOnComplete : initial.settings?.notifyOnComplete)) return
  let items: QueueItem[]
  try {
    items = await api.queue.list(chatId)
  } catch (error) {
    console.warn('Failed to check queue before notifying:', error)
    return
  }
  if (items.some(isClaimedQueueItem) || nextQueueItem(items)) return
  const state = useRoxyStore.getState()
  if (
    automationTurnRevisions.get(chatId) !== turnRevision ||
    state.sendingChats[chatId] ||
    state.runningAutomation[chatId] ||
    state.stopChats[chatId] ||
    !(bot ? state.settings?.notifyBotsOnComplete : state.settings?.notifyOnComplete)
  )
    return
  const chat = state.chats.find((c) => c.id === chatId)
  if (chat && state.settings)
    notifyTurnComplete(
      state.settings,
      chat,
      state.activeChatId === chatId && window.location.hash === '#/'
    )
}

/** Private bot turns always belong to main, even when idle. */
function isBotChat(chatId: string, state: RoxyStore): boolean {
  return (
    state.chats.some((chat) => chat.id === chatId && chat.kind === 'bot') ||
    state.bots.some((bot) => bot.chatId === chatId)
  )
}

async function enqueuePrompt(
  chatId: string,
  text: string,
  images?: ComposerImage[],
  options?: {
    sourceChatId?: string
    asBotId?: string
    recipientId?: string
    fromUser?: boolean
  }
): Promise<void> {
  // Main atomically decides starting versus waiting. An optimistic pending
  // row here invented a queue transition on EVERY idle send, and a late add
  // response could resurrect work that had already drained.
  const item = await api.queue.add(
    chatId,
    text,
    images?.map(({ dataUrl, mediaType, name }) => ({ dataUrl, mediaType, name })),
    options
  )
  useRoxyStore.setState((s) => ({
    acceptedSends: { ...s.acceptedSends, [chatId]: (s.acceptedSends[chatId] ?? 0) + 1 },
    sentMessageSignal:
      item.state === 'starting' || item.state === 'running'
        ? { ...s.sentMessageSignal, [chatId]: (s.sentMessageSignal[chatId] ?? 0) + 1 }
        : s.sentMessageSignal
  }))
  // Once accepted, reconciliation failure must never restore the draft.
  void loadTranscript(chatId)
  void api.automation.wake().catch(console.error)
}

/**
 * One publisher per streaming session. Coalescing only works if consecutive
 * deltas reach the SAME publisher, and two of the three paths (remote mirror,
 * subagent) run as event handlers that are re-entered per delta and so cannot
 * hold one in a local.
 *
 * Registering them centrally also gives `deleteChat` something to cancel: a
 * frame scheduled just before a session is removed would otherwise land after
 * the cleanup and write a live bubble back for a chat that no longer exists.
 */
const streamPublishers = new Map<string, StreamPublisher>()

function publishStream(chatId: string, parts: MessagePart[] | null): void {
  let publisher = streamPublishers.get(chatId)
  if (!publisher) {
    publisher = createStreamPublisher((parts) =>
      useRoxyStore.setState((s) => {
        const next = { ...s.streamingChats }
        if (parts === null) delete next[chatId]
        else next[chatId] = parts
        if (!subagentTurns.has(chatId) && !s.subagentPreviews[chatId])
          return { streamingChats: next }
        const subagentPreviews = { ...s.subagentPreviews }
        if (parts === null) delete subagentPreviews[chatId]
        else subagentPreviews[chatId] = taskPreview(parts)
        return { streamingChats: next, subagentPreviews }
      })
    )
    streamPublishers.set(chatId, publisher)
  }
  publisher(parts)
  // Turn over and nothing pending — drop it rather than accumulating one
  // closure per session ever streamed.
  if (parts === null) streamPublishers.delete(chatId)
}

/** Forget a session's publisher, dropping any frame it had scheduled. */
function cancelStream(chatId: string): void {
  streamPublishers.get(chatId)?.cancel()
  streamPublishers.delete(chatId)
}

function markActivity(chatId: string, startedAt = Date.now()): void {
  useRoxyStore.setState((s) => ({
    activityStartedAt: { ...s.activityStartedAt, [chatId]: startedAt }
  }))
}

function clearActivity(chatId: string): void {
  useRoxyStore.setState((s) => {
    if (s.activityStartedAt[chatId] === undefined) return s
    const activityStartedAt = { ...s.activityStartedAt }
    delete activityStartedAt[chatId]
    return { activityStartedAt }
  })
}

function isToolStart(event: LlmEvent): boolean {
  return (
    event.type === 'tool-start' ||
    (event.type === 'tool-child' && event.event.type === 'tool-start')
  )
}

/**
 * Live parts for the in-flight *phone-driven* turn per session, so the desktop
 * mirrors a remote reply token-by-token (the twin of a local send's `parts`).
 * A turn:idle frame clears the entry once the persisted reply takes over.
 */
const remoteTurns = new Map<string, PartsFold>()
/**
 * Live parts for each in-flight SUBAGENT run, keyed by its own chat id — the
 * third sibling of `parts` (local send) and `remoteTurns` (phone turn).
 *
 * Kept for every running subagent, not just the visible one: a delegate you
 * aren't watching keeps folding, so switching into its session mid-run shows the
 * whole transcript so far instead of resuming from whatever arrives next.
 */
const subagentTurns = new Map<string, PartsFold>()

/**
 * The in-flight sidebar sweep, shared by every caller until it settles.
 *
 * The sweep walks worktrees one at a time, so it can easily still be running
 * when the next trigger arrives - the 30s timer, a window focus, and an
 * alt-tab burst all call it. Without this, focusing the window three times in
 * a second starts three overlapping walks over the same repos, each spawning
 * its own git processes and racing the others' `set()` calls. Sharing the
 * promise makes every extra trigger free.
 */
let gitSweep: Promise<void> | null = null

/**
 * Fetch git (and forge) state for one status key and write it into the store.
 *
 * The single place that knows a MULTI-REPO session is polled differently, so
 * the 5s poll and the all-sessions sweep can never drift apart on it.
 *
 * The composite root of a multi-repo session is not a repository, so asking
 * `git.status` there returns `isRepo:false` and would blank the row. Instead
 * every repo is queried and folded into one synthetic `GitStatusView` stored
 * under the SAME key — which is what lets the sidebar, the strip and everything
 * else keep reading `gitStatus[key]` with no idea any of this happened.
 */
async function pollStatusInto(
  set: (fn: (s: RoxyStore) => Partial<RoxyStore>) => void,
  key: string,
  chatId: string,
  chats: Chat[],
  /** `projectRepos` from the store: which project folders are folders OF repos. */
  projectRepos: Record<string, boolean>
): Promise<void> {
  const chat = chats.find((c) => c.id === chatId)
  const owner =
    chat?.kind === 'sub' && chat.parentId ? chats.find((c) => c.id === chat.parentId) : chat

  // Asked for every session in a multi-repo PROJECT, not just one whose links
  // already exist. A workstream is materialized lazily on the first turn, so a
  // brand-new multi-repo session has no links for the whole pre-turn window -
  // and answering "not composite" for it was what left the strip with a bare
  // "branch pending" and no working sync buttons. The main process resolves
  // that case to the project's own checkouts; an empty array still means "not
  // multi-repo", so a single-repo session falls straight through.
  if (owner?.repos?.length || (owner?.workspacePath && projectRepos[owner.workspacePath])) {
    const fresh = await api.git.statusMulti(owner.id)
    const previous = useRoxyStore.getState().repoStatus[key] ?? []
    const repos = fresh.map((repo) => {
      const old = previous.find((r) => r.worktreePath === repo.worktreePath)
      if (repo.unavailable && old) return old
      return {
        ...repo,
        forge: retainForgeStatus(
          old?.forge ?? undefined,
          repo.forge,
          repo,
          old?.branch === repo.branch
        )
      }
    })
    // Empty means the session isn't composite after all (its links were
    // cleared) - leave the last known state rather than blanking the row.
    if (repos.length) {
      const agg = aggregateRepoStatus(repos)
      // The chip describes the WHOLE workstream, folded from every repo - see
      // `aggregateLifecycle`. It used to show the first repo that had a forge
      // answer and let it speak for the rest, so three-pushed-one-local read as
      // `pushed` and the repo that still needed work was invisible.
      const composite = aggregateLifecycle(
        repos.map((r) => ({
          name: r.name,
          isRepo: r.isRepo,
          lifecycle: r.forge?.lifecycle ?? null
        }))
      )
      const lead = composite
        ? (repos.find((r) => r.isRepo && r.forge?.lifecycle.phase === composite.phase)?.forge ??
          repos.find((r) => r.isRepo && r.forge)?.forge ??
          null)
        : null
      set((s) => ({
        repoStatus: { ...s.repoStatus, [key]: repos },
        gitStatus: {
          ...s.gitStatus,
          [key]: {
            // The composite directory isn't a repo, but the WORKSTREAM is
            // repo-backed, and that is what this flag gates in the UI.
            isRepo: agg.repoCount > 0,
            root: key,
            branch: agg.branch,
            dirty: agg.dirty,
            changed: agg.changed,
            ahead: agg.ahead,
            behind: agg.behind,
            hasUpstream: repos.some((r) => r.hasUpstream),
            defaultBranch: repos.find((r) => r.defaultBranch)?.defaultBranch ?? null
          }
        },
        forgeStatus:
          lead && composite
            ? {
                ...s.forgeStatus,
                [key]: {
                  ...lead,
                  lifecycle: {
                    ...lead.lifecycle,
                    ...describeCompositeLifecycle(composite, lead.lifecycle),
                    action: composite.action
                  }
                }
              }
            : s.forgeStatus
      }))
      return
    }
    // Fall through: the project scan said multi-repo but this session resolved
    // to no repos at all. The single-repo path below is the honest fallback.
  }

  // One round trip for both. `forge.status` is cheap by construction: it
  // returns local git state immediately and refreshes pull-request data in the
  // background, so putting it on the 5s poll costs no network traffic.
  const [status, freshForge] = await Promise.all([
    api.git.status(key),
    api.forge.status(key).catch(() => null)
  ])
  if (status.unavailable) return
  const previous = useRoxyStore.getState()
  const forge = retainForgeStatus(
    previous.forgeStatus[key],
    freshForge,
    status,
    previous.gitStatus[key]?.branch === status.branch
  )
  set((s) => ({
    gitStatus: { ...s.gitStatus, [key]: status },
    forgeStatus: forge
      ? { ...s.forgeStatus, [key]: forge }
      : Object.fromEntries(Object.entries(s.forgeStatus).filter(([path]) => path !== key))
  }))
}

/**
 * Record a config change as the new GLOBAL default - the template every new
 * session is stamped from.
 *
 * The session itself is written separately (`api.chats.setConfig`); this half is
 * what makes "the next session remembers what I last picked" true. Returns the
 * refreshed settings, or null when the patch touched nothing global.
 *
 * Best-effort by design: a session whose config was saved must not appear to
 * have failed because the template write did. The session row is what the
 * turn actually runs on.
 */
async function persistGlobalConfig(patch: SessionConfigPatch): Promise<AppSettings | null> {
  let latest: AppSettings | null = null
  try {
    if ('providerId' in patch && patch.providerId) {
      latest = await api.settings.setActiveProvider(patch.providerId, patch.model ?? null)
    }
    if ('agentId' in patch && patch.agentId) {
      latest = await api.settings.setActiveAgent(patch.agentId)
    }
    if ('reasoningEffort' in patch && patch.reasoningEffort) {
      latest = await api.settings.setReasoningEffort(patch.reasoningEffort)
    }
    if ('contextLimit' in patch) {
      latest = await api.settings.setContextLimit(patch.contextLimit ?? null)
    }
  } catch {
    // The session keeps its own copy either way; only the inherited default
    // for the *next* session is lost, which self-heals on the next change.
  }
  return latest
}

/**
 * Fold one phone-driven turn's streamed event (or turn boundary) into a live
 * parts list and, when that session is on screen, reflect it into `streamingChats`
 * so the desktop shows the reply token-by-token — the remote twin of a local
 * send's delta handler. A `turn:idle` clears the live parts; the persisted reply
 * (reconciled from disk by `loadTranscript` on the state bump) then takes over,
 * so there's no gap between the live bubble and the saved message.
 */
function applyRemoteDelta(payload: RemoteDelta): void {
  if (payload.kind === 'phase') return
  const { sessionId } = payload
  const reflect = (parts: MessagePart[] | null): void => {
    // An off-screen turn still needs its old live bubble removed on completion.
    // Otherwise selecting it again resurrects stale streaming parts forever.
    if (parts !== null && useRoxyStore.getState().activeChatId !== sessionId) return
    // Never clobber a local send streaming into the same chat — its own handler
    // owns `streamingChats[sessionId]` until finishTurn reconciles.
    if (useRoxyStore.getState().sendingChats[sessionId]) return
    publishStream(sessionId, parts)
  }

  if (payload.kind === 'turn') {
    if (payload.state === 'running') {
      markActivity(sessionId)
      // Open an empty live bubble (a "thinking" indicator) the moment the turn
      // starts, so the desktop isn't blank while the first token is resolved.
      remoteTurns.set(sessionId, new PartsFold())
      reflect([])
    } else {
      remoteTurns.delete(sessionId)
      clearActivity(sessionId)
      reflect(null)
    }
    return
  }

  if (isToolStart(payload.event)) markActivity(sessionId)

  // A stream event: fold it into this session's live parts through the SAME pure
  // fold the local send and the main process use, so remote mirroring can never
  // drift from — or silently drop an event type handled by — the local path.
  let turn = remoteTurns.get(sessionId)
  if (!turn) {
    turn = new PartsFold()
    remoteTurns.set(sessionId, turn)
  }
  reflect(turn.apply(payload.event))
}

/**
 * Apply a main-process session change: refetch the rows, and — when a worktree
 * just came into existence — prime the git status for its brand-new path.
 *
 * The priming is the non-obvious half. `gitStatus` is keyed by PATH, and until
 * now the session was keyed by its project folder; the worktree path has never
 * been polled, so it has no entry. `workstreamStripView` renders NOTHING without
 * a status, so a plain refetch would swap "(pending)" for an empty row that pops
 * back a few seconds later on the next poll tick — trading a stale strip for a
 * flickering one. Fetching the status for the new key first means the row goes
 * straight from pending to live, with no blank frame in between.
 */
async function applySessionsUpdated(payload: SessionsUpdated): Promise<void> {
  const store = useRoxyStore.getState()
  if (payload.reason === 'worktree' && payload.statusKey) {
    const key = payload.statusKey
    if (!store.gitStatus[key]) {
      try {
        const [status, forge] = await Promise.all([api.git.status(key), api.forge.status(key)])
        if (!status.unavailable)
          useRoxyStore.setState((s) => ({
            gitStatus: { ...s.gitStatus, [key]: status },
            forgeStatus: forge ? { ...s.forgeStatus, [key]: forge } : s.forgeStatus
          }))
      } catch {
        // Best-effort: the 5s poll picks it up. Must never block the refresh
        // below, which is what actually clears the stale "pending" label.
      }
    }
    // A new worktree is also a new row in the project's worktree list, which the
    // workstream menu reads. Cheap, and only on this rare event.
    const workspace = store.chats.find((c) => c.id === payload.sessionIds[0])?.workspacePath
    if (workspace) void store.refreshWorktrees(workspace)
  }
  await useRoxyStore.getState().refreshChats()
}

/**
 * Fold one SUBAGENT step (or run boundary) into that subagent's own live parts
 * and, when its session is on screen, reflect it into `streamingChats` — so
 * opening a delegate's chat shows it working in real time, exactly like a normal
 * session, instead of a lone prompt until the run ends.
 *
 * Deliberately keyed by the sub chat id rather than a requestId: a subagent run
 * (especially a background one) routinely outlives the request that launched it,
 * and after a window reload there is no request to key on at all.
 *
 * A `run: completed|error` frame drops the live parts; the subagent's persisted
 * assistant message — written just before that frame is sent — takes over, so
 * there's no gap between the live bubble and the saved transcript.
 */
function applySubagentDelta(payload: SubagentDelta): void {
  const { subChatId } = payload
  subagentHydrations.get(subChatId)?.push(payload)
  const reflect = (parts: MessagePart[] | null): void => {
    // Offscreen delegates still feed the parent's task card. Terminal updates
    // must clear their cached bubble too, or reopening resurrects a dead run.
    publishStream(subChatId, parts)
  }

  if (payload.kind === 'run') {
    subagentRunRevisions.set(subChatId, ++subagentRevision)
    if (payload.state === 'running') {
      markActivity(subChatId)
      // Open an empty live bubble the moment the run starts, so a viewer who is
      // already on the session gets the thinking indicator rather than a blank
      // pane while the delegate resolves its first token.
      subagentTurns.set(subChatId, new PartsFold())
      useRoxyStore.setState((s) => ({
        runningSubagents: { ...s.runningSubagents, [subChatId]: true }
      }))
      reflect([])
      void useRoxyStore.getState().refreshChats()
      return
    }
    if (payload.message) rememberMessage(payload.message)
    subagentTurns.delete(subChatId)
    clearActivity(subChatId)
    useRoxyStore.setState((s) => {
      const runningSubagents = { ...s.runningSubagents }
      delete runningSubagents[subChatId]
      return { runningSubagents }
    })
    reflect(null)
    void loadTranscript(subChatId)
    void useRoxyStore.getState().refreshChats()
    return
  }

  if (payload.event.type === 'tool-start') markActivity(subChatId)

  // A stream event: fold it through the SAME pure fold the main process and every
  // other live path use, so a subagent's view can never drift from — or silently
  // drop an event type handled by — the parent's `task` card.
  let turn = subagentTurns.get(subChatId)
  if (!turn) {
    turn = new PartsFold()
    subagentTurns.set(subChatId, turn)
  }
  reflect(turn.apply(payload.event))

  // A subagent's `change_session_metadata` writes to its OWN session (the tool
  // runs with the sub chat id), so its title, description, and task checklist all
  // live on that row. Reload the chat list when one lands, or the header strip
  // and the sidebar entry would sit stale until the run ends — and watching a
  // delegate tick off its own checklist is most of the point of opening it.
  const event = payload.event
  if (event.type === 'tool-end' && event.ok) {
    const card = turn.parts.find((p) => p.type === 'tool' && p.callId === event.callId)
    if (card?.type === 'tool' && card.tool === 'change_session_metadata') {
      void useRoxyStore.getState().refreshChats()
    }
  }
}

/**
 * Catch up a subagent session opened mid-run: pull the parts main has folded so
 * far and seed the local fold with them, so the live bubble starts complete and
 * subsequent deltas append rather than replacing a half-empty transcript.
 *
 * Seeding (not assigning) matters — the fold rebuilds its call-id index from the
 * snapshot, so an inherited running tool card still flips to done when its
 * `tool-end` arrives instead of spinning forever.
 */
async function hydrateSubagent(subChatId: string): Promise<void> {
  if (subagentHydrations.has(subChatId)) return
  const deltas: SubagentDelta[] = []
  subagentHydrations.set(subChatId, deltas)
  const snapshot = await api.subagents.snapshot(subChatId).catch(() => undefined)
  if (snapshot === null && deltas.length === 0) {
    // Load the durable reply before removing its stale live copy. Failed IPC is
    // not an idle observation, and a racing new run must retain ownership.
    await loadTranscript(subChatId)
    if (deltas.length === 0) {
      subagentTurns.delete(subChatId)
      clearActivity(subChatId)
      useRoxyStore.setState((s) => {
        const runningSubagents = { ...s.runningSubagents }
        delete runningSubagents[subChatId]
        return { runningSubagents }
      })
      publishStream(subChatId, null)
    }
  }
  subagentHydrations.delete(subChatId)
  if (!snapshot) return
  const fold = restorePartsSnapshot(snapshot, deltas)
  if (!fold) return
  subagentTurns.set(subChatId, fold)
  useRoxyStore.setState((s) => ({
    runningSubagents: { ...s.runningSubagents, [subChatId]: true },
    activityStartedAt: {
      ...s.activityStartedAt,
      [subChatId]: Math.max(s.activityStartedAt[subChatId] ?? 0, snapshot.activityStartedAt)
    }
  }))
  publishStream(subChatId, fold.parts)
}

/**
 * The shared body of `pullBranch` and `resetBranch`.
 *
 * Both carry the same two guards, and they are the reason this is worth
 * writing once:
 *
 *  1. NEVER while a turn is running. Both operations rewrite files under the
 *     agent's feet - it may be mid-edit, holding a file it read three tool
 *     calls ago, with a dev server watching the tree. The failure is silent and
 *     the resulting diff is nonsense, so this refuses outright rather than
 *     racing. Waiting for the turn to end is a few seconds; untangling a
 *     half-reset worktree is not.
 *  2. Sub-sessions act on their PARENT's workstream, because that is the tree
 *     they actually run in. Resolving the owner here means a subagent's panel
 *     can't quietly sync a different checkout than the one it displays.
 */
async function syncBranch(
  get: () => RoxyStore,
  chatId: string,
  mode: 'pull' | 'reset'
): Promise<SyncOutcome> {
  const owner = syncOwner(get, chatId)
  if ('error' in owner) return { ok: false, error: owner.error }

  const key = owner.chat.worktreePath ?? owner.chat.workspacePath
  if (!key) return { ok: false, error: 'No workspace for this session.' }

  const r = mode === 'pull' ? await api.forge.pull(key) : await api.forge.reset(key)
  // Refresh on FAILURE too: a fetch happened either way, so the behind count on
  // screen is now stale even when the merge was refused. Leaving "3 behind"
  // under an error message that says the update didn't happen is confusing in
  // exactly the moment the user needs to trust the number.
  await get().refreshGitStatus(owner.chat.id)
  return r
}

/**
 * Resolve which session a sync acts on, and refuse if it can't run right now.
 *
 * Split out of `syncBranch` so the multi-repo path enforces the SAME two
 * guards. They are the interesting part of both functions, and a second copy
 * that forgot the mid-turn check would reset a tree an agent is editing.
 */
function syncOwner(get: () => RoxyStore, chatId: string): { chat: Chat } | { error: string } {
  const state = get()
  const chat = state.chats.find((c) => c.id === chatId)
  const owner =
    chat?.kind === 'sub' && chat.parentId
      ? (state.chats.find((c) => c.id === chat.parentId) ?? chat)
      : chat
  if (!owner) return { error: 'No workspace for this session.' }

  const busy =
    !!state.sendingChats[owner.id] || remoteTurns.has(owner.id) || subagentTurns.has(owner.id)
  if (busy) return { error: 'This session is mid-turn - stop it or let it finish first.' }
  return { chat: owner }
}

/**
 * The multi-repo counterpart of `syncBranch`.
 *
 * Kept separate rather than folded in behind a branch because the RESULT shapes
 * differ in kind: one repo answers with a single ok/error, N repos answer with
 * a mix that the UI has to enumerate. Collapsing them would mean inventing a
 * single `ok` for "two updated, one failed", which is the exact lie this
 * feature exists to avoid.
 */
async function syncAllRepos(
  get: () => RoxyStore,
  chatId: string,
  mode: 'pull' | 'reset' | 'push'
): Promise<MultiSyncOutcome> {
  const owner = syncOwner(get, chatId)
  if ('error' in owner) return { repos: [], error: owner.error }

  const call =
    mode === 'pull'
      ? api.forge.pullMulti
      : mode === 'reset'
        ? api.forge.resetMulti
        : api.forge.pushMulti
  const r = await call(owner.chat.id)
  await get().refreshGitStatus(owner.chat.id)
  return r
}

export const useRoxyStore = create<RoxyStore>((set, get) => ({
  ready: false,
  settings: null,
  // Assumed on until the main process answers, matching the shipped default;
  // the toggle would otherwise flicker off on every Settings open.
  telemetryEnabled: true,
  providers: [],
  copilotNeedsReauthentication: {},
  modelCatalog: {},
  modelsTried: {},
  modelErrors: {},
  modelsLoading: {},
  recentModels: {},
  hiddenModels: new Set<string>(),
  chats: [],
  activeChatId: null,
  composerDrafts: {},
  messages: [],
  optimisticMessages: {},
  sentMessageSignal: {},
  acceptedSends: {},
  messagesChatId: null,
  messagesError: false,
  sendingChats: {},
  streamingChats: {},
  activityStartedAt: {},
  activeAgentId: DEFAULT_AGENT_ID,
  projectInstructions: {},
  projectOrder: [],
  bots: [],
  botSettings: null,
  setBotSettings: (botId, confirmDelete = false) => {
    const bot = get().bots.find((entry) => entry.id === botId)
    if (!bot) {
      set({ botSettings: null })
      return
    }
    // selectChat switches synchronously and clears the pane before loading history.
    if (get().activeChatId !== bot.chatId) void get().selectChat(bot.chatId)
    set({ botSettings: { botId: bot.id, confirmDelete } })
  },
  runningAutomation: {},
  startingAutomation: {},
  automationSpeakers: {},
  composerFocusChatId: null,
  queue: [],
  optimisticQueue: {},
  stopChats: {},
  compactingChats: {},
  runningSubagents: {},
  subagentPreviews: {},
  remote: { phase: 'idle', guests: 0, rev: 0 },
  mcpTunnel: null,
  services: [],
  gitAvailable: null,
  ...loadRepoStatusCache(),
  projectRepos: {},
  worktrees: {},
  gitBranches: {},
  usageStats: null,

  bootstrap: async () => {
    const [settings, providers, chats, bots, projectOrder, telemetryEnabled] = await Promise.all([
      api.settings.getAll(),
      api.providers.listConnected(),
      api.chats.list(),
      api.bots.list(),
      api.projects.listOrder(),
      api.settings.getTelemetry()
    ])
    // A factory reset truncates these tables and re-bootstraps, so the load
    // guards have to fall with them or the picker keeps filtering on a
    // deny-list the database no longer has.
    hiddenModelsLoaded = false
    // Before `ready` flips: the splash is still up, so switching the catalog
    // here means the first painted frame is already in the right language
    // rather than flashing English and re-rendering.
    await applyLanguage(settings.language)
    modelCatalogInflight.clear()
    set({
      settings,
      providers,
      chats,
      bots,
      projectOrder,
      telemetryEnabled,
      modelCatalog: {},
      modelsTried: {},
      modelErrors: {},
      modelsLoading: {},
      copilotNeedsReauthentication: {},
      recentModels: {},
      hiddenModels: new Set(),
      composerDrafts: pruneComposerDrafts(get().composerDrafts, chats),
      ready: true
    })
    // Warm the usage/cost dashboard for the titlebar pill (best-effort, async).
    void get().refreshUsage()

    if (!notifyActivatedSubscribed) {
      notifyActivatedSubscribed = true
      const activate = async (chatId: string): Promise<void> => {
        if (!get().settings?.onboardingCompleted) return
        // The session may have been deleted between the toast and the click, and
        // selectChat on a missing id would blank the view for no reason.
        if (!get().chats.some((c) => c.id === chatId)) await get().refreshChats()
        if (!get().chats.some((c) => c.id === chatId)) return
        await get().selectChat(chatId)
        if (window.location.hash !== '#/') window.location.hash = '#/'
      }
      api.notifications.onActivated((chatId) => {
        void activate(chatId).catch((error) => console.warn('Failed to open notification:', error))
      })
      // Install the live listener first, then resolve the reopening click before
      // bootstrap's first-session fallback can select a different chat.
      try {
        const pendingChatId = await api.notifications.takePendingActivation()
        if (pendingChatId) await activate(pendingChatId)
      } catch (error) {
        console.warn('Failed to restore notification activation:', error)
      }
    }

    if (!botsSubscribed) {
      botsSubscribed = true
      api.bots.onChanged(() => {
        void get().refreshBots()
        void get().refreshChats()
      })
    }
    if (!automationSubscribed) {
      automationSubscribed = true
      api.automation.onDelta((payload) => applyAutomationDelta(payload))
      api.automation.onChanged((chatId) => void loadTranscript(chatId))
      void get().refreshLiveState()
    }

    if (!llmDeltaSubscribed) {
      llmDeltaSubscribed = true
      api.llm.onDelta(({ requestId, event }) => deltaHandlers.get(requestId)?.(event))
    }

    // Session rows the MAIN process changed on its own. The big one is lazy
    // worktree materialization: a session's worktree, branch and dev port are
    // all written by main on the first turn, so without this push the strip
    // below the composer keeps insisting "(pending) / branch pending" for the
    // whole turn — minutes of the UI contradicting what is already on disk.
    if (!chatsUpdatedSubscribed) {
      chatsUpdatedSubscribed = true
      api.chats.onUpdated((payload) => void applySessionsUpdated(payload))
    }

    // A child session keeps its own live stream so opening it mid-run or after
    // a window reload can recover its full transcript.
    if (!subagentDeltaSubscribed) {
      subagentDeltaSubscribed = true
      api.subagents.onDelta((payload) => applySubagentDelta(payload))
      const revision = subagentRevision
      // A window that just (re)loaded missed every `run: running` frame, so
      // restore the in-flight set from main — otherwise a delegate that is very
      // much still working shows no spinner anywhere until it happens to emit.
      void api.subagents
        .listRunning()
        .then((running) => {
          if (running.length === 0) return
          set((s) => {
            const runningSubagents = { ...s.runningSubagents }
            const activityStartedAt = { ...s.activityStartedAt }
            for (const r of running) {
              if ((subagentRunRevisions.get(r.subChatId) ?? 0) > revision) continue
              runningSubagents[r.subChatId] = true
              activityStartedAt[r.subChatId] = Math.max(
                activityStartedAt[r.subChatId] ?? 0,
                r.activityStartedAt
              )
            }
            return { runningSubagents, activityStartedAt }
          })
          for (const run of running) {
            if ((subagentRunRevisions.get(run.subChatId) ?? 0) <= revision)
              void hydrateSubagent(run.subChatId)
          }
          void get().refreshChats()
        })
        .catch(() => {
          // best-effort — a failed restore costs a spinner, never correctness
        })
    }

    // Remote Workspace: keep the sharing badge live and mirror remote activity.
    // The main process bumps RemoteState.rev whenever the shared session's
    // transcript changes (a phone prompt or reply landed), so we reload that
    // chat on-screen — the "one source of truth" desktop mirror.
    if (!remoteStateSubscribed) {
      remoteStateSubscribed = true
      api.remote.onState((state) => {
        const prevRev = get().remote.rev
        set({ remote: state })
        const shared = state.sessionId
        // Only mirror when the shared chat is on screen and it actually changed.
        if (!shared || shared !== get().activeChatId || state.rev === prevRev) return
        // The queue may have changed from the phone (a prompt was queued, removed,
        // or drained) — keep the desktop's queue view in sync with the shared one.
        void loadTranscript(shared)
      })
      // A share may already be live from before this window (re)loaded.
      void get().refreshRemote()
    }

    // Remote Workspace live stream: a phone-driven turn's tokens arrive here so
    // the desktop mirrors the reply as it streams (not just on turn end). Kept
    // separate from the state subscription because it fires far more often (once
    // per token) and folds into `streamingChats` rather than reloading from disk.
    if (!remoteDeltaSubscribed) {
      remoteDeltaSubscribed = true
      api.remote.onDelta((payload) => applyRemoteDelta(payload))
    }

    const firstSession = chats.find((c) => c.kind === 'main') ?? chats.find((c) => c.kind === 'bot')
    if (!get().activeChatId && firstSession) {
      await get().selectChat(firstSession.id)
    }
  },

  refreshLiveState: () => {
    if (automationRefresh) return automationRefresh
    const deltas: AutomationDelta[] = []
    automationSnapshotEvents = deltas
    const known = Object.keys(get().runningAutomation)
    automationRefresh = (async () => {
      await api.automation
        .snapshot()
        .then(async (running) => {
          for (const run of running) {
            const sessionDeltas = deltas.filter((delta) => delta.sessionId === run.sessionId)
            const fold = restorePartsSnapshot(
              run,
              sessionDeltas.filter((delta) => delta.kind !== 'phase')
            )
            if (!fold) continue
            const phase = sessionDeltas
              .filter((delta) => delta.kind === 'phase' && delta.sequence > run.sequence)
              .at(-1)
            automationEnded.delete(run.sessionId)
            set((s) => ({
              runningAutomation: { ...s.runningAutomation, [run.sessionId]: true },
              startingAutomation: {
                ...s.startingAutomation,
                [run.sessionId]: (phase?.kind === 'phase' ? phase.phase : run.phase) === 'starting'
              },
              activityStartedAt: {
                ...s.activityStartedAt,
                [run.sessionId]: Math.max(
                  s.activityStartedAt[run.sessionId] ?? 0,
                  run.activityStartedAt
                )
              },
              automationSpeakers: {
                ...s.automationSpeakers,
                [run.sessionId]: { botId: run.botId, botUsername: run.botUsername }
              }
            }))
            remoteTurns.set(run.sessionId, fold)
            if (get().activeChatId === run.sessionId && !get().sendingChats[run.sessionId])
              publishStream(run.sessionId, fold.parts)
          }
          for (const id of known) {
            if (
              running.some((run) => run.sessionId === id) ||
              deltas.some((delta) => delta.sessionId === id)
            )
              continue
            await loadTranscript(id)
            if (deltas.some((delta) => delta.sessionId === id)) continue
            automationEnded.add(id)
            remoteTurns.delete(id)
            set((s) => {
              const runningAutomation = { ...s.runningAutomation }
              const startingAutomation = { ...s.startingAutomation }
              const automationSpeakers = { ...s.automationSpeakers }
              delete runningAutomation[id]
              delete startingAutomation[id]
              delete automationSpeakers[id]
              return { runningAutomation, startingAutomation, automationSpeakers }
            })
            if (!get().sendingChats[id] && !get().runningSubagents[id]) {
              clearActivity(id)
              publishStream(id, null)
            }
          }
        })
        .catch(() => {})
      const active = get().activeChatId
      if (active && get().chats.find((chat) => chat.id === active)?.kind === 'sub')
        await hydrateSubagent(active)
    })().finally(() => {
      automationSnapshotEvents = null
      automationRefresh = null
    })
    return automationRefresh
  },

  refreshChats: async () => {
    // Project order can change when a session is created or deleted, so
    // pull it in the same round trip — one set, so the sidebar re-renders once.
    const [chats, projectOrder] = await Promise.all([api.chats.list(), api.projects.listOrder()])
    set((state) => ({
      chats,
      projectOrder,
      composerDrafts: pruneComposerDrafts(state.composerDrafts, chats)
    }))
  },

  refreshBots: async () => {
    set({ bots: await api.bots.list() })
  },

  reorderBots: async (ids) => {
    const ordered = [...new Set(ids)]
    const selected = new Set(ordered)
    set((s) => {
      const byId = new Map(s.bots.map((bot) => [bot.id, bot]))
      return {
        bots: [
          ...ordered.map((id) => byId.get(id)).filter((bot): bot is Bot => !!bot),
          ...s.bots.filter((bot) => !selected.has(bot.id))
        ]
      }
    })
    try {
      await api.bots.reorder(ordered)
    } finally {
      await get().refreshBots()
    }
  },

  refreshQueue: async () => {
    const chatId = get().activeChatId
    const revision = chatId ? (queueLoads.get(chatId) ?? 0) + 1 : 0
    if (chatId) queueLoads.set(chatId, revision)
    const acknowledged = new Set(
      (chatId ? get().optimisticQueue[chatId] : undefined)
        ?.filter((item) => !item.id.startsWith('optimistic:'))
        .map((item) => item.id)
    )
    const queue = chatId ? await api.queue.list(chatId) : []
    if (chatId && get().activeChatId === chatId && queueLoads.get(chatId) === revision) {
      set((s) => {
        const optimisticQueue = { ...s.optimisticQueue }
        optimisticQueue[chatId] = (optimisticQueue[chatId] ?? []).filter(
          (item) => !queue.some((saved) => saved.id === item.id) && !acknowledged.has(item.id)
        )
        if (!optimisticQueue[chatId].length) delete optimisticQueue[chatId]
        return { queue, optimisticQueue }
      })
    }
  },

  createBot: async (username, instructions) => {
    const bot = await api.bots.create(username)
    if (instructions?.trim()) await api.bots.update(bot.id, { instructions })
    await get().refreshBots()
    await get().refreshChats()
    // A new bot is configured by talking to it, so the one thing to do next is
    // type. Without this the click landed on an empty chat with no caret in it.
    //
    // Asked for WITH the selection, not after it finishes loading: the caret
    // belongs in the composer the moment the chat appears, and a request that
    // outlives the navigation steals focus from wherever the user went next
    // (selectChat drops it for exactly that reason).
    set({ composerFocusChatId: bot.chatId })
    await get().selectChat(bot.chatId)
    return bot
  },

  removeBot: async (id) => {
    const bot = get().bots.find((b) => b.id === id)
    await api.bots.remove(id)
    await get().refreshBots()
    await get().refreshChats()
    if (bot) {
      remoteTurns.delete(bot.chatId)
      cancelStream(bot.chatId)
      set((s) => {
        const runningAutomation = { ...s.runningAutomation }
        const streamingChats = { ...s.streamingChats }
        const activityStartedAt = { ...s.activityStartedAt }
        delete runningAutomation[bot.chatId]
        delete streamingChats[bot.chatId]
        delete activityStartedAt[bot.chatId]
        const automationSpeakers = { ...s.automationSpeakers }
        delete automationSpeakers[bot.chatId]
        const composerDrafts = { ...s.composerDrafts }
        delete composerDrafts[bot.chatId]
        return {
          runningAutomation,
          streamingChats,
          activityStartedAt,
          automationSpeakers,
          composerDrafts
        }
      })
      if (get().activeChatId === bot.chatId) get().clearActive()
    }
  },

  refreshProviders: async () => {
    const [providers, settings] = await Promise.all([
      api.providers.listConnected(),
      api.settings.getAll()
    ])
    // A reconnect can keep the same provider id while changing the account.
    // Invalidate pending responses too, so an old account cannot refill the UI.
    const invalidated = new Set([
      ...get().providers.map((p) => p.id),
      ...providers.map((p) => p.id)
    ])
    invalidated.forEach((id) => modelCatalogInflight.delete(id))
    set((s) => {
      const modelCatalog = { ...s.modelCatalog }
      const modelsTried = { ...s.modelsTried }
      const modelErrors = { ...s.modelErrors }
      const modelsLoading = { ...s.modelsLoading }
      invalidated.forEach((id) => {
        delete modelCatalog[id]
        delete modelsTried[id]
        delete modelErrors[id]
        delete modelsLoading[id]
      })
      return {
        providers,
        settings,
        modelCatalog,
        modelsTried,
        modelErrors,
        modelsLoading,
        copilotNeedsReauthentication: {}
      }
    })
    await Promise.all(
      providers.filter((p) => p.seedId === 'github-copilot').map((p) => get().ensureModels(p.id))
    )
  },

  reorderProviders: async (ids) => {
    const ordered = new Set(ids)
    set((s) => {
      const byId = new Map(s.providers.map((p) => [p.id, p]))
      const reordered = ids.map((id) => byId.get(id)).filter((p): p is ConnectedProvider => !!p)
      const rest = s.providers.filter((p) => !ordered.has(p.id))
      return { providers: [...reordered, ...rest] }
    })
    await api.providers.reorder(ids)
    await get().refreshProviders()
  },

  startRemote: async () => {
    const sessionId = get().activeChatId
    if (!sessionId) return
    const cur = get().remote
    // Don't double-mint: a start is already in flight, or the workspace is already
    // shared (the phone can roam every session through the one live room, so we
    // never re-mint just because it moved to a different session than the active one).
    if (cur.phase === 'starting') return
    if (cur.phase === 'live' || cur.phase === 'offline') return
    // Clean 'starting' — never surface a previous share's stale url/pin/guests.
    set((s) => ({ remote: { phase: 'starting', sessionId, guests: 0, rev: s.remote.rev } }))
    try {
      set({ remote: await api.remote.start({ sessionId }) })
    } catch (err) {
      set((s) => ({
        remote: {
          ...s.remote,
          phase: 'error',
          error: err instanceof Error ? err.message : 'Failed to start sharing.'
        }
      }))
    }
  },

  stopRemote: async () => {
    set({ remote: await api.remote.stop() })
  },

  refreshServices: async (sessionId) => {
    if (!sessionId) {
      set({ services: [] })
      return
    }
    try {
      const services = await api.services.list(sessionId)
      // Guard against a stale response landing after the user switched away.
      if (get().activeChatId === sessionId) set({ services })
    } catch {
      // Best-effort — keep the last known list.
    }
  },

  refreshGitStatus: async (chatId) => {
    const chat = get().chats.find((c) => c.id === chatId)
    if (!chat) return
    // Sub-sessions inherit their parent's workstream — never poll them separately.
    if (chat.kind === 'sub') return
    const key = chat.worktreePath ?? chat.workspacePath
    if (!key) return
    // Probe for git once per app run; a machine without it hides the UI entirely.
    if (get().gitAvailable === null) {
      try {
        set({ gitAvailable: await api.git.available() })
      } catch {
        set({ gitAvailable: false })
      }
    }
    if (!get().gitAvailable) return
    // Probe the project's shape before the first poll. `pollStatusInto` needs it
    // to know a session belongs to a folder OF repos, and a session whose
    // workstream is still pending has no links to say so on its own - without
    // this the very first poll takes the single-repo path and the strip shows a
    // bare "branch pending" until something else happens to probe. Cached after
    // the first call, so this is one filesystem scan per project per app run.
    const chatNow = get().chats.find((c) => c.id === chatId)
    if (chatNow?.workspacePath) await get().ensureProjectRepos(chatNow.workspacePath)
    try {
      await pollStatusInto(set, key, chatId, get().chats, get().projectRepos)
    } catch {
      // Best-effort: a transient git failure leaves the last known state.
    }
  },

  ensureProjectRepos: async (workspacePath) => {
    // Probed once per project: the answer is a filesystem scan, and this is
    // read on every strip render.
    if (!workspacePath) return
    if (workspacePath in get().projectRepos) return
    if (!get().gitAvailable) return
    try {
      const r = await api.git.projectRepos(workspacePath)
      set((s) => ({ projectRepos: { ...s.projectRepos, [workspacePath]: r.layout === 'multi' } }))
    } catch {
      // Leave it unprobed rather than caching a false: a transient failure must
      // not permanently hide the strip for this project.
    }
  },

  refreshAllGitStatus: async () => {
    // Coalesce: a re-entrant call rides the walk already in progress instead of
    // starting a second one over the same repos.
    if (gitSweep) return gitSweep
    gitSweep = (async () => {
      // Probe once, exactly as refreshGitStatus does - on a cold start this runs
      // before anything has touched git, and `null` must not be read as `false`.
      if (get().gitAvailable === null) {
        try {
          set({ gitAvailable: await api.git.available() })
        } catch {
          set({ gitAvailable: false })
        }
      }
      if (!get().gitAvailable) return

      // One entry per distinct cwd, remembering the session it came from:
      // a composite key can only be resolved through its session's `repos`
      // links, since the composite root is not itself a repository.
      const keys = new Map<string, string>()
      for (const c of get().chats) {
        const key = statusKeyForSession(c)
        if (key && !keys.has(key)) keys.set(key, c.id)
      }
      if (!keys.size) return

      // Sequential, not Promise.all: git serializes per repo in the main process
      // anyway, and firing N spawns at once on a machine with a dozen sessions is
      // a visible stall on the very interaction (opening the app) this is meant
      // to be invisible during.
      // Same probe as `refreshGitStatus`, once per distinct project rather than
      // per session: the sweep is what keeps the SIDEBAR current, and without
      // this every multi-repo row there would fold to the single-repo path.
      for (const workspace of new Set(
        get()
          .chats.map((c) => c.workspacePath)
          .filter((p): p is string => !!p)
      )) {
        await get().ensureProjectRepos(workspace)
      }

      for (const [key, chatId] of keys) {
        try {
          await pollStatusInto(set, key, chatId, get().chats, get().projectRepos)
        } catch {
          // Best-effort per session: a deleted worktree must not stop the sweep
          // and leave every row below it blank.
        }
      }
    })()
    try {
      await gitSweep
    } finally {
      gitSweep = null
    }
  },

  pushBranch: async (chatId) => {
    const chat = get().chats.find((c) => c.id === chatId)
    const key = chat?.worktreePath ?? chat?.workspacePath
    if (!key) return { ok: false, error: 'No workspace for this session.' }
    const r = await api.forge.push(key)
    // Refresh immediately so the chip moves off "local" the moment the push
    // lands, rather than on the next tick.
    if (r.ok) await get().refreshGitStatus(chatId)
    return r
  },

  pullBranch: (chatId) => syncBranch(get, chatId, 'pull'),
  resetBranch: (chatId) => syncBranch(get, chatId, 'reset'),

  pullAllRepos: (chatId) => syncAllRepos(get, chatId, 'pull'),
  resetAllRepos: (chatId) => syncAllRepos(get, chatId, 'reset'),
  pushAllRepos: (chatId) => syncAllRepos(get, chatId, 'push'),

  refreshWorktrees: async (workspacePath) => {
    if (!workspacePath || !get().gitAvailable) return
    try {
      const [worktrees, branches] = await Promise.all([
        api.git.worktrees(workspacePath),
        api.git.branches(workspacePath)
      ])
      set((s) => ({
        worktrees: { ...s.worktrees, [workspacePath]: worktrees },
        gitBranches: { ...s.gitBranches, [workspacePath]: branches }
      }))
    } catch {
      // Menu just shows what it already had.
    }
  },

  newWorkstream: async ({ workspacePath, mode, branch }) => {
    // The worktree itself is created lazily on the session's first turn (so an
    // abandoned composer leaves nothing on disk) — here we only record the intent.
    const taken = get()
      .chats.filter((c) => c.kind === 'main' && c.workspacePath === workspacePath)
      .map((c) => c.title)
    const chat = await api.chats.create({
      title: branch?.trim() || uniqueSlug(taken),
      workspacePath,
      worktree: { mode, branch }
    })
    await get().refreshChats()
    await get().selectChat(chat.id)
  },

  refreshRemote: async () => {
    try {
      set({ remote: await api.remote.status() })
    } catch {
      // Status is best-effort — keep the current state if main isn't ready.
    }
  },

  sessionConfig: () => {
    const { chats, activeChatId, settings } = get()
    return resolveSessionConfig(
      chats.find((c) => c.id === activeChatId),
      settings
    )
  },

  setSessionConfig: async (patch) => {
    const chatId = get().activeChatId
    // Optimistic: the picker closes on click, so the trigger must already show
    // the new value - a round-trip of visible lag reads as a dropped click.
    // `undefined` is stripped so a partial patch can't blank a field the caller
    // never named (the DB layer keys off `in`; null explicitly means "clear").
    const applied = Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== undefined)
    ) as SessionConfigPatch
    if (chatId) {
      set((s) => ({
        chats: s.chats.map((c) => (c.id === chatId ? { ...c, ...applied } : c))
      }))
    }
    // Persist to the session, and remember it globally for the next new one.
    const [chat, settings] = await Promise.all([
      chatId ? api.chats.setConfig(chatId, patch) : Promise.resolve(null),
      persistGlobalConfig(patch)
    ])
    set((s) => ({
      ...(settings ? { settings } : {}),
      ...(chat ? { chats: s.chats.map((c) => (c.id === chat.id ? chat : c)) } : {})
    }))
  },

  selectModel: async (providerId, model) => {
    // Provider + model always move together (see resolveSessionConfig).
    await get().setSessionConfig({ providerId, model })
    const recent = await api.models.recent(providerId)
    set((s) => ({ recentModels: { ...s.recentModels, [providerId]: recent } }))
  },

  ensureModels: async (providerId) => {
    const provider = get().providers.find((p) => p.id === providerId)
    if (!provider) return
    const accountAware = provider.seedId === 'github-copilot'
    const existing = get().modelCatalog[providerId]
    // Main owns Copilot's short TTL. Never keep its first success forever here.
    if (!accountAware && existing && existing.length > 0) return
    // Share one round trip between every caller that asks in the same tick.
    const pending = modelCatalogInflight.get(providerId)
    if (pending) return pending
    const load = Promise.resolve().then(async () => {
      try {
        const result = await api.models.list(providerId)
        const needsReauthentication = accountAware
          ? await api.copilot.needsReauthentication(providerId)
          : false
        if (modelCatalogInflight.get(providerId) !== load) return
        // Empty catalogs revoke old entries but remain retryable. Errors contain
        // only fixed codes, never the provider's exception or credentials.
        set((s) => ({
          modelCatalog: { ...s.modelCatalog, [providerId]: result.models },
          modelErrors: { ...s.modelErrors, [providerId]: result.error },
          ...(accountAware
            ? {
                copilotNeedsReauthentication: {
                  ...s.copilotNeedsReauthentication,
                  [providerId]: needsReauthentication
                }
              }
            : {})
        }))
      } catch {
        if (modelCatalogInflight.get(providerId) === load) {
          set((s) => ({
            modelCatalog: { ...s.modelCatalog, [providerId]: [] },
            modelErrors: { ...s.modelErrors, [providerId]: 'unavailable' }
          }))
        }
      } finally {
        // Mark the attempt either way, so the picker can stop showing a
        // provider as "loading" once it has actually been asked.
        if (modelCatalogInflight.get(providerId) === load) {
          modelCatalogInflight.delete(providerId)
          set((s) => ({
            modelsTried: { ...s.modelsTried, [providerId]: true },
            modelsLoading: { ...s.modelsLoading, [providerId]: false }
          }))
        }
      }
    })
    modelCatalogInflight.set(providerId, load)
    set((s) => ({
      modelErrors: { ...s.modelErrors, [providerId]: undefined },
      modelsLoading: { ...s.modelsLoading, [providerId]: true }
    }))
    return load
  },

  ensureRecentModels: async (providerId) => {
    if (get().recentModels[providerId]) return
    const recent = await api.models.recent(providerId)
    set((s) => ({ recentModels: { ...s.recentModels, [providerId]: recent } }))
  },

  ensureHiddenModels: async () => {
    if (hiddenModelsLoaded) return
    hiddenModelsLoaded = true
    const hidden = await api.models.hidden()
    set({ hiddenModels: new Set(hidden.map((h) => `${h.providerId}:${h.model}`)) })
  },

  setModelHidden: async (providerId, model, hidden) => {
    const key = `${providerId}:${model}`
    set((s) => {
      const next = new Set(s.hiddenModels)
      if (hidden) next.add(key)
      else next.delete(key)
      return { hiddenModels: next }
    })
    await api.models.setHidden(providerId, model, hidden)
  },

  setProviderHiddenModels: async (providerId, models) => {
    const hiding = new Set(models)
    set((s) => {
      // Replaces this provider's set only; other providers' keys survive.
      const next = new Set<string>()
      for (const key of s.hiddenModels) if (!key.startsWith(`${providerId}:`)) next.add(key)
      for (const model of hiding) next.add(`${providerId}:${model}`)
      return { hiddenModels: next }
    })
    await api.models.setProviderHidden(providerId, models)
  },

  setReasoningEffort: async (level) => {
    await get().setSessionConfig({ reasoningEffort: level })
  },

  setContextLimit: async (limit) => {
    await get().setSessionConfig({ contextLimit: limit })
  },

  setAutoWorkstream: async (enabled) => {
    const settings = await api.settings.setAutoWorkstream(enabled)
    set({ settings })
  },

  setFreshWorkstream: async (enabled) => {
    const settings = await api.settings.setFreshWorkstream(enabled)
    set({ settings })
  },

  setWorktreeSetupCommand: async (command) => {
    const settings = await api.settings.setWorktreeSetupCommand(command)
    set({ settings })
  },

  setTelemetryEnabled: async (enabled) => {
    // Optimistic: the toggle should move the instant it's pressed, and the main
    // process returns the state it actually settled on, which then wins.
    set({ telemetryEnabled: enabled })
    const next = await api.settings.setTelemetry(enabled)
    set({ telemetryEnabled: next })
  },

  setLanguage: async (language) => {
    // Apply FIRST, persist second. The click already told us what the user
    // wants; making the UI wait on a database round trip just makes the picker
    // feel broken. A failed write is a stale row, not a stuck interface.
    await applyLanguage(language)
    const settings = await api.settings.setLanguage(language)
    set({ settings })
  },

  setBranchPrefix: async (prefix) => {
    const settings = await api.settings.setBranchPrefix(prefix)
    set({ settings })
  },

  setWorktreeRoot: async (dir) => {
    const result = await api.settings.setWorktreeRoot(dir)
    if (result.ok) set({ settings: result.settings })
    return result
  },

  setMotion: async (preference) => {
    const previous = motionSnapshot().preference
    applyMotion(preference)
    try {
      const settings = await api.settings.setMotion(preference)
      applyMotion(settings.motion)
      set((s) => ({ settings: s.settings ? { ...s.settings, motion: settings.motion } : settings }))
    } catch (error) {
      applyMotion(previous)
      throw error
    }
  },

  setNarreteEnabled: async (enabled) => {
    set({ settings: await api.settings.setNarreteEnabled(enabled) })
  },
  setNotifyOnComplete: async (enabled) => {
    set({ settings: await api.settings.setNotifyOnComplete(enabled) })
  },
  setNotifyBotsOnComplete: async (enabled) => {
    set({ settings: await api.settings.setNotifyBotsOnComplete(enabled) })
  },
  setBotNotificationIcon: async (enabled) => {
    set({ settings: await api.settings.setBotNotificationIcon(enabled) })
  },

  selectChat: async (id) => {
    // Per-chat send state survives switching — just swap which chat is shown.
    // Clear messages/queue first so the previous chat's content never flashes.
    //
    // The mode comes from the session being opened, NOT a reset to 'build':
    // config is per-session, so a session left in Plan mode is still in Plan
    // mode when you come back to it. The model/effort/context pickers read the
    // chat row directly via `resolveSessionConfig`, so they need no mirror here.
    const chat = get().chats.find((c) => c.id === id)
    set((s) => ({
      activeChatId: id,
      botSettings: null,
      // A pending "focus the composer" belongs to the chat that asked for it.
      // Going somewhere else cancels it, so it cannot fire later and pull the
      // caret out of whatever the user is typing in by then.
      composerFocusChatId: s.composerFocusChatId === id ? id : null,
      messages: [],
      // `null` = loading. Without this the pane cannot tell a session that is
      // still fetching from one with no messages, and shows the empty state for
      // both — a blank flash on every switch.
      messagesChatId: null,
      messagesError: false,
      queue: [],
      activeAgentId: chat?.agentId ?? DEFAULT_AGENT_ID
    }))
    const workspace = chat?.workspacePath
    if (workspace) void get().ensureProjectInstructions(workspace)
    // Opening a subagent mid-run: pull what it has already done so the live
    // bubble starts from the whole transcript, not from the next delta.
    if (chat?.kind === 'sub') void hydrateSubagent(id)
    const mainTurn = remoteTurns.get(id)
    if (mainTurn && !get().sendingChats[id]) publishStream(id, mainTurn.parts)
    // A rejection here used to leave the pane blank forever: `messages` was
    // already cleared above, the set below never ran, and the promise floated
    // back into an onClick where nothing handled it. Now the failure is state,
    // so the transcript can say so and offer a retry.
    await loadTranscript(id)
    void get().refreshLiveState()
  },

  clearActive: () =>
    set({
      activeChatId: null,
      botSettings: null,
      messages: [],
      messagesChatId: null,
      messagesError: false,
      queue: [],
      activeAgentId: DEFAULT_AGENT_ID
    }),

  setActiveAgent: async (id) => {
    // Mirror first so the picker updates instantly, then persist to the session
    // (+ the global template for the next new one).
    set({ activeAgentId: id })
    await get().setSessionConfig({ agentId: id })
  },

  ensureProjectInstructions: async (workspacePath) => {
    if (!workspacePath || get().projectInstructions[workspacePath]) return
    const blocks = await api.context.instructions(workspacePath).catch(() => [])
    set((s) => ({
      projectInstructions: { ...s.projectInstructions, [workspacePath]: blocks }
    }))
  },

  newSession: async () => {
    const path = await api.dialog.openWorkspace()
    if (!path) return
    await get().newSessionInProject(path)
  },

  newSessionInProject: async (workspacePath) => {
    // A project is its workspace folder. New sessions get a fun random three-word
    // slug (e.g. "Async Roxy Sage") instead of "Session N" — the agent renames it
    // properly on its first turn. Skip this project's live titles to avoid a dup.
    const taken = get()
      .chats.filter((c) => c.kind === 'main' && c.workspacePath === workspacePath)
      .map((c) => c.title)

    // In a git repo, a new session gets its own workstream by default: the
    // project folder is the checkout the user's editor is open in, so a second
    // session editing it concurrently corrupts both. Only the INTENT is stored
    // — the worktree is built lazily on the first turn, so this stays free for
    // a session that is opened and abandoned.
    const worktree = (await get().autoWorkstreamFor(workspacePath))
      ? ({ mode: 'new' } as const)
      : undefined

    const chat = await api.chats.create({ title: uniqueSlug(taken), workspacePath, worktree })
    await get().refreshChats()
    await get().selectChat(chat.id)
  },

  autoWorkstreamFor: async (workspacePath) => {
    if (!workspacePath) return false
    if (!(get().settings?.autoWorkstream ?? true)) return false

    // Probe git once per app run, exactly as refreshGitStatus does. Without
    // this the first session after launch would silently skip its workstream,
    // because gitAvailable is still null at that point.
    if (get().gitAvailable === null) {
      try {
        set({ gitAvailable: await api.git.available() })
      } catch {
        set({ gitAvailable: false })
      }
    }

    // Most folders are not repos, and asking git is the only way to know. This
    // runs once per new session, not per render.
    let status = get().gitStatus[workspacePath]
    if (!status && get().gitAvailable) {
      try {
        status = await api.git.status(workspacePath)
        set((s) => ({ gitStatus: { ...s.gitStatus, [workspacePath]: status! } }))
      } catch {
        return false
      }
    }

    // A folder OF repos reports `isRepo:false` (it isn't one itself), so ask
    // separately - otherwise exactly the multi-repo workspaces this feature
    // exists for would silently never get a workstream.
    let hasRepos = false
    if (!status?.isRepo && get().gitAvailable) {
      try {
        hasRepos = (await api.git.projectRepos(workspacePath)).layout === 'multi'
      } catch {
        hasRepos = false
      }
    }

    return shouldAutoWorkstream({
      autoWorkstream: true,
      gitAvailable: get().gitAvailable,
      isRepo: status?.isRepo,
      hasRepos
    })
  },

  deleteChat: async (id) => {
    // Migrated bots may still carry their old workspace path. Project/session
    // deletion must not be an alternate way of deleting a top-level bot.
    if (
      get().bots.some((bot) => bot.chatId === id) ||
      get().chats.find((chat) => chat.id === id)?.kind === 'bot'
    )
      return
    await api.chats.remove(id)
    await get().refreshChats()
    // Before clearing the live state, drop any frame this chat had scheduled —
    // it would otherwise land after the cleanup and write a streaming bubble
    // back for a session that no longer exists.
    cancelStream(id)
    set((s) => {
      const sendingChats = { ...s.sendingChats }
      const streamingChats = { ...s.streamingChats }
      const activityStartedAt = { ...s.activityStartedAt }
      const stopChats = { ...s.stopChats }
      delete sendingChats[id]
      delete streamingChats[id]
      delete activityStartedAt[id]
      delete stopChats[id]
      const automationSpeakers = { ...s.automationSpeakers }
      delete automationSpeakers[id]
      const composerDrafts = { ...s.composerDrafts }
      delete composerDrafts[id]
      const optimisticMessages = { ...s.optimisticMessages }
      delete optimisticMessages[id]
      const sentMessageSignal = { ...s.sentMessageSignal }
      delete sentMessageSignal[id]
      const acceptedSends = { ...s.acceptedSends }
      delete acceptedSends[id]
      const optimisticQueue = { ...s.optimisticQueue }
      delete optimisticQueue[id]
      return {
        sendingChats,
        streamingChats,
        activityStartedAt,
        stopChats,
        automationSpeakers,
        composerDrafts,
        optimisticMessages,
        sentMessageSignal,
        acceptedSends,
        optimisticQueue
      }
    })
    if (get().activeChatId === id) get().clearActive()
  },

  forkChat: async (id) => {
    const source = get().chats.find((c) => c.id === id)
    // Name the copy like a new session rather than "X (fork)": the fork is about
    // to go somewhere else, and inheriting the old title (plus, for a
    // workstream, a branch derived from it) would make two unrelated pieces of
    // work look like the same one. The agent renames it on its first turn, same
    // as any other session.
    const taken = get()
      .chats.filter((c) => c.kind === 'main' && c.workspacePath === source?.workspacePath)
      .map((c) => c.title)
    const chat = await api.chats.fork(id, { title: uniqueSlug(taken) })
    await get().refreshChats()
    await get().selectChat(chat.id)
  },

  renameChat: async (id, title) => {
    await api.chats.rename(id, title)
    await get().refreshChats()
  },

  reorderSessions: async (workspacePath, ids) => {
    // Optimistic: reorder this project's sessions in place (chats is one flat
    // list sorted by sortOrder DESC), so the drag feels instant; then persist
    // and refresh to pick up the authoritative sort keys.
    const inProject = new Set(ids)
    set((s) => {
      // Fill each of this project's slots (top-to-bottom) with the chat named by
      // the next id in ids. k MUST advance exactly once per slot: evaluating
      // ids[k++] inside a .find predicate bumped it per element scanned, which
      // mapped one chat into two slots -> a duplicate row that broke on delete.
      const byId = new Map(s.chats.map((c) => [c.id, c]))
      let k = 0
      const chats = s.chats.map((c) =>
        c.kind === 'main' && c.workspacePath === workspacePath && inProject.has(c.id)
          ? (byId.get(ids[k++]) ?? c)
          : c
      )
      return { chats }
    })
    await api.chats.reorder(workspacePath, ids)
    await get().refreshChats()
  },

  reorderProjects: async (paths) => {
    // Optimistic: show the new project order immediately, then persist and
    // refresh to pick up the authoritative order (mirrors reorderSessions).
    set({ projectOrder: paths })
    await api.projects.reorder(paths)
    await get().refreshChats()
  },

  submit: async (content, images) => {
    const chatId = get().activeChatId
    if (!chatId) return
    const text = content.trim()
    if (!text && (!images || images.length === 0)) return
    // This chat is busy → queue it (text + any images); otherwise send now.
    // "Busy" means a local send is streaming *or* a phone-driven turn is running
    // into this same session (`remoteTurns`) — so a desktop prompt lands in the
    // shared FIFO behind a phone turn instead of starting a second concurrent one.
    // A subagent still running in its own session counts as busy too: its turn
    // is driven from the main process, so a prompt sent now would start a SECOND
    // concurrent turn writing into the same transcript. Queue it instead — it
    // drains as a normal follow-up once the delegate reports.
    if (
      isBotChat(chatId, get()) ||
      get().queue.length > 0 ||
      get().sendingChats[chatId] ||
      remoteTurns.has(chatId) ||
      subagentTurns.has(chatId)
    ) {
      await enqueuePrompt(chatId, text, images)
      return
    }
    await get().sendMessage(text, undefined, images)
  },

  submitToCollaborator: async (content, botId, images) => {
    const chatId = get().activeChatId
    if (!chatId) return
    if (isBotChat(chatId, get())) {
      throw new Error('Send to collaborator is only available in a project session')
    }
    const text = content.trim()
    if (!text && (!images || images.length === 0)) return
    const bot = get().bots.find((entry) => entry.id === botId)
    if (!bot) throw new Error('Bot not found')
    // Mirror bot_invoke: sourceChatId gates asBotId/recipientId on enqueuePrompt.
    await enqueuePrompt(chatId, text, images, {
      sourceChatId: chatId,
      asBotId: bot.id,
      recipientId: bot.id,
      fromUser: true
    })
  },

  sendMessage: async (content, targetChatId, images) => {
    const chatId = targetChatId ?? get().activeChatId
    if (!chatId) return
    // All real model sends use main's admission/persistence, including a send
    // from an apparently idle project. Renderer busy flags are only a mirror.
    // Keep local !commands and the disconnected demo on their existing path.
    const configForSend = resolveSessionConfig(
      get().chats.find((chat) => chat.id === chatId),
      get().settings
    )
    if (!content.startsWith('!') && (configForSend.providerId || get().providers.length > 0)) {
      await enqueuePrompt(chatId, content, images)
      return
    }
    if (isBotChat(chatId, get())) {
      await enqueuePrompt(chatId, content, images)
      return
    }
    if (get().sendingChats[chatId]) {
      await enqueuePrompt(chatId, content, images)
      return
    }
    if (content.startsWith('!') && !content.slice(1).trim()) return
    const { settings } = get()

    // Send state is keyed by chat id, so switching chats (or running several
    // sessions at once) never crosses the streams or drops a reply.
    const setSending = (v: boolean): void =>
      set((s) => {
        const sendingChats = { ...s.sendingChats }
        if (v) sendingChats[chatId] = true
        else delete sendingChats[chatId]
        return { sendingChats }
      })

    // Streamed parts are published at most once per animation frame — see
    // `createStreamPublisher` for why that matters.
    const setStreaming = (parts: MessagePart[] | null): void => publishStream(chatId, parts)
    const clearStop = (): void =>
      set((s) => {
        const next = { ...s.stopChats }
        delete next[chatId]
        return { stopChats: next }
      })
    const chatExists = (): boolean => get().chats.some((c) => c.id === chatId)
    const stopped = (): boolean => !!get().stopChats[chatId]

    // The assistant turn is an ordered list of parts so reasoning, tool calls,
    // and prose interleave through one render path instead of being grouped.
    let parts: MessagePart[] = []

    // Append a new text/reasoning part and reveal it token by token. Returns
    // false only if the chat was deleted mid-stream (caller bails immediately).
    const streamText = async (kind: 'text' | 'reasoning', full: string): Promise<boolean> => {
      const index = parts.length
      parts = [...parts, { type: kind, text: '' }]
      setStreaming(parts)
      let acc = ''
      for (const token of full.split(/(\s+)/)) {
        if (!chatExists()) {
          setStreaming(null)
          setSending(false)
          return false
        }
        if (stopped()) break
        acc += token
        parts = parts.map((p, i) => (i === index ? { type: kind, text: acc } : p))
        setStreaming(parts)
        await delay(12)
      }
      return true
    }

    // Persist the turn (always — even if the user navigated away) and clean up.
    const finishTurn = async (wakeQueue = true): Promise<void> => {
      // Capture the stop flag BEFORE clearStop() wipes it below — otherwise the
      // queue would drain even after the user hit Stop (the guard read `false`).
      const wasStopped = stopped()
      if (wasStopped) {
        parts = parts.map((p, i) =>
          i === parts.length - 1 && (p.type === 'text' || p.type === 'reasoning')
            ? { type: p.type, text: `${p.text.trimEnd()}\n\n_[stopped]_` }
            : p
        )
      }
      if (chatExists()) {
        const assistantMessage = await api.messages.add({
          chatId,
          role: 'assistant',
          content: partsToContent(parts),
          parts
        })
        rememberMessage(assistantMessage)
      }
      setStreaming(null)
      setSending(false)
      clearActivity(chatId)
      clearStop()
      void loadTranscript(chatId)
      await get().refreshChats()
      // A turn just recorded usage rows — refresh the cost dashboard so the
      // titlebar pill reflects the new spend without waiting for a manual open.
      void get().refreshUsage()
      // If the user deleted the session on screen, return to this turn's chat.
      const active = get().activeChatId
      if (active && !get().chats.some((c) => c.id === active)) {
        await get().selectChat(chatId)
      }
      // A stopped turn stays silent: the user is already here, they just
      // pressed the button. Otherwise announce it only when nothing queued is
      // about to run next, so a chain of prompts notifies once, at the end.
      if (!wasStopped) await notifyIfSessionIdle(chatId)
      // Main is the only queue consumer. Wake it after the renderer has
      // persisted this direct turn, never pop items or execute them here.
      if (wakeQueue && !wasStopped) await api.automation.wake()
    }

    // The user turn carries any pasted/dropped images as image parts ahead of
    // the text, so they persist, render as thumbnails, and reach the model.
    const userParts: MessagePart[] = [
      ...(images ?? []).map((img) => ({
        type: 'image' as const,
        dataUrl: img.dataUrl,
        mediaType: img.mediaType,
        name: img.name
      })),
      ...(content ? [{ type: 'text' as const, text: content }] : [])
    ]
    const optimistic: Message = {
      id: crypto.randomUUID(),
      chatId,
      role: 'user',
      content,
      parts: userParts,
      createdAt: Date.now()
    }
    clearStop()
    set((s) => ({
      sendingChats: { ...s.sendingChats, [chatId]: true },
      sentMessageSignal: {
        ...s.sentMessageSignal,
        [chatId]: (s.sentMessageSignal[chatId] ?? 0) + 1
      },
      optimisticMessages: {
        ...s.optimisticMessages,
        [chatId]: [...(s.optimisticMessages[chatId] ?? []), optimistic]
      }
    }))
    markActivity(chatId)
    try {
      // SQLite IPC can take multiple frames; the preview is already visible.
      const userMessage = await api.messages.add({
        id: optimistic.id,
        chatId,
        role: 'user',
        content,
        parts: userParts.length ? userParts : undefined
      })
      set((s) => ({
        // A list request started before the write may resolve afterward.
        optimisticMessages: {
          ...s.optimisticMessages,
          [chatId]: (s.optimisticMessages[chatId] ?? []).map((m) =>
            m.id === optimistic.id ? userMessage : m
          )
        },
        messages:
          s.activeChatId === chatId && !s.messages.some((m) => m.id === userMessage.id)
            ? [...s.messages, userMessage]
            : s.messages,
        acceptedSends: { ...s.acceptedSends, [chatId]: (s.acceptedSends[chatId] ?? 0) + 1 }
      }))
    } catch (error) {
      set((s) => {
        const optimisticMessages = { ...s.optimisticMessages }
        optimisticMessages[chatId] = (optimisticMessages[chatId] ?? []).filter(
          (m) => m.id !== optimistic.id
        )
        if (!optimisticMessages[chatId].length) delete optimisticMessages[chatId]
        const sendingChats = { ...s.sendingChats }
        delete sendingChats[chatId]
        return { optimisticMessages, sendingChats }
      })
      clearActivity(chatId)
      clearStop()
      throw error
    }
    // Instruction files are needed for window sizing, but the message is already
    // durable and cannot be retried as a new prompt if this scan fails.
    const workspacePath = get().chats.find((c) => c.id === chatId)?.workspacePath
    if (workspacePath) await get().ensureProjectInstructions(workspacePath)
    // Reveal the assistant bubble right away (empty → a cute "thinking"
    // indicator) so there's no empty gap while we wait for the first token.
    setStreaming(parts)

    // Command escape: "!<verb> ..." runs a tool and shows a tool card. Browser
    // verbs drive the Electron browser; anything else runs as a bash command.
    if (content.startsWith('!')) {
      const { tool, input, title } = parseToolCommand(content.slice(1).trim())
      parts = [{ type: 'tool', tool, state: 'running', title }]
      setStreaming(parts)
      const result = await api.tools.run(chatId, tool, input)
      parts = [
        {
          type: 'tool',
          tool,
          state: result.ok ? 'done' : 'error',
          title,
          output: result.output,
          image: result.image
        }
      ]
      setStreaming(parts)
      if (tool.startsWith('bot_')) await get().refreshBots()
      await finishTurn()
      return
    }

    // Real model: a connected provider with a usable credential streams the reply.
    // Everything below resolves from THIS SESSION's pinned config (falling back
    // to the global last-used values), so a turn always runs on the model the
    // session shows - even if another session changed its picker mid-reply.
    const config = resolveSessionConfig(
      get().chats.find((c) => c.id === chatId),
      settings
    )
    const provider =
      (config.providerId
        ? get().providers.find((p) => p.id === config.providerId)
        : get().providers[0]) ?? null
    if (config.providerId && !provider) {
      parts = [...parts, { type: 'text', text: i18n.t('models.accountDisconnected') }]
      setStreaming(parts)
      await finishTurn()
      return
    }
    if (provider && (provider.hasCredential || provider.auth === 'none')) {
      // Resolve the model's capabilities (reasoning support + context window) so
      // we only send reasoning params when valid and cut history to the budget.
      await get().ensureModels(provider.id)
      const catalog = get().modelCatalog[provider.id] ?? []
      // No model chosen? Take the provider's latest (tool-capable) model instead
      // of a hardcoded id that may not exist on this provider — the user never
      // has to type a model name for a connected provider to just work.
      // Only trust the session's model when it belongs to the provider we
      // actually resolved, so a stale pin can never cross providers.
      const model = resolveProviderModel(
        provider,
        catalog,
        config.providerId === provider.id ? config.model : null
      )
      if (!model || stopped()) {
        if (!stopped()) {
          parts = [...parts, { type: 'text', text: i18n.t('models.copilotUnavailable') }]
          setStreaming(parts)
        }
        await finishTurn()
        return
      }
      const info = catalog.find((m) => m.id === model)
      const modelContext = info?.contextLimit ?? 128_000
      const contextBudget = contextBudgetFor(
        config.contextLimit,
        modelContext,
        info?.defaultContextLimit
      )
      const agentId = config.agentId
      // Auto-compact before the window overflows the model's *real* budget:
      // trigger once used tokens pass contextBudget minus the larger of the
      // reserved reply size or a safety buffer (mirrors opencode's
      // `context - max(output, buffer)` rather than a flat 80%). Compaction
      // summarizes older turns; buildChatMessages then sends summary + recent.
      if (!get().compactingChats[chatId]) {
        const used = await estimateUsedTokens(chatId, model, agentId)
        if (isOverflow(used, contextBudget, info?.outputLimit ?? 4096)) {
          await get().compactConversation(chatId)
        }
      }
      const requestId = crypto.randomUUID()
      const chatMessages = await buildChatMessages(
        chatId,
        contextBudget,
        info?.outputLimit ?? 4096,
        model,
        agentId
      )
      // Build parts live from the agent's event stream through the shared fold:
      // text grows the current text part, each tool call adds a card that flips
      // running→done/error, and a subagent's steps nest inside its `task` card.
      // Seeded with whatever the turn already rendered (a `!verb` card).
      const fold = new PartsFold()
      fold.parts = parts
      // Side effects that must fire when a specific tool starts/ends live here
      // rather than inside the fold, which stays pure.
      const findByCallId = (callId: string): MessagePart | undefined =>
        fold.parts.find((p) => p.type === 'tool' && p.callId === callId)
      deltaHandlers.set(requestId, (event) => {
        if (!chatExists()) return
        parts = fold.apply(event)
        if (isToolStart(event)) markActivity(chatId)
        if (event.type === 'tool-start') {
          // A `task` just spawned a subagent (its own `sub` session was created
          // in main) — surface it under the parent in the sidebar immediately.
          if (event.tool === 'task') void get().refreshChats()
        } else if (event.type === 'tool-end') {
          const ended = findByCallId(event.callId)
          if (event.ok && ended?.type === 'tool' && ended.tool.startsWith('bot_')) {
            void get().refreshBots()
            void get().refreshChats()
          } else if (ended?.type === 'tool' && ended.tool === 'task') {
            // A subagent finished — its `sub` session now has its reply; refresh
            // the sidebar and reload it if the user is tapped into it.
            void (async () => {
              await get().refreshChats()
              const active = get().activeChatId
              if (active && get().chats.find((c) => c.id === active)?.kind === 'sub') {
                await loadTranscript(active)
              }
            })()
          } else if (
            event.ok &&
            ended?.type === 'tool' &&
            ended.tool === 'change_session_metadata'
          ) {
            // The agent renamed / described / re-tasked its own session —
            // refresh so the sidebar title + the SessionInfo strip update live.
            void get().refreshChats()
          }
        }
        setStreaming(parts)
      })
      chatRequests.set(chatId, requestId)
      // Stop can land during the pre-flight above (ensureModels, token estimate,
      // compaction, buildChatMessages — all awaited, all before a requestId
      // exists). Starting the turn anyway is exactly the "I pressed cancel and
      // it ran regardless" case, so bail here instead.
      if (stopped()) {
        deltaHandlers.delete(requestId)
        chatRequests.delete(chatId)
        await finishTurn()
        return
      }
      // Every exit from here on must clear the send state. Without the
      // try/finally a rejected `llm.start` (a main-process throw, a window
      // race) left `sendingChats[chatId]` true forever: the composer showed a
      // Stop button for a turn that no longer existed, and clicking it aborted
      // a requestId that had already been deleted. That is the OTHER half of
      // the stuck-cancel bug, and it could only be cleared by restarting.
      try {
        let result: LlmResult
        try {
          result = await api.llm.start({
            requestId,
            sessionId: chatId,
            providerId: provider.id,
            model,
            messages: chatMessages,
            agentId,
            reasoning: info?.reasoning ?? false,
            // Clamp to what THIS model accepts. A session's effort is sticky
            // across model switches, so "Max" set on one model would otherwise
            // ride along to a model that only knows `high` and 400 the turn.
            reasoningEffort: clampReasoningEffort(config.reasoningEffort, info?.reasoningEfforts),
            contextLimit: contextBudget
          })
        } catch (e) {
          result = { ok: false, error: e instanceof Error ? e.message : String(e) }
        }
        if (!result.ok && !stopped()) {
          if (provider.seedId === 'github-copilot') {
            // Read the failure without another discovery request masking its auth status.
            const providers = get().providers
            const needed = await api.copilot.needsReauthentication(provider.id).catch(() => false)
            if (get().providers === providers)
              set((s) => ({
                copilotNeedsReauthentication: {
                  ...s.copilotNeedsReauthentication,
                  [provider.id]: needed
                }
              }))
          }
          parts = [
            ...parts,
            { type: 'text', text: `_\u26a0 ${result.error ?? 'Model request failed.'}_` }
          ]
          setStreaming(parts)
        }
        // Main retains ownership after start resolves. Persist the assistant
        // (including failures/stops) before releasing that session in finally.
        await finishTurn(false)
      } finally {
        deltaHandlers.delete(requestId)
        chatRequests.delete(chatId)
        // Persistence/refresh failures must not strand either ownership flag.
        setStreaming(null)
        setSending(false)
        clearStop()
        await api.llm.finish(requestId)
      }
      // abortSession pauses the queue in main; wake never resumes a stopped
      // session, and only runs now that the persisted direct turn is unlocked.
      await api.automation.wake()
      return
    }

    // Placeholder turn: stream a reasoning part, then a prose part, in order.
    if (!(await streamText('reasoning', buildReasoning(content)))) return
    if (!stopped()) {
      const reply = buildPlaceholderReply(content, get().providers, settings)
      if (!(await streamText('text', reply))) return
    }
    await finishTurn()
  },

  removeQueued: async (id) => {
    const item = get().queue.find((entry) => entry.id === id)
    await api.queue.remove(id)
    if (item) {
      const remaining = new Set((await api.messages.list(item.chatId)).map((message) => message.id))
      set((s) => ({
        optimisticMessages: {
          ...s.optimisticMessages,
          [item.chatId]: (s.optimisticMessages[item.chatId] ?? []).filter(
            (message) =>
              (message.id !== item.messageId && message.id !== item.responseMessageId) ||
              remaining.has(message.id)
          )
        }
      }))
      await loadTranscript(item.chatId)
      await get().refreshChats()
    }
    await get().refreshQueue()
  },

  moveQueued: async (id, direction) => {
    const chatId = get().activeChatId
    if (!chatId) return
    const items = get().queue
    const reordered = moveVisibleQueueItem(items, id, direction)
    if (!reordered) return
    set({ queue: reordered }) // optimistic — snappy reorder before the round-trip
    await api.queue.reorder(
      chatId,
      reordered.map((q) => q.id)
    )
    await get().refreshQueue()
  },

  editQueued: async (id, content, images) => {
    const item = get().queue.find((item) => item.id === id)
    await api.queue.update(
      id,
      content,
      images?.map(({ dataUrl, mediaType, name }) => ({ dataUrl, mediaType, name }))
    )
    if (item?.state === 'failed') {
      set((s) => ({
        optimisticMessages: {
          ...s.optimisticMessages,
          [item.chatId]: (s.optimisticMessages[item.chatId] ?? []).filter(
            (message) => message.id !== item.messageId && message.id !== item.responseMessageId
          )
        }
      }))
      await loadTranscript(item.chatId)
    }
    await get().refreshQueue()
    await api.automation.wake()
  },

  refreshUsage: async () => {
    try {
      set({ usageStats: await api.usage.stats() })
    } catch {
      // best-effort — a usage fetch failure must never disrupt the UI
    }
  },

  stop: (targetChatId) => {
    // Guarded: a bare `onClick={stop}` hands this the click event. See asChatId.
    const id = asChatId(targetChatId) ?? get().activeChatId
    if (!id) return
    set((s) => ({ stopChats: { ...s.stopChats, [id]: true } }))
    const requestId = chatRequests.get(id)
    if (requestId) void api.llm.abort(requestId)
    // Abort by SESSION as well as by request.
    //
    // `chatRequests` is only populated once the turn is actually starting, and a
    // turn does real work before that — most of all compaction, a full model
    // call on a long history. Stop pressed in that window used to find no
    // requestId, do nothing at all, and then have its own flag wiped by
    // `clearStop` when the turn it failed to stop finished. That is the "cancel
    // gets stuck" bug. This path always has something to abort, and also
    // cancels the session's subagents.
    void api.llm.abortSession(id)
  },

  cancelSubagent: async (subChatId) => {
    // The terminal event owns liveness. Hiding optimistically marks the parent
    // card done even if the cancellation failed or the delegate is still exiting.
    await api.subagents.cancel(subChatId)
  },

  cancelToolCall: async (callId) => {
    // No optimistic update: the card's `running` state is
    // owned by the live fold, and a local flip would be overwritten by the very
    // next delta anyway. The real end state arrives as the `tool-end` the
    // cancelled call emits on its way out, which is a single frame later.
    await api.tools.cancel(callId)
  },

  compactConversation: async (targetChatId) => {
    // Same guard as `stop`: this shape is one bare onClick away from sending a
    // SyntheticEvent over IPC to api.context.compact.
    const chatId = asChatId(targetChatId) ?? get().activeChatId
    if (!chatId || get().compactingChats[chatId]) return
    const { settings, providers } = get()
    // Compact with the SESSION's own model: compacting must not route a
    // session's history through whatever model another session has selected.
    const config = resolveSessionConfig(
      get().chats.find((c) => c.id === chatId),
      settings
    )
    const provider =
      (config.providerId ? providers.find((p) => p.id === config.providerId) : providers[0]) ?? null
    if (!provider || !(provider.hasCredential || provider.auth === 'none')) return
    await get().ensureModels(provider.id)
    const model = resolveProviderModel(
      provider,
      get().modelCatalog[provider.id] ?? [],
      config.providerId === provider.id ? config.model : null
    )
    if (!model) return
    set((s) => ({ compactingChats: { ...s.compactingChats, [chatId]: true } }))
    try {
      await api.context.compact(chatId, provider.id, model)
      await get().refreshChats()
      await loadTranscript(chatId)
    } catch (e) {
      console.error('Compaction failed:', e)
    } finally {
      set((s) => {
        const next = { ...s.compactingChats }
        delete next[chatId]
        return { compactingChats: next }
      })
    }
  }
}))

useRoxyStore.subscribe((state, previous) => {
  if (
    state.gitStatus !== previous.gitStatus ||
    state.forgeStatus !== previous.forgeStatus ||
    state.repoStatus !== previous.repoStatus ||
    state.chats !== previous.chats
  ) {
    saveRepoStatusCache(state, state.chats)
  }
})

/**
 * The model-tuned system prompt for a chat, used for token estimation (the context
 * meter + the window-cut reservation). The authoritative prompt is built in the
 * main process at turn time (`agent.ts`); this mirror only needs to be the right
 * size, so it omits main-only facts (git status, platform) that add just a line.
 * Passing `agentId` folds in the agent's own prompt (e.g. Plan mode's reminder).
 */
export function buildSystemPrompt(
  chat: Chat | undefined,
  modelId?: string,
  agentId?: string
): string {
  const base = PROMPT_TEXT[selectPromptName(modelId)] ?? PROMPT_TEXT.default
  const environment = buildEnvironment({
    cwd: chat?.workspacePath || undefined,
    modelId,
    date: new Date().toDateString()
  })
  const agent = agentId ? getAgent(agentId) : undefined
  const agentPrompt = agent?.promptFile ? AGENT_PROMPT_TEXT[agent.promptFile] : undefined
  // Mirror the main process: project instructions (AGENTS.md etc.) then the agent
  // prompt. Read from the per-workspace cache filled by ensureProjectInstructions;
  // empty until loaded (the meter fills in once the IPC resolves).
  const workspace = chat?.workspacePath
  const instructions = workspace
    ? (useRoxyStore.getState().projectInstructions[workspace] ?? [])
    : []
  const extra = [...instructions, ...(agentPrompt ? [agentPrompt] : [])]
  return assembleSystemPrompt({
    base,
    environment,
    extra: extra.length ? extra : undefined,
    contextSummary: chat?.contextSummary ?? undefined
  })
}

/** Build chat-completion messages: workspace history within the context budget.
 *  The system prompt is prepended in the main process (see harness/agent.ts), so
 *  it's only estimated here to reserve room in the window cut. Tool calls/results
 *  are kept structured so multi-turn tool reasoning survives across turns. */
async function buildChatMessages(
  chatId: string,
  contextBudget = 128_000,
  outputReserve = 4096,
  modelId?: string,
  agentId?: string
): Promise<ChatMessage[]> {
  const chat = useRoxyStore.getState().chats.find((c) => c.id === chatId)
  const systemText = buildSystemPrompt(chat, modelId, agentId)
  const since = chat?.contextSummaryAt ?? 0
  // Each turn rebuilds into one or more chat messages; keeping them grouped means
  // the window cut below can never split an assistant's tool_calls from the
  // matching role:'tool' results (which would orphan them → provider 400s).
  const self = useRoxyStore.getState().bots.find((b) => b.chatId === chatId)
  const groups = (await api.messages.list(chatId))
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.createdAt > since)
    .map((m) => reconstructTurn(m, self))
    .filter((g) => g.length > 0)

  // Prune older tool outputs to a head/tail preview *before* the window cut, so
  // more turns of reasoning survive within budget instead of whole turns being
  // dropped (Phase 9.2). Prune on the flattened list (recent-token aware), then
  // zip back into the groups so tool_calls stay paired with their results.
  const flatAll = groups.flat()
  const prunedFlat = pruneToolMessages(flatAll, { keepRecentTokens: KEEP_RECENT_TOKENS })
  let pk = 0
  const prunedGroups = groups.map((g) => g.map(() => prunedFlat[pk++]))

  // The "window cut": keep the most recent turns whose estimated tokens fit the
  // chosen context budget, reserving room for the system prompt + model output
  // (~4 chars/token; tool-call args included; images at a flat ~800 tokens each).
  const cap = Math.max(2000, contextBudget - outputReserve - Math.ceil(systemText.length / 4))
  const estimate = (m: ChatMessage): number =>
    Math.ceil((m.content.length + (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0)) / 4) +
    (m.images?.length ?? 0) * 800
  const groupTokens = (g: ChatMessage[]): number => g.reduce((n, m) => n + estimate(m), 0)
  const kept: ChatMessage[][] = []
  let used = 0
  for (let i = prunedGroups.length - 1; i >= 0; i--) {
    const tokens = groupTokens(prunedGroups[i])
    if (used + tokens > cap && kept.length > 0) break
    kept.unshift(prunedGroups[i])
    used += tokens
  }
  const flat = kept.flat()
  // Normalize the window's leading edge to a user message: when the budget cut
  // lands mid-history it can leave a dangling assistant turn (whose own user
  // prompt was trimmed) or an orphaned role:'tool' result at the front. Both are
  // invalid for Anthropic ("first message must be user") and orphan a tool_use
  // from its tool_result. The current user turn is always at the tail, so this
  // only ever trims stale boundary turns, never real recent context.
  while (flat.length && flat[0].role !== 'user') flat.shift()
  return flat
}

/** Rough estimate of tokens currently in a chat's live window (post-compaction). */
async function estimateUsedTokens(
  chatId: string,
  modelId?: string,
  agentId?: string
): Promise<number> {
  const chat = useRoxyStore.getState().chats.find((c) => c.id === chatId)
  const since = chat?.contextSummaryAt ?? 0
  const msgs = (await api.messages.list(chatId)).filter((m) => m.createdAt > since)
  let chars = buildSystemPrompt(chat, modelId, agentId).length
  let images = 0
  for (const m of msgs)
    for (const p of m.parts) {
      if (p.type === 'tool') {
        chars += Math.min((p.output ?? '').length, REPLAY_OUTPUT_CAP)
        if (p.input) chars += JSON.stringify(p.input).length
      } else if (p.type === 'image') images += 1
      else chars += p.text.length
    }
  return Math.ceil(chars / 4) + images * 800
}

function buildPlaceholderReply(
  prompt: string,
  providers: ConnectedProvider[],
  settings: AppSettings | null
): string {
  const active = providers.find((p) => p.id === settings?.activeProviderId) ?? providers[0] ?? null
  const providerName = active?.name ?? 'no provider yet'
  const model = settings?.activeModel
  const wire = active?.wire ?? 'openai-chat'

  return [
    `Hey — I'm **Roxy** 👋`,
    ``,
    `You're connected to **${providerName}**${model ? ` · \`${model}\`` : ''}. A live model isn't ` +
      `wired in yet (that's the next milestone), but here's how I'll answer — rendered with ` +
      `[Streamdown](https://streamdown.ai):`,
    ``,
    '```ts',
    `export function greet(name: string) {`,
    '  return `Hello, ${name}!`',
    `}`,
    '```',
    ``,
    `**On my roadmap**`,
    `- Drive the \`${wire}\` wire protocol`,
    `- Tool calling: Browser, GitHub CLI, Gmail, and more`,
    `- Stream real tokens straight from the model`,
    ``,
    `You said: _${prompt}_`
  ].join('\n')
}

/** A short placeholder "thinking" blurb shown as the reasoning part. */
function buildReasoning(prompt: string): string {
  const trimmed = prompt.length > 80 ? `${prompt.slice(0, 80)}…` : prompt
  return (
    `Reading "${trimmed}" and checking the active provider and model. ` +
    `No live model is wired in yet, so I'll stream a placeholder through the parts ` +
    `pipeline — reasoning first, then prose, with tool calls as inline cards.`
  )
}

/**
 * Map a `!<verb> ...` chat command to a tool call. Browser verbs drive the
 * Electron browser; everything else falls through to bash. Lets you test the
 * agent's tools by hand before the model loop is wired in.
 */
function parseToolCommand(raw: string): {
  tool: string
  input: Record<string, unknown>
  title: string
} {
  const space = raw.indexOf(' ')
  const verb = (space === -1 ? raw : raw.slice(0, space)).toLowerCase()
  const arg = space === -1 ? '' : raw.slice(space + 1).trim()
  switch (verb) {
    case 'open':
    case 'browse':
      return { tool: 'browser_open', input: { url: arg }, title: arg || '(no url)' }
    case 'shot':
    case 'screenshot':
      return { tool: 'browser_screenshot', input: {}, title: 'screenshot' }
    case 'read':
    case 'html':
    case 'dom':
      return {
        tool: 'browser_read',
        input: arg ? { selector: arg } : {},
        title: arg || 'page HTML'
      }
    case 'console':
    case 'errors':
      return { tool: 'browser_console', input: {}, title: 'console' }
    case 'closebrowser':
      return { tool: 'browser_close', input: {}, title: 'close browser' }
    default:
      return { tool: 'bash', input: { command: raw }, title: raw }
  }
}
