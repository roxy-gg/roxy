import type { WorkspaceInspectorApi } from './workspace-inspector'
import type { NarreteCaptureResult } from './narrete'
import type { StyleCard, AnimationPage } from './animation-library'
import type { AnimationPreferences, AnimationState } from './animation-tools'
import type { CheatPreferences, CheatResult, CheatSource, CheatState } from './cheat'
import type {
  EngineeringPreferences,
  EngineeringResult,
  EngineeringState,
  EngineeringToolId
} from './engineering-tools'
/**
 * The typed contract exposed to the renderer as `window.roxy`.
 * Implemented in src/preload/index.ts, handled in src/main/ipc/*.
 */
import type { Language } from './i18n'
import type { VoiceDevice, VoiceEvent, VoiceResult, VoiceSettings, VoiceState } from './voice'
import type { CatalogApi } from './catalog'
import type { NotificationSoundLibrary, NotificationSoundResult } from './notification-sounds'
import type {
  BackgroundResult,
  BackgroundSettings,
  BackgroundState,
  CustomBackground
} from './background'
import type {
  WallpaperPage,
  WallpaperQuery,
  WallpaperSubmitRequest,
  WallpaperResult
} from './wallpapers'
import type { Bot, BotJob, BotJobInput } from './bots'
import type { MotionPreference } from './motion'
import type {
  AddMessageInput,
  AppSettings,
  AppVersions,
  ActivityStats,
  Chat,
  ConnectedProvider,
  ConnectProviderInput,
  DeviceFlowStart,
  IntegrationConnection,
  Message,
  MessagePart,
  QueueAddOptions,
  QueueImage,
  QueueItem,
  ReasoningEffort,
  SessionKind,
  ToolDiff,
  ToolResult,
  UsageStats,
  WorktreeIntent
} from './types'
import type { McpServerConfig } from './mcp'
import type { CliProxyLoginResult, CliProxyState } from './cliproxy'
import type { ConnectionQuota } from './quota'
import type { ForgeStatusView, ForgeHostView, ForgeKind } from './forge'
import type { RepoLayout } from './repos'
import type { SessionConfigPatch } from './session-config'
import type { ClipboardAction } from './context-menu'
import type { ResolvedTheme, ThemeView } from './theme'

export type McpTunnelState =
  | { phase: 'off' | 'error' | 'storage-error' }
  | { phase: 'starting' | 'reconnecting' | 'online'; url: string; persistent: boolean }

/** A configured MCP server merged with its live connection status (for Settings). */
export interface McpServerView {
  id: string
  config: McpServerConfig
  enabled: boolean
  status: 'connected' | 'error' | 'disabled'
  /** Unqualified tool names exposed by the server when connected. */
  tools: string[]
  error?: string
}

/** Payload to create/replace an MCP server entry. */
export interface UpsertMcpServerInput {
  id: string
  config: McpServerConfig
  enabled?: boolean
}

/** A skill discovered on disk (metadata only â€” the body is loaded on demand by the tool). */
export interface SkillView {
  name: string
  description?: string
  /** Absolute path to the source SKILL.md / <name>.md. */
  location: string
  /** 'workspace' (a project source) or 'global' (under the user's home). */
  source: 'workspace' | 'global'
}

/** A skill plus its full markdown body â€” returned by `skills.read` for the editor. */
export interface SkillDetail extends SkillView {
  body: string
}

/** Payload to create/edit a skill from the UI (mirrors the `skill_manage` tool). */
export interface SkillWriteInput {
  name: string
  description?: string
  body?: string
  /** Where to write it â€” defaults to 'global' from the Skills page (no workspace context). */
  scope?: 'workspace' | 'global'
}

/** The themes the app knows about, plus any problems found while scanning. */
export interface ThemeListResult {
  themes: ThemeView[]
  /** The id currently applied. */
  activeId: string
  /** Where the app writes themes it creates -- shown in the UI so files are findable. */
  directory: string
  /** Files that failed to parse, or tokens that were dropped, during the scan. */
  warnings: { file: string; message: string }[]
}

/** Outcome of a theme write (save / create / delete). */
export interface ThemeSaveResult {
  ok: boolean
  /** The id written -- create() may pick a different one to avoid a collision. */
  id?: string
  /** Why the write failed; a validation message fit to show the author. */
  error?: string
  /** Non-fatal problems (unknown token, unsafe value) -- the theme still saved. */
  warnings?: string[]
  /** The refreshed list, so the caller can update its view in one round trip. */
  themes?: ThemeView[]
}

/** Outcome of installing skill(s) from a remote source (`skills.install`). */
export interface SkillInstallResult {
  ok: boolean
  /** The skills written to disk (folder name + SKILL.md path). */
  installed: { name: string; location: string }[]
  /** Sources that were found but not installed, with a reason. */
  skipped?: { name: string; reason: string }[]
  /** A friendly error when nothing installed. */
  error?: string
  /** The refreshed discovered-skills list, so the caller can update its view. */
  skills: SkillView[]
}

export interface CreateChatInput {
  title?: string
  kind?: SessionKind
  /**
   * Pin this session to a provider/model instead of inheriting the last-used
   * ones. Passed together or not at all - a provider without a model resolves
   * to that provider's default rather than the previous provider's model id.
   */
  providerId?: string | null
  model?: string | null
  workspacePath?: string | null
  parentId?: string | null
  /**
   * Run this session in its own git worktree â€” an isolated checkout on its own
   * branch, so it can't collide with other sessions on the same repo. Recorded
   * now, created on the first turn.
   */
  worktree?: WorktreeIntent
}

export interface ForkChatInput {
  /** Defaults to `<source title> (fork)`. */
  title?: string
  /**
   * Give the fork its own worktree, branched off the commit the source is
   * sitting on right now. Only honoured when the source has a workstream (main
   * process decides); a session running in the project folder forks in place,
   * because putting the copy somewhere else would strand the transcript it just
   * inherited.
   */
  worktree?: boolean
}

/**
 * A background process owned by a session â€” a dev server, a watcher, an install.
 *
 * Subagent-started processes are owned by the ROOT session, so they appear in
 * their parent's panel; the parent is who can stop them.
 */
export interface ServiceView {
  id: string
  command: string
  cwd: string
  status: 'running' | 'exited' | 'killed' | 'error'
  exitCode: number | null
  startedAt: number
  /** Humanised status, e.g. `running 4m` / `exited (exit 1)`. */
  state: string
  /** The session's dev port, when it owns one. */
  port: number | null
}

/**
 * Git state for the workstream strip. Everything is optional-by-degradation:
 * a folder with no repo (or no git binary) reports `isRepo: false` and the UI
 * renders nothing at all.
 */
export interface GitStatusView {
  /** A failed read is not proof that the repository or its changes disappeared. */
  unavailable?: boolean
  isRepo: boolean
  /** The repository root, when `cwd` is inside one. */
  root: string | null
  branch: string | null
  dirty: boolean
  /** Changed entries: staged + unstaged + untracked. */
  changed: number
  ahead: number
  behind: number
  hasUpstream: boolean
  /** The branch new workstreams branch off (origin/HEAD, else main/master). */
  defaultBranch: string | null
}

/** One checkout of a repository â€” the main working tree, or a workstream's. */
export interface WorktreeView {
  path: string
  branch: string | null
  head: string | null
  /** The repo's own working tree; never removable. */
  isMain: boolean
}

/** One repo inside a multi-repo session's composite worktree, with its status. */
export interface RepoStatusView {
  unavailable?: boolean
  /** Folder name under the composite root, e.g. `backend`. */
  name: string
  /** The repo's own worktree for this session (`<composite>/<name>`). */
  worktreePath: string
  /**
   * True when this is the PROJECT's own checkout rather than a worktree of it,
   * because the session's workstream hasn't been materialized yet.
   *
   * Worktrees are created lazily on the first turn, so a multi-repo session
   * spends the whole pre-turn window with no links of its own - and the repos
   * it is really sitting in are the project's, shared with the user's editor
   * and every other session there. The UI has to say so before offering to
   * reset one: the same button means "throw away this session's scratch work"
   * in a worktree and "throw away whatever is in my editor" here.
   */
  pending: boolean
  isRepo: boolean
  branch: string | null
  dirty: boolean
  changed: number
  ahead: number
  behind: number
  hasUpstream: boolean
  defaultBranch: string | null
  /** PR/remote state for this repo's branch, when the forge knows any. */
  forge: ForgeStatusView | null
  /**
   * The ref this repo would sync against, and how far it is from it.
   *
   * Deliberately NOT the same measurement as `ahead`/`behind` above, which are
   * relative to the UPSTREAM and are therefore both zero on a freshly-created
   * workstream branch that tracks nothing. This is relative to whatever the
   * repo would actually sync to: its upstream when it has one, otherwise
   * `origin/<base>` - which is the only thing a brand-new branch can
   * meaningfully update from or reset to.
   */
  sync: RepoSyncTarget | null
}

/**
 * Where one repo would sync to, and what that would cost.
 *
 * `viaUpstream` is the distinction the UI has to draw: syncing to a tracked
 * upstream is "catch my branch up with itself on the server", while syncing to
 * a base branch is "rebase my life onto main" - same buttons, very different
 * promise, so the label has to name which one it is.
 */
export interface RepoSyncTarget {
  /** The ref, e.g. `origin/main`. */
  ref: string
  /** False when `ref` is the base branch rather than a tracked upstream. */
  viaUpstream: boolean
  ahead: number
  behind: number
  /** Uncommitted entries a reset would stash first. */
  changed: number
  /**
   * Whether a fast-forward can succeed. False once the branch has commits the
   * target doesn't: git would have to merge or rebase, and nothing here picks
   * one on the user's behalf.
   */
  canFastForward: boolean
}

/** What a sync did to ONE repo of a composite workstream. */
export interface RepoSyncResult {
  /** Folder name under the composite root, e.g. `backend`. */
  name: string
  ok: boolean
  error?: string
  /** The ref this repo synced to. */
  ref?: string
  /** False when it was already in sync and nothing moved. */
  updated?: boolean
  /** True when a reset parked this repo's uncommitted work in the stash. */
  stashed?: boolean
}

export interface CreateWorktreeInput {
  /** Any folder inside the repo (usually a session's project folder). */
  cwd: string
  mode: 'new' | 'fromBranch' | 'attach'
  /** Required for fromBranch/attach; omitted for `new` -> a generated name. */
  branch?: string
}

export interface CreateWorktreeResult {
  ok: boolean
  worktree?: WorktreeView
  /** True when an existing worktree was reused instead of a new one created. */
  attached?: boolean
  error?: string
}

/** What `worktrees.prune` found and (when not a dry run) removed. */
/** The result of a sync action (`forge.pull` / `forge.reset`). */
export interface SyncOutcome {
  ok: boolean
  error?: string
  /** The ref we synced to, e.g. `origin/main`. */
  upstream?: string
  /** False when the branch was already in sync and nothing moved. */
  updated?: boolean
  /**
   * Set by `reset` when it parked uncommitted work in the stash. The UI says so
   * out loud - a destructive action that silently hides the escape route is
   * indistinguishable from one that lost the work.
   */
  stashed?: boolean
}

/**
 * The result of a sync across every repo of a composite workstream.
 *
 * There is no single `ok` worth reporting when four repos are involved and one
 * of them failed, so this keeps the per-repo detail and lets the UI say "3 of
 * 4" rather than a boolean that is a lie in one direction or the other.
 */
export interface MultiSyncOutcome {
  /** One entry per repo, in display order. */
  repos: RepoSyncResult[]
  /**
   * Set only when the call could not run AT ALL (no session, mid-turn, git
   * missing). A per-repo failure is not this - it lives in `repos`.
   */
  error?: string
}

export interface PruneWorktreesResult {
  ok: boolean
  candidates: { path: string; branch: string | null }[]
  removed: string[]
  failed: { path: string; error: string }[]
  error?: string
}

/** An image attached to a user message, sent to vision-capable models. */
export interface ChatImage {
  /** Image as a data URL (data:image/png;base64,â€¦). */
  dataUrl: string
  /** MIME type, e.g. 'image/png'. */
  mediaType: string
  /** A delegated image must not be replayed to an unverified model. */
  forwarded?: boolean
}

/** A single chat-completion message sent to the model. */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  /** Images to send alongside the text (user messages only). */
  images?: ChatImage[]
  /**
   * Structured tool calls this assistant turn made (name + JSON-string args),
   * so multi-turn tool history survives instead of being flattened to text.
   * Each id pairs with a following `role:'tool'` message's `toolCallId`.
   */
  toolCalls?: { id: string; name: string; arguments: string }[]
  /** For `role:'tool'` messages â€” which assistant tool call this result answers. */
  toolCallId?: string
}

export interface LlmStartInput {
  requestId: string
  sessionId: string
  providerId: string
  model: string
  messages: ChatMessage[]
  /** Which primary agent to run (e.g. "build" or "plan"). Defaults to build. */
  agentId?: string
  /** Thinking effort for reasoning-capable models. */
  reasoningEffort?: ReasoningEffort
  /** Whether the model supports reasoning (gates sending the effort param). */
  reasoning?: boolean
  /** Effective context-window budget in tokens (drives large-context headers). */
  contextLimit?: number
  /** Bot speaking this turn, when it is not the session's own bot — a guest in a
   *  shared session. Drives the identity + role in the system prompt. */
  asBotId?: string
  /** Roxy explicitly answering inside a bot's private chat. */
  asHost?: boolean
}

export interface LlmResult {
  ok: boolean
  error?: string
}

/** One streamed step of an agent turn: prose text, or a tool call start/delta/end. */
export type LlmEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | {
      type: 'tool-start'
      callId: string
      tool: string
      title?: string
      input?: Record<string, unknown>
      /**
       * For a `task` call: the delegate's own session id.
       *
       * Carried beside `input` rather than inside it on purpose â€” `input` is
       * replayed verbatim as the model's `tool_calls` arguments on later turns
       * (see reconstructTurn), and an id the model never passed has no business
       * in its history. This is UI addressing: it's what lets the card's cancel
       * button name the one delegate to stop.
       */
      subChatId?: string
      /**
       * Whether this call can be cancelled on its own while it runs â€” resolved in
       * the harness from the tool catalog (`isInterruptibleTool`), which is the
       * only place that knows an MCP tool's runtime name.
       *
       * Sent rather than re-derived in the renderer so the button and the thing
       * it triggers can never disagree: one source, decided where the signal is
       * actually threaded. Beside `input` for the same reason `subChatId` is â€”
       * `input` is replayed verbatim as the model's tool_calls arguments, and
       * this is UI addressing the model never sent.
       */
      cancellable?: boolean
    }
  | { type: 'tool-delta'; callId: string; chunk: string }
  | {
      type: 'tool-end'
      callId: string
      output: string
      ok: boolean
      image?: string
      diff?: ToolDiff
    }
  /**
   * A subagent step addressed to its parent batch card. The outer event
   * identifies the batch; an inner tool-child identifies one child card.
   *
   * Wrapping (rather than prefixing child call ids and emitting them flat) keeps
   * the nesting explicit end-to-end: the fold knows a child event is a child, so
   * it can never be mistaken for a call the parent model made and replayed as
   * bogus tool history on the next turn.
   */
  | {
      type: 'tool-child'
      callId: string
      event: LlmChildEvent | { type: 'tool-child'; callId: string; event: LlmChildEvent }
    }

/** The subset of `LlmEvent` a subagent can emit â€” everything except further nesting. */
export type LlmChildEvent = Exclude<LlmEvent, { type: 'tool-child' }>

export interface LlmDelta {
  requestId: string
  event: LlmEvent
}

/**
 * One step of a subagent's turn, tagged with the SUB session's own id.
 *
 * The twin of `LlmDelta`'s `tool-child` wrapper, aimed the other way. That one
 * addresses the parent's `task` card (keyed by the parent's requestId + callId)
 * so the launching session shows the delegate working. This one addresses the
 * subagent's OWN session, so opening it mid-run streams live instead of sitting
 * on the seeded prompt until the run ends. Same events, two audiences.
 *
 * `run` frames bracket the stream so the renderer knows exactly when to open the
 * live bubble and when to drop it in favour of the persisted transcript.
 */
export type SubagentDelta = (
  | { subChatId: string; kind: 'event'; event: LlmChildEvent }
  | { subChatId: string; kind: 'run'; state: 'running' | 'completed' | 'error'; message?: Message }
) & { sequence: number }

/** A snapshot's sequence separates already-folded events from its live tail. */
export interface SubagentSnapshot {
  parts: MessagePart[]
  sequence: number
  activityStartedAt: number
}

/** A subagent run in flight, for restoring live state after a window (re)load. */
export interface SubagentRunView {
  subChatId: string
  parentChatId: string | null
  description: string
  subagentType: string
  /** True for a detached (`background: true`) run â€” it outlives its launching turn. */
  background: boolean
  startedAt: number
  /** Run start or latest tool start, used by the inactivity timer. */
  activityStartedAt: number
}

/**
 * main -> renderer: session rows changed in MAIN, with no renderer call to hang
 * a refresh off.
 *
 * `worktree_path`, `branch` and `dev_port` are written by the main process on
 * the turn path (lazy worktree materialization), so the renderer's copy is stale
 * from the moment the turn starts until something unrelated refetches. This is
 * the push that closes that window.
 */
export interface SessionsUpdated {
  /**
   * Why the rows changed. `worktree` is the one that needs more than a refetch:
   * the session just moved to a git path the renderer has never polled, so its
   * status map has no entry for it yet.
   */
  reason: 'worktree' | 'branch' | 'metadata'
  /** The sessions affected â€” usually one. */
  sessionIds: string[]
  /**
   * The session's git path after the change (its worktree, else its project
   * folder), so the renderer can prime `gitStatus` for a key it has never seen
   * instead of blanking the strip until the next poll tick.
   */
  statusKey?: string | null
}

/** A model offered by a provider, from its live catalog or models.dev. */
export interface ModelInfo {
  id: string
  name: string
  reasoning: boolean
  toolCall: boolean
  /** Affirmative input-image support; undefined means the catalog does not say. */
  imageInput?: boolean
  /**
   * The effort levels this model actually accepts, when the provider says so.
   * Undefined = unknown, so the full Low..Max ladder is offered and clamping
   * falls back to per-provider rules. An explicit list lets the picker hide
   * levels the model would reject, and lets the wire send one it accepts.
   * An empty list offers no effort override; Copilot then uses its server default.
   */
  reasoningEfforts?: ReasoningEffort[]
  /** Max input context window in tokens, when known. */
  contextLimit?: number
  /** Account-advertised input-budget tiers and default (Copilot billing metadata). */
  contextOptions?: number[]
  defaultContextLimit?: number
  supportedEndpoints?: string[]
  /** Max output tokens, when known. */
  outputLimit?: number
  /**
   * GitHub Copilot only: premium requests one prompt to this model spends
   * (0 = included in the plan, 1 = standard, 10 = Opus-class, ...).
   */
  premiumMultiplier?: number
  /** USD price per 1M tokens (from models.dev), when known â€” powers cost math. */
  cost?: ModelCost
}

/** Account catalog result; errors are safe, fixed codes rather than provider details. */
export interface ModelCatalogResult {
  models: ModelInfo[]
  error?: 'authentication' | 'unavailable'
}

export type ProviderVerificationError =
  | 'invalidKey'
  | 'forbidden'
  | 'invalidEndpoint'
  | 'rateLimited'
  | 'unavailable'
  | 'unsupported'

export type ConnectProviderResult =
  | { ok: true; provider: ConnectedProvider }
  | { ok: false; error: ProviderVerificationError }

/** USD price per 1,000,000 tokens, split by kind (as models.dev reports it). */
export interface ModelCost {
  /** Fresh input (prompt) tokens. */
  input?: number
  /** Output (completion) tokens. */
  output?: number
  /** Cache-read (cached input) tokens â€” usually far cheaper than `input`. */
  cacheRead?: number
  /** Cache-write tokens. */
  cacheWrite?: number
}

/** Navigation state of the Roxy browser, for the URL-bar toolbar. */
export interface BrowserState {
  url: string
  title: string
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
  devToolsOpen: boolean
}

/** One open tab in the Roxy browser, for the toolbar's tab strip. */
export interface BrowserTab {
  id: string
  title: string
  url: string
  active: boolean
}

export type BrowserProxyScheme = 'http' | 'https' | 'socks4' | 'socks5'

/** The dedicated proxy used only by the persistent Roxy browser partition. */
export interface BrowserProxyConfig {
  enabled: boolean
  scheme: BrowserProxyScheme
  host: string
  port: number
  username: string
  /** Passwords are never sent back to the renderer; this only reports whether one is saved. */
  hasPassword: boolean
}

/** A proxy edit. An omitted password preserves the encrypted password already on disk. */
export interface BrowserProxyInput {
  enabled: boolean
  scheme: BrowserProxyScheme
  host: string
  port: number
  username: string
  password?: string
  clearPassword?: boolean
}

export interface BrowserProxySaveResult {
  ok: boolean
  config: BrowserProxyConfig
  error?: string
}

/**
 * One cookie in the Cookie-Editor / EditThisCookie interchange shape - the
 * format the built-in cookie editor imports, exports and renders. It is that
 * extension's schema rather than Electron's so a blob copied out of Chrome
 * pastes in unchanged (and back out again).
 */
export interface CookieRow {
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  /** True when the cookie is bound to exactly `domain` (no subdomains). */
  hostOnly: boolean
  /** True for a session cookie - no expiry, dropped when the browser exits. */
  session: boolean
  sameSite: 'no_restriction' | 'lax' | 'strict' | 'unspecified'
  /** Seconds since epoch. Absent for session cookies. */
  expirationDate?: number
  /** Always "0" - carried only so exports match Cookie-Editor's output. */
  storeId: string
}

/** Outcome of a cookie JSON paste: how many landed, and why any didn't. */
export interface CookieImportResult {
  imported: number
  failed: number
  /** Capped at a handful, so a wholly-bad paste can't flood a toast. */
  errors: string[]
}

/** Auto-update lifecycle state (main -> renderer). */
export type UpdateState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'available'; version: string }
  | { status: 'not-available' }
  | { status: 'downloading'; percent: number }
  | { status: 'downloaded'; version: string }
  | { status: 'error'; message: string }

/** Snapshot returned by `updates.getState()`. */
export interface UpdateInfo {
  /** The running app version. */
  version: string
  /** False in dev/unpacked builds, where updates are inert. */
  packaged: boolean
  state: UpdateState
}

/**
 * Remote Workspace â€” take the running desktop session to a phone via roxy.gg.
 * The desktop stays authoritative (it runs the model + tools); the phone is a
 * thin remote control + live viewer paired through the relay.
 */

/** Lifecycle of the desktop's connection to the Remote Workspace relay. */
export type RemotePhase =
  | 'idle' // not sharing
  | 'starting' // minting the room + dialing the relay
  | 'live' // host socket connected; phones may pair
  | 'offline' // lost the relay; retrying with the same token
  | 'error' // gave up (see `error`)

/**
 * Sharing status pushed to the renderer (via `remote:state`) and returned by
 * start/stop/status. Holds everything the dialog needs: the safe URL + PIN to
 * show, which session is live, and the current phone count.
 */
export interface RemoteState {
  phase: RemotePhase
  /** Room id on roxy.gg (present once minted). */
  brokerId?: string
  /** Safe URL to open on the phone â€” guest token lives in the fragment. */
  url?: string
  /** PIN shown on the desktop; the phone must enter it to pair. */
  pin?: string
  /** The workspace session the phone is currently viewing (it can switch between all). */
  sessionId?: string
  /** Number of phones currently paired. */
  guests: number
  /** Epoch ms when the room/token expires. */
  expiresAt?: number
  /** Human-readable failure, when `phase === 'error'`. */
  error?: string
  /**
   * Bumped on every state change *and* on shared-session activity (a remote
   * prompt or reply landed), so the renderer can cheaply decide when to reload
   * the shared chat without diffing message lists.
   */
  rev: number
}

/** Which session to share when starting a Remote Workspace. */
export interface RemoteStartInput {
  sessionId: string
}

/**
 * A streamed step of a phone-driven turn, pushed to the desktop renderer (via
 * `remote:delta`) so the PC mirrors the reply token-by-token â€” exactly like a
 * local turn's `LlmDelta` â€” instead of only reloading from disk when it ends.
 * Tagged with `sessionId` (not a requestId) since the renderer keys the live
 * mirror by chat, and a phone turn isn't tied to a local llm request.
 *
 * `turn` frames bracket the stream so the desktop knows precisely when to open
 * the live bubble and when to drop it (queue edits also bump `remote:state`, so
 * turn boundaries can't be inferred from the rev alone).
 */
export type RemoteDelta =
  | { sessionId: string; kind: 'event'; event: LlmEvent }
  | { sessionId: string; kind: 'phase'; phase: 'starting' | 'running' }
  | {
      sessionId: string
      kind: 'turn'
      state: 'running' | 'idle'
      phase?: 'starting' | 'running'
      /** Durable prompt on start or reply on completion, available before live parts change. */
      message?: Message
      botId?: string
      botUsername?: string
    }

export type AutomationDelta = RemoteDelta & { sequence: number }

/** Outcome of exporting the portable config bundle (skills + MCP servers). */
export interface ConfigExportResult {
  /** True when a file was written; false when the user cancelled the dialog. */
  ok: boolean
  /** Absolute path the bundle was saved to (when ok). */
  path?: string
  skills: number
  mcpServers: number
  /** e.g. "3 skills, 2 MCP servers". */
  summary: string
  error?: string
}

/** Outcome of importing a portable config bundle from a file. */
export interface ConfigImportResult {
  /** True when at least one skill or server was applied; false on cancel/empty/error. */
  ok: boolean
  /** False specifically when the user cancelled the open dialog (not an error). */
  cancelled?: boolean
  /** Global skills written (replaced=true when one already existed). */
  skills: { name: string; replaced: boolean }[]
  /** MCP servers written (replaced=true when one already existed). */
  mcpServers: { id: string; replaced: boolean }[]
  /** Entries found but not applied, with a reason. */
  skipped: { name: string; reason: string }[]
  /** e.g. "Imported 3 skills and 2 MCP servers." */
  summary: string
  error?: string
}

export type WorktreeRootError = 'notAbsolute' | 'notWritable' | 'insideRepo' | 'validationFailed'

export type SetWorktreeRootResult =
  | { ok: true; settings: AppSettings }
  | { ok: false; error: WorktreeRootError }

export interface RoxyApi {
  hosting: import('./hosting').HostingApi
  animation: {
    installAlpine(): Promise<void>
    installBlocks(): Promise<void>
    demo(id: string, play: boolean): Promise<string>
    browse(query: string, cursor: number): Promise<AnimationPage>
    media(id: string, key: 'thumbnail' | 'preview'): Promise<string>
    library(): Promise<StyleCard[]>
    guide(id: string): Promise<string>
    importLibrary(): Promise<boolean>
    state(): Promise<AnimationState>
    update(patch: Partial<AnimationPreferences>): Promise<void>
    install(workshopOnly?: boolean): Promise<void>
    cancel(): Promise<void>
    onChanged(callback: (state: AnimationState) => void): () => void
  }
  cheat: {
    state(): Promise<CheatState>
    update(patch: Partial<CheatPreferences>): Promise<CheatResult>
    download(id: CheatSource): Promise<CheatResult>
    cancel(): Promise<void>
    onChanged(callback: (state: CheatState) => void): () => void
  }
  engineering: {
    state(): Promise<EngineeringState>
    install(
      id: EngineeringToolId,
      systemConsent?: boolean,
      repair?: boolean
    ): Promise<EngineeringResult>
    installAll(systemConsent?: boolean): Promise<EngineeringResult>
    update(patch: Partial<EngineeringPreferences>): Promise<EngineeringResult>
    cancel(): Promise<void>
    onChanged(callback: (state: EngineeringState) => void): () => void
  }
  narrete: {
    start(id: string, chatId: string): Promise<NarreteCaptureResult>
    cancel(id: string): Promise<void>
  }
  voice: {
    state(): Promise<VoiceState>
    update(patch: Partial<VoiceSettings>): Promise<VoiceResult<VoiceSettings>>
    devices(): Promise<VoiceResult<VoiceDevice[]>>
    privacy(): Promise<void>
    download(id: string): Promise<VoiceResult>
    cancelDownload(): Promise<void>
    remove(id: string): Promise<VoiceResult>
    start(recordingId: string, chatId: string): Promise<VoiceResult>
    stop(recordingId: string, finalize: boolean): Promise<void>
    onEvent(callback: (event: VoiceEvent) => void): () => void
  }
  bots: {
    list(): Promise<Bot[]>
    /** Reorder the bot strip; unlisted bots retain their order after the supplied ids. */
    reorder(ids: string[]): Promise<void>
    /** Omit the username to get a free one: a bot can be named in chat later. */
    create(username?: string): Promise<Bot>
    update(id: string, patch: { username?: string; instructions?: string }): Promise<Bot>
    remove(id: string): Promise<void>
    jobs(botId: string): Promise<BotJob[]>
    saveJob(input: BotJobInput, id?: string): Promise<BotJob>
    removeJob(id: string): Promise<void>
    /** Queue an extra run without changing the schedule or its remaining-run limit. */
    runJob(id: string): Promise<QueueItem>
    onChanged(callback: () => void): () => void
  }
  automation: {
    /** Main owns queued turns; renderers only mirror these events. */
    onDelta(callback: (payload: AutomationDelta) => void): () => void
    snapshot(): Promise<
      {
        sessionId: string
        parts: MessagePart[]
        sequence: number
        activityStartedAt: number
        phase?: 'starting' | 'running'
        botId?: string
        botUsername?: string
      }[]
    >
    onChanged(callback: (chatId: string) => void): () => void
    wake(): Promise<void>
  }
  settings: {
    getAll(): Promise<AppSettings>
    setActiveProvider(providerId: string, model: string | null): Promise<AppSettings>
    /** Remember the last-used mode, so the next NEW session opens in it. */
    setActiveAgent(agentId: string): Promise<AppSettings>
    setReasoningEffort(level: ReasoningEffort): Promise<AppSettings>
    setContextLimit(limit: number | null): Promise<AppSettings>
    setAutoWorkstream(enabled: boolean): Promise<AppSettings>
    setFreshWorkstream(enabled: boolean): Promise<AppSettings>
    setWorktreeSetupCommand(command: string): Promise<AppSettings>
    setBranchPrefix(prefix: string): Promise<AppSettings>
    /** Notify when a turn finishes: chime + OS toast, or nothing. */
    setNotifyOnComplete(enabled: boolean): Promise<AppSettings>
    setNarreteEnabled(enabled: boolean): Promise<AppSettings>
    /** Only changes where future worktrees are created; never moves existing ones. */
    setWorktreeRoot(dir: string | null): Promise<SetWorktreeRootResult>
    defaultWorktreeRoot(): Promise<string>
    /** Set the UI language. An unknown code falls back to English. */
    setLanguage(language: Language): Promise<AppSettings>
    setMotion(motion: MotionPreference): Promise<AppSettings>
    /** Keep the app and its browser toolbar in sync; never changes OS preferences. */
    onMotionChanged(callback: (motion: MotionPreference) => void): () => void
    completeOnboarding(): Promise<AppSettings>
    reset(): Promise<void>
    /**
     * Whether anonymous usage tracking is on. Deliberately NOT part of
     * `AppSettings`: the flag is stored outside the database so a factory reset
     * can't silently opt someone back in. Both calls return the resulting state.
     */
    getTelemetry(): Promise<boolean>
    setTelemetry(enabled: boolean): Promise<boolean>
  }
  notifications: {
    soundLibrary(): Promise<NotificationSoundLibrary>
    importSound(): Promise<NotificationSoundResult>
    selectSound(id: string | null): Promise<NotificationSoundResult>
    deleteSound(id: string): Promise<NotificationSoundResult>
    /** Omit id for the saved selection; null explicitly requests the bundled sound. */
    soundAudio(id?: string | null): Promise<string | null>
    onSoundsChanged(callback: (state: NotificationSoundLibrary) => void): () => void
    /**
     * Post a native OS toast for session `chatId`. All strings arrive already
     * translated: main has no i18next instance, so the renderer resolves them
     * before calling.
     */
    toast(title: string, subtitle: string, body: string, chatId: string): Promise<void>
    /** Collect a click that reopened the window, before selecting the initial chat. */
    takePendingActivation(): Promise<string | null>
    /**
     * Subscribe to toast clicks; returns an unsubscribe fn. The payload is the
     * session id the toast was posted for, so the UI can open it.
     */
    onActivated(callback: (chatId: string) => void): () => void
  }
  providers: {
    listConnected(): Promise<ConnectedProvider[]>
    connect(input: ConnectProviderInput): Promise<ConnectProviderResult>
    disconnect(id: string): Promise<void>
    rename(id: string, name: string): Promise<ConnectedProvider>
    /** Reorder connected providers; `ids` is the full Settings list, top-to-bottom. */
    reorder(ids: string[]): Promise<void>
  }
  chats: {
    list(): Promise<Chat[]>
    create(input?: CreateChatInput): Promise<Chat>
    /**
     * Copy a session's transcript + context into a NEW session, so a line of
     * work can branch without re-explaining itself. The source is untouched.
     */
    fork(id: string, input?: ForkChatInput): Promise<Chat>
    rename(id: string, title: string): Promise<void>
    remove(id: string): Promise<void>
    /** Pin part of one session's inference config (model / mode / effort / context). */
    setConfig(id: string, patch: SessionConfigPatch): Promise<Chat>
    /** Reorder a project's sessions; `ids` is the full project session list, top-to-bottom. */
    reorder(workspacePath: string | null, ids: string[]): Promise<void>
    /**
     * Subscribe to session rows changed by MAIN with no renderer call behind
     * them â€” a worktree materialized on the first turn, a branch renamed under
     * it. Returns an unsubscribe fn.
     */
    onUpdated(callback: (payload: SessionsUpdated) => void): () => void
  }
  projects: {
    /** Workspace paths in sidebar display order, top â†’ bottom. */
    listOrder(): Promise<string[]>
    /** Persist the project order; `paths` is the full list, top â†’ bottom. */
    reorder(paths: string[]): Promise<void>
  }
  messages: {
    list(chatId: string): Promise<Message[]>
    add(input: AddMessageInput): Promise<Message>
  }
  integrations: {
    list(): Promise<IntegrationConnection[]>
    setEnabled(id: string, enabled: boolean): Promise<void>
  }
  catalog: CatalogApi
  mcpTunnel: {
    status(): Promise<McpTunnelState>
    start(): Promise<McpTunnelState>
    stop(): Promise<McpTunnelState>
    copyToken(): Promise<void>
    onState(callback: (state: McpTunnelState) => void): () => void
  }
  mcp: {
    /** List configured MCP servers merged with their live connection status. */
    list(): Promise<McpServerView[]>
    /** Create or replace a server entry (persisted; connects lazily on next turn). */
    upsert(input: UpsertMcpServerInput): Promise<McpServerView[]>
    /** Delete a server entry and close any open connection. */
    remove(id: string): Promise<McpServerView[]>
    /** Enable/disable a server; disabling closes its connection. */
    setEnabled(id: string, enabled: boolean): Promise<McpServerView[]>
    /** Force a fresh connection attempt (to validate config); returns updated list. */
    reconnect(id: string): Promise<McpServerView[]>
  }
  skills: {
    readRaw(name: string, cwd?: string): Promise<{ text: string; location: string }>
    saveRaw(
      input: { name: string; text: string; expectedText: string; location: string },
      cwd?: string
    ): Promise<SkillView[]>
    /** Discovered SKILL.md skills (workspace when a cwd is given, else the user's global skills). */
    list(cwd?: string): Promise<SkillView[]>
    /** Re-scan from disk (drops the cache) and return the fresh list. */
    refresh(cwd?: string): Promise<SkillView[]>
    /** Read one skill in full (including its body) for editing; null if not found. */
    read(name: string, cwd?: string): Promise<SkillDetail | null>
    /** Create a new skill on disk; returns the updated list. Rejects duplicate names. */
    create(input: SkillWriteInput, cwd?: string): Promise<SkillView[]>
    /** Edit an existing skill (omitted fields are kept); returns the updated list. */
    update(input: SkillWriteInput, cwd?: string): Promise<SkillView[]>
    /** Delete a skill by name; returns the updated list. */
    remove(name: string, cwd?: string): Promise<SkillView[]>
    /**
     * Install skill(s) from a remote source â€” a GitHub `owner/repo`, a github.com
     * URL, or a direct SKILL.md URL (Roxy's in-app `npx skills add`). Writes global
     * skills by default (or workspace when a cwd is given).
     */
    install(source: string, cwd?: string): Promise<SkillInstallResult>
  }
  background: {
    listCustom(): Promise<WallpaperResult<CustomBackground[]>>
    applyCustom(id: string): Promise<BackgroundResult>
    deleteCustom(id: string): Promise<BackgroundResult>
    renameCustom(id: string, title: string): Promise<BackgroundResult>
    thumbnail(id: string, sha256: string): Promise<WallpaperResult<string>>
    preview(id: string): Promise<WallpaperResult<string | null>>
    previewCustom(id: string): Promise<WallpaperResult<string | null>>
    search(input: WallpaperQuery): Promise<WallpaperResult<WallpaperPage>>
    applyCatalog(id: string): Promise<WallpaperResult<BackgroundResult | null>>
    submit(input: WallpaperSubmitRequest): Promise<WallpaperResult<{ id: string }>>
    get(): Promise<BackgroundState>
    /** Native picker; cancellation returns null without changing anything. */
    choose(): Promise<BackgroundResult | null>
    remove(): Promise<BackgroundResult>
    update(settings: Partial<BackgroundSettings>): Promise<BackgroundResult>
    onChanged(callback: (state: BackgroundState) => void): () => void
  }
  themes: {
    /** Built-in themes followed by user themes found on disk. */
    list(): Promise<ThemeListResult>
    /** Re-scan the theme directories (drops the cache) and return the fresh list. */
    refresh(): Promise<ThemeListResult>
    /** A theme's raw JSON source, for the editor. Null if it doesn't exist. */
    read(id: string): Promise<string | null>
    /**
     * The CSS custom properties for a theme, ready to apply. Passing null
     * resolves whichever theme is currently active.
     */
    resolve(id?: string | null): Promise<ResolvedTheme>
    /** Validate and write a theme's JSON. Returns errors rather than throwing. */
    save(id: string, source: string): Promise<ThemeSaveResult>
    /** Create a new theme, or duplicate rom, under a fresh id. */
    create(input: { name: string; from?: string }): Promise<ThemeSaveResult>
    /** Delete a user theme; built-ins are protected. */
    remove(id: string): Promise<ThemeSaveResult>
    /**
     * Show a theme's folder in the OS file manager. Pass an empty id to open
     * the themes directory itself (a built-in has no file to reveal).
     */
    reveal(id: string): Promise<void>
    /** Persist the active theme and broadcast it to every window. */
    setActive(id: string): Promise<ResolvedTheme>
    /**
     * Subscribe to theme changes made elsewhere -- another window switching
     * theme, or a save that re-resolves the active one. Returns an unsubscribe fn.
     */
    onChanged(callback: (theme: ResolvedTheme) => void): () => void
  }
  system: {
    getVersions(): Promise<AppVersions>
    openExternal(url: string): Promise<void>
  }
  /**
   * The right-click editing menu's main-process half. The menu itself is drawn
   * in React (see components/AppContextMenu.tsx) so it matches the app; these
   * two calls are the parts a renderer cannot do for itself.
   */
  clipboard: {
    /**
     * Whether Paste has anything to offer. Read in main because
     * `navigator.clipboard.read()` triggers a permission prompt and can reject,
     * and a menu is not worth a permission dialog.
     */
    hasContent(): Promise<boolean>
    /**
     * Run one command against the focused element as a native editing command,
     * so the field's own undo stack and input events stay consistent with what
     * the keyboard shortcut would have done.
     */
    exec(action: ClipboardAction, linkUrl?: string): Promise<void>
  }
  updates: {
    /** Manually trigger an update check. */
    check(): Promise<void>
    /** Quit and install a downloaded update. */
    install(): Promise<void>
    /** The running version + the latest known update state. */
    getState(): Promise<UpdateInfo>
    /** Subscribe to update-status changes; returns an unsubscribe fn. */
    onStatus(callback: (state: UpdateState) => void): () => void
  }
  copilot: {
    needsReauthentication(connectionId?: string): Promise<boolean>
    start(): Promise<DeviceFlowStart>
    poll(deviceCode: string, interval: number, connectionId?: string): Promise<ConnectedProvider>
  }
  /**
   * The CLIProxyAPI sidecar behind the subscription providers (ChatGPT/Codex and
   * Google Gemini). The main process owns the binary + process; the renderer
   * only drives sign-in and reflects status.
   *
   * ONE process serves both providers, so `status()` is global while everything
   * account-shaped is scoped by provider id. `accountsFor(state, providerId)`
   * from `@shared/cliproxy` is how a panel narrows the shared state to its own.
   */
  cliproxy: {
    /** Current install/run state, reconciled against what is on disk. */
    status(): Promise<CliProxyState>
    /**
     * Run one provider's whole sign-in: install + start the sidecar if needed,
     * open its OAuth page in the user's browser, wait for the callback, then
     * connect an account. `providerId` is the catalog seed; optional
     * `connectionId` reconnects an existing account instead of adding one.
     */
    login(providerId: string, connectionId?: string): Promise<CliProxyLoginResult>
    /**
     * Sign one account out by deleting its bound token file. `providerId` is
     * the connection ID; sibling accounts remain connected.
     */
    signOut(providerId: string, file: string): Promise<CliProxyState>
    /** Stop the local proxy (keeps the install and the signed-in accounts). */
    stop(): Promise<CliProxyState>
    /**
     * Remaining allowance for one subscription connection (a sidecar account
     * or GitHub Copilot), read from the upstream's own usage endpoint. Cached
     * for a minute unless `force`.
     */
    quota(connectionId: string, force?: boolean): Promise<ConnectionQuota>
    /**
     * Install from an archive the user downloaded themselves, for networks that
     * block or rewrite the download. Opens a file picker; the archive still has
     * to match the pinned release's checksum.
     */
    installFromFile(): Promise<CliProxyState>
    /** Subscribe to sidecar state pushes; returns an unsubscribe fn. */
    onState(callback: (state: CliProxyState) => void): () => void
  }
  dialog: {
    openWorkspace(): Promise<string | null>
    /** Pick a parent folder and return its dedicated roxy subfolder for validation and creation. */
    pickWorktreeRoot(): Promise<string | null>
  }
  config: {
    /** Export global skills + MCP configs to a file chosen via a save dialog. */
    export(): Promise<ConfigExportResult>
    /** Import a config bundle chosen via an open dialog (overwrites by name/id). */
    import(): Promise<ConfigImportResult>
  }
  workspace: WorkspaceInspectorApi
  tools: {
    run(sessionId: string, name: string, input: Record<string, unknown>): Promise<ToolResult>
    /**
     * Cancel ONE tool call that is running right now, without stopping the turn
     * around it. Resolves false when nothing was running for that call id â€” it
     * finished between the click and the call â€” which the UI uses to avoid
     * pretending it did something.
     */
    cancel(callId: string): Promise<boolean>
  }
  queue: {
    list(chatId: string): Promise<QueueItem[]>
    add(
      chatId: string,
      content: string,
      images?: QueueImage[],
      options?: QueueAddOptions
    ): Promise<QueueItem>
    remove(id: string): Promise<void>
    /** Reorder a chat's queue; `ids` is the full queue front-to-back. */
    reorder(chatId: string, ids: string[]): Promise<void>
    /** Edit a queued item in place â€” new text + images, same queue position. */
    update(id: string, content: string, images?: QueueImage[]): Promise<QueueItem | undefined>
  }
  usage: {
    /** The token-usage + cost dashboard payload for the last 30 days. */
    stats(): Promise<UsageStats>
  }
  activity: {
    /** Per-day agent activity (assistant turns) for the Settings contribution graph. */
    stats(): Promise<ActivityStats>
  }
  llm: {
    /** Stream a completion; text deltas arrive via onDelta. Resolves when done. */
    start(input: LlmStartInput): Promise<LlmResult>
    /** Release the local turn only after its renderer has persisted the transcript. */
    finish(requestId: string): Promise<void>
    abort(requestId: string): Promise<void>
    /**
     * Stop everything in flight for a session â€” the streaming turn, any
     * compaction running ahead of it, and every subagent it spawned. Works even
     * before a requestId exists, which `abort` cannot.
     */
    abortSession(sessionId: string): Promise<void>
    onDelta(callback: (payload: LlmDelta) => void): () => void
  }
  subagents: {
    /**
     * Live parts of a subagent already mid-run, for a window that opens its
     * session halfway through. Null when nothing is running for that id (its
     * persisted transcript is then the truth).
     */
    snapshot(subChatId: string): Promise<SubagentSnapshot | null>
    /** Every subagent currently running â€” restores live state after a window reload. */
    listRunning(): Promise<SubagentRunView[]>
    /**
     * Cancel ONE running subagent, foreground or background, without touching
     * the turn that spawned it. Resolves false when nothing was running for that
     * id (it finished between the click and the call).
     */
    cancel(subChatId: string): Promise<boolean>
    /**
     * Subscribe to a subagent's own live stream, keyed by ITS session id, so its
     * individual chat view streams like any other. Returns an unsubscribe fn.
     */
    onDelta(callback: (payload: SubagentDelta) => void): () => void
  }
  models: {
    /** Live account-aware model catalog, with safe discovery failure codes. */
    list(providerId: string): Promise<ModelCatalogResult>
    /** Last 5 distinct model picks for a provider, newest first. */
    recent(providerId: string): Promise<{ model: string; usedAt: number }[]>
    /** Every model the user has hidden, across every provider. */
    hidden(): Promise<{ providerId: string; model: string }[]>
    /** Hide/show one model in the picker. */
    setHidden(providerId: string, model: string, hidden: boolean): Promise<void>
    /** Replace one provider's entire hidden set (Hide all / Show all). */
    setProviderHidden(providerId: string, models: string[]): Promise<void>
  }
  context: {
    /** Summarize a chat's history into a compaction summary; returns the chat. */
    compact(chatId: string, providerId: string, model: string): Promise<Chat>
    /** Load project instruction files (AGENTS.md/CLAUDE.md/CONTEXT.md) for a cwd. */
    instructions(cwd: string): Promise<string[]>
  }
  browser: {
    /** Open/focus the browser window (optionally navigating to a URL). */
    open(url?: string): Promise<void>
    navigate(url: string): Promise<void>
    back(): Promise<void>
    forward(): Promise<void>
    reload(): Promise<void>
    stop(): Promise<void>
    /** Toggle Chromium DevTools for the active page, not the browser toolbar. */
    toggleDevTools(): Promise<void>
    /** Open the active page's DevTools in element-picker mode. */
    inspectElement(): Promise<void>
    /** Open a new tab (optionally at a URL) and make it active. */
    newTab(url?: string): Promise<void>
    closeTab(id: string): Promise<void>
    activateTab(id: string): Promise<void>
    /** Reorder a tab to a new index in the strip (drag-to-reorder). */
    moveTab(id: string, toIndex: number): Promise<void>
    /**
     * Reserve N px of window for the chrome so a chrome panel can cover the
     * page; pass 0 to restore the normal toolbar height. Only meaningful from
     * inside the browser window itself.
     */
    setChromeHeight(height: number): Promise<void>
    /** Read/update the proxy for the dedicated browser partition only. */
    getProxy(): Promise<BrowserProxyConfig>
    setProxy(input: BrowserProxyInput): Promise<BrowserProxySaveResult>
    onProxyChanged(callback: (config: BrowserProxyConfig) => void): () => void
    /** Subscribe to the browser toolbar's navigation state; returns an unsubscribe fn. */
    onState(callback: (state: BrowserState) => void): () => void
    /** Subscribe to the open tab list; returns an unsubscribe fn. */
    onTabs(callback: (tabs: BrowserTab[]) => void): () => void
  }
  /**
   * The built-in cookie editor for the Roxy browser - what the Cookie-Editor
   * extension does, against the browser's own persisted partition. Every shape
   * here is Cookie-Editor's interchange format, so exports paste into Chrome
   * and Chrome's exports paste in here.
   */
  cookies: {
    /** Cookies for a URL's whole domain chain, or the entire jar when omitted. */
    list(url?: string): Promise<CookieRow[]>
    /** Create or overwrite one cookie. Resolves to an error string, or null on success. */
    set(row: Partial<CookieRow>): Promise<string | null>
    remove(row: Pick<CookieRow, 'name' | 'domain' | 'path' | 'secure'>): Promise<void>
    /** Delete every cookie under a host, or the whole jar. Resolves to the count removed. */
    clear(host?: string): Promise<number>
    /** Import a Cookie-Editor / EditThisCookie JSON blob. Rejects only on malformed JSON. */
    importJson(text: string): Promise<CookieImportResult>
  }
  services: {
    /** Background processes owned by a session (includes its subagents'). */
    list(sessionId: string): Promise<ServiceView[]>
    /** Full buffered output for the log view (does NOT move the agent's cursor). */
    output(sessionId: string, id: string): Promise<string>
    /** Stop a service (kills the whole process tree on Windows). */
    stop(sessionId: string, id: string): Promise<{ ok: boolean; error?: string }>
    /** Stop and re-run the same command in the same cwd. */
    restart(sessionId: string, id: string): Promise<{ ok: boolean; id?: string; error?: string }>
    /** Open this session's OWN browser window at a service's localhost URL. */
    open(sessionId: string, port: number): Promise<void>
  }
  /**
   * The git HOST behind `origin` - GitHub, Azure DevOps, GitLab or Bitbucket.
   * Named "forge" because `remote` already means the roxy.gg phone relay here.
   */
  forge: {
    /**
     * Branch state, local + remote, in one call. Returns instantly with git
     * state; pull-request data is served from cache and refreshed in the
     * background, so a 5s poll never waits on the network. `force` waits.
     */
    status(cwd: string, force?: boolean): Promise<ForgeStatusView>
    /** Push the current branch to origin, setting upstream when it has none. */
    push(cwd: string): Promise<{ ok: boolean; error?: string }>
    /**
     * Fast-forward the branch onto its upstream. Never merges or rebases: when
     * the branch has local commits git refuses and nothing is touched.
     */
    pull(cwd: string): Promise<SyncOutcome>
    /**
     * Hard-reset the branch onto its upstream, stashing uncommitted work first
     * (including untracked files) so nothing is unrecoverable.
     */
    reset(cwd: string): Promise<SyncOutcome>
    /**
     * Update EVERY repo of a multi-repo session, in one call.
     *
     * Takes a SESSION id rather than a path for the same reason
     * `git.statusMulti` does: the composite root is not a repository, so there
     * is nothing at that path to act on - the session's `repos` links are the
     * only record of where its checkouts are.
     *
     * Repos are independent, so one failure never stops the rest: the result
     * carries a per-repo outcome and the caller reports the mix.
     */
    pullMulti(sessionId: string): Promise<MultiSyncOutcome>
    /** Reset EVERY repo of a multi-repo session. See `pullMulti`. */
    resetMulti(sessionId: string): Promise<MultiSyncOutcome>
    /**
     * Push EVERY repo of a multi-repo session.
     *
     * The counterpart of `push` for a composite workstream, and not optional:
     * pushing one repo of four leaves the work unpublished and the chip
     * unchanged, which reads as a button that did nothing.
     */
    pushMulti(sessionId: string): Promise<MultiSyncOutcome>
    /** The host's "create a pull request" URL, pre-filled for this branch. */
    createUrl(cwd: string): Promise<string | null>
    /**
     * Git hosts this user's projects use, with live connection state read from
     * git's credential helper. Not a list of "accounts Roxy owns" - Roxy owns
     * none; this is a view of what git already has.
     */
    listHosts(): Promise<ForgeHostView[]>
    /** Record which software an unrecognised host runs (null clears it). */
    setHostKind(host: string, kind: ForgeKind | null): Promise<void>
  }
  git: {
    /** Whether a usable `git` binary exists (probed once, cached). */
    available(): Promise<boolean>
    /** Repo/branch/dirty/ahead-behind for a folder. `isRepo:false` when it isn't one. */
    status(cwd: string): Promise<GitStatusView>
    /**
     * Per-repo status for a MULTI-REPO session, one entry per live repo.
     *
     * Separate from `status` rather than folded into it because a composite
     * root is not a repository: `status` correctly reports `isRepo:false`
     * there, and answering properly needs the session's `repos` links to know
     * where to look — which is why this takes a session id, not a path.
     * Returns [] for a single-repo session, so every caller's "is this
     * composite" check is a length test.
     */
    statusMulti(sessionId: string): Promise<RepoStatusView[]>
    /**
     * How a PROJECT FOLDER relates to git, for decisions made before a session
     * exists (auto-workstream at create time).
     *
     * `layout: 'multi'` is the case `status()` cannot express: the folder is
     * not a repository, so `isRepo` is false there, yet it holds several and a
     * workstream is both possible and wanted.
     */
    projectRepos(workspacePath: string): Promise<{ layout: RepoLayout; names: string[] }>
    /** Local + origin branches, deduped and sorted. */
    branches(cwd: string): Promise<string[]>
    /** Live worktrees for the repo containing `cwd` (stale records dropped). */
    worktrees(cwd: string): Promise<WorktreeView[]>
    /** Create (or attach to) a worktree. */
    createWorktree(input: CreateWorktreeInput): Promise<CreateWorktreeResult>
    /** Remove a worktree directory and prune git's record of it. */
    removeWorktree(path: string, force?: boolean): Promise<{ ok: boolean; error?: string }>
    /**
     * Rename a session's workstream branch. Safe while checked out â€” git
     * rewrites the worktree's HEAD in place, leaving uncommitted work alone.
     */
    renameBranch(sessionId: string, to: string): Promise<{ ok: boolean; error?: string }>
    /**
     * Find worktrees no session points at. Reports by default; pass
     * `dryRun:false` to actually delete them.
     */
    pruneWorktrees(cwd: string, dryRun?: boolean): Promise<PruneWorktreesResult>
  }
  remote: {
    /** Mint a room on roxy.gg + open the host relay socket for a session. */
    start(input: RemoteStartInput): Promise<RemoteState>
    /** Tear down the room + revoke the tokens (Stop sharing). */
    stop(): Promise<RemoteState>
    /** Current sharing status. */
    status(): Promise<RemoteState>
    /** Subscribe to sharing status changes; returns an unsubscribe fn. */
    onState(callback: (state: RemoteState) => void): () => void
    /**
     * Subscribe to streamed events from a phone-driven turn, so the desktop can
     * mirror the reply live (token-by-token) instead of only on turn end.
     * Returns an unsubscribe fn.
     */
    onDelta(callback: (payload: RemoteDelta) => void): () => void
  }
}
