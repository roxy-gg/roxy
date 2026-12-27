/** IPC channel names shared by the preload bridge and the main-process handlers. */
export const CHANNELS = {
  hostingList: 'hosting:list',
  hostingSubscriptions: 'hosting:subscriptions',
  hostingPair: 'hosting:pair',
  hostingForget: 'hosting:forget',
  hostingCall: 'hosting:call',
  cheatState: 'cheat:state',
  cheatChanged: 'cheat:changed',
  cheatUpdate: 'cheat:update',
  cheatDownload: 'cheat:download',
  cheatCancel: 'cheat:cancel',
  animationState: 'animation:state',
  animationDemo: 'animation:demo',
  animationBrowse: 'animation:browse',
  animationMedia: 'animation:media',
  animationLibrary: 'animation:library',
  animationGuide: 'animation:guide',
  animationImport: 'animation:import',
  animationUpdate: 'animation:update',
  animationInstall: 'animation:install',
  blockInstall: 'animation:blocks:install',
  alpineInstall: 'animation:alpine:install',
  animationCancel: 'animation:cancel',
  animationChanged: 'animation:changed',
  engineeringState: 'engineering:state',
  engineeringChanged: 'engineering:changed',
  engineeringInstall: 'engineering:install',
  engineeringInstallAll: 'engineering:installAll',
  engineeringUpdate: 'engineering:update',
  engineeringCancel: 'engineering:cancel',
  narreteStart: 'narrete:start',
  narreteState: 'narrete:state',
  narreteReady: 'narrete:ready',
  narreteLayout: 'narrete:layout',
  narreteDrag: 'narrete:drag',
  narreteRefresh: 'narrete:refresh',
  narreteSubmit: 'narrete:submit',
  narreteReset: 'narrete:reset',
  narreteCancel: 'narrete:cancel',
  settingsSetNarreteEnabled: 'settings:setNarreteEnabled',
  voiceState: 'voice:state',
  voiceEvent: 'voice:event',
  voiceUpdate: 'voice:update',
  voiceDevices: 'voice:devices',
  voicePrivacy: 'voice:privacy',
  voiceDownload: 'voice:download',
  voiceCancelDownload: 'voice:cancelDownload',
  voiceRemove: 'voice:remove',
  voiceStart: 'voice:start',
  voiceStop: 'voice:stop',
  botsList: 'bots:list',
  botsReorder: 'bots:reorder',
  botsCreate: 'bots:create',
  botsUpdate: 'bots:update',
  botsRemove: 'bots:remove',
  botsJobs: 'bots:jobs',
  botsSaveJob: 'bots:saveJob',
  botsRemoveJob: 'bots:removeJob',
  botsRunJob: 'bots:runJob',
  botsChanged: 'bots:changed',
  automationDelta: 'automation:delta',
  automationSnapshot: 'automation:snapshot',
  automationChanged: 'automation:changed',
  automationWake: 'automation:wake',
  settingsGetAll: 'settings:getAll',
  settingsSetActiveProvider: 'settings:setActiveProvider',
  settingsSetActiveAgent: 'settings:setActiveAgent',
  settingsSetReasoningEffort: 'settings:setReasoningEffort',
  settingsSetContextLimit: 'settings:setContextLimit',
  settingsSetAutoWorkstream: 'settings:setAutoWorkstream',
  settingsSetFreshWorkstream: 'settings:setFreshWorkstream',
  settingsSetWorktreeSetupCommand: 'settings:setWorktreeSetupCommand',
  settingsSetBranchPrefix: 'settings:setBranchPrefix',
  settingsSetWorktreeRoot: 'settings:setWorktreeRoot',
  settingsDefaultWorktreeRoot: 'settings:defaultWorktreeRoot',
  settingsSetLanguage: 'settings:setLanguage',
  settingsSetMotion: 'settings:setMotion',
  settingsMotionChanged: 'settings:motionChanged',
  settingsSetNotifyOnComplete: 'settings:setNotifyOnComplete',
  settingsCompleteOnboarding: 'settings:completeOnboarding',
  settingsReset: 'settings:reset',
  // Anonymous usage tracking. Its own pair of channels rather than a field on
  // AppSettings: the flag lives in a file outside the database, so opting out
  // survives a factory reset (which wipes the settings table).
  settingsGetTelemetry: 'settings:getTelemetry',
  settingsSetTelemetry: 'settings:setTelemetry',

  /**
   * Turn-completion notifications. Only the toast crosses IPC: main posts it
   * because main alone can focus the window when it is clicked. The sound is
   * played wholly in the renderer, which is where the audio output is.
   */
  notifyToast: 'notify:toast',
  /** Main -> renderer: the toast for this session id was clicked. */
  notifyActivated: 'notify:activated',
  /**
   * Renderer -> main: hand me the session id of a toast that was clicked
   * before I existed. macOS keeps the app alive with every window closed, so
   * a click can land with no renderer to push it to.
   */
  notifyTakePending: 'notify:takePending',
  notifySoundsGet: 'notify:soundsGet',
  notifySoundsImport: 'notify:soundsImport',
  notifySoundsSelect: 'notify:soundsSelect',
  notifySoundsDelete: 'notify:soundsDelete',
  notifySoundsAudio: 'notify:soundsAudio',
  notifySoundsChanged: 'notify:soundsChanged',

  providersList: 'providers:listConnected',
  providersConnect: 'providers:connect',
  providersDisconnect: 'providers:disconnect',
  providersRename: 'providers:rename',
  providersReorder: 'providers:reorder',

  chatsList: 'chats:list',
  chatsCreate: 'chats:create',
  /** Copy a session's history into a new session (see repo.forkChat). */
  chatsFork: 'chats:fork',
  chatsRename: 'chats:rename',
  chatsRemove: 'chats:remove',
  chatsReorder: 'chats:reorder',
  /** Pin part of a single session's inference config (model/mode/effort/context). */
  chatsSetConfig: 'chats:setConfig',
  /**
   * main -> renderer: a session row changed in MAIN, with no renderer call to
   * hang a refresh off. The only source of truth for `worktree_path` / `branch`
   * / `dev_port` is the main process, and it writes them mid-turn (lazy worktree
   * materialization) â€” so without this push the workstream strip keeps claiming
   * "(pending) / branch pending" until something unrelated happens to refetch.
   */
  chatsUpdated: 'chats:updated',

  /** Project (workspace) display order â€” read + drag-to-reorder. */
  projectsListOrder: 'projects:listOrder',
  projectsReorder: 'projects:reorder',

  messagesList: 'messages:list',
  messagesAdd: 'messages:add',

  integrationsList: 'integrations:list',
  integrationsSetEnabled: 'integrations:setEnabled',

  mcpList: 'mcp:list',
  tunnelStatus: 'mcpTunnel:status',
  tunnelStart: 'mcpTunnel:start',
  tunnelStop: 'mcpTunnel:stop',
  tunnelCopy: 'mcpTunnel:copyToken',
  tunnelState: 'mcpTunnel:state',
  mcpUpsert: 'mcp:upsert',
  mcpRemove: 'mcp:remove',
  mcpSetEnabled: 'mcp:setEnabled',
  mcpReconnect: 'mcp:reconnect',

  skillsList: 'skills:list',
  skillsRefresh: 'skills:refresh',
  skillsRead: 'skills:read',
  skillsReadRaw: 'skills:readRaw',
  skillsSaveRaw: 'skills:saveRaw',
  skillsCreate: 'skills:create',
  skillsUpdate: 'skills:update',
  skillsRemove: 'skills:remove',
  skillsInstall: 'skills:install',

  catalogSearch: 'catalog:search',
  catalogSkillDetail: 'catalog:skillDetail',
  catalogInstallSkill: 'catalog:installSkill',
  catalogMcpSetup: 'catalog:mcpSetup',
  catalogInstallMcp: 'catalog:installMcp',

  /**
   * Themes -- user-authored `theme.json` files that re-point the app's CSS
   * custom properties. `themesResolve` returns the properties to set on the
   * root element, which is what actually restyles the UI.
   */
  backgroundGet: 'background:get',
  backgroundListCustom: 'background:list-custom',
  backgroundApplyCustom: 'background:apply-custom',
  backgroundDeleteCustom: 'background:delete-custom',
  backgroundRenameCustom: 'background:rename-custom',
  backgroundSearch: 'background:search',
  backgroundThumbnail: 'background:thumbnail',
  backgroundPreview: 'background:preview',
  backgroundPreviewCustom: 'background:preview-custom',
  backgroundApplyCatalog: 'background:apply-catalog',
  backgroundSubmit: 'background:submit',
  backgroundChoose: 'background:choose',
  backgroundRemove: 'background:remove',
  backgroundUpdate: 'background:update',
  backgroundChanged: 'background:changed',

  themesList: 'themes:list',
  themesRefresh: 'themes:refresh',
  themesRead: 'themes:read',
  themesResolve: 'themes:resolve',
  themesSave: 'themes:save',
  themesCreate: 'themes:create',
  themesRemove: 'themes:remove',
  themesReveal: 'themes:reveal',
  /** Persist the active theme; also broadcasts so every window follows. */
  themesSetActive: 'themes:setActive',
  /** main -> renderer: the active theme changed (or its file was edited). */
  themesChanged: 'themes:changed',

  systemGetVersions: 'system:getVersions',
  systemOpenExternal: 'system:openExternal',

  copilotStart: 'copilot:start',
  copilotNeedsReauthentication: 'copilot:needs-reauthentication',
  copilotPoll: 'copilot:poll',

  /**
   * CLIProxyAPI sidecar: use a ChatGPT/Codex or Google Gemini subscription via a
   * local proxy. Every call is scoped by provider id - one process serves both.
   */
  cliproxyStatus: 'cliproxy:status',
  cliproxyLogin: 'cliproxy:login',
  cliproxySignOut: 'cliproxy:signOut',
  cliproxyStop: 'cliproxy:stop',
  /** remaining subscription allowance for one connection */
  cliproxyQuota: 'cliproxy:quota',
  /** install from a user-picked archive (blocked networks / air-gapped) */
  cliproxyInstallFile: 'cliproxy:installFile',
  /** main -> renderer: sidecar install/run status changed */
  cliproxyState: 'cliproxy:state',

  dialogOpenWorkspace: 'dialog:openWorkspace',
  dialogPickWorktreeRoot: 'dialog:pickWorktreeRoot',

  /** Portable backup: export/import global skills + MCP configs to a file. */
  configExport: 'config:export',
  configImport: 'config:import',

  toolsRun: 'tools:run',
  /**
   * renderer -> main: cancel ONE running tool call, by the model's call id.
   *
   * The gap this closes: Stop is all-or-nothing. A turn that fires `bash npm
   * test` on a wedged suite, or a `webfetch` at a host that will never answer,
   * could only be rescued by killing the whole turn â€” losing the reasoning and
   * every other tool result with it. This aborts just that call; the tool reports
   * back as cancelled and the model carries on with the rest of its work.
   *
   * Keyed by callId (not requestId) because that is what a tool card already
   * carries and what uniquely names one call inside a turn. Broadcast-free: it's
   * an invoke, and the answer (did anything get cancelled?) comes straight back.
   */
  toolsCancel: 'tools:cancel',

  queueList: 'queue:list',
  queueAdd: 'queue:add',
  queueRemove: 'queue:remove',
  queueReorder: 'queue:reorder',
  queueUpdate: 'queue:update',

  usageStats: 'usage:stats',

  /** Per-day agent activity for the Settings contribution graph. */
  activityStats: 'activity:stats',

  llmStart: 'llm:start',
  llmFinish: 'llm:finish',
  llmAbort: 'llm:abort',
  /**
   * renderer -> main: stop EVERYTHING in flight for a session.
   *
   * llm:abort needs a requestId, which the renderer only has once the turn is
   * already streaming â€” so it cannot cancel the pre-flight work (compaction
   * above all) that runs first. This is Stop as the user means it, keyed by the
   * one id the UI always has.
   */
  llmAbortSession: 'llm:abortSession',
  /** main -> renderer event carrying a streamed completion chunk */
  llmDelta: 'llm:delta',

  /** main -> renderer: one live step of a subagent, tagged with ITS OWN session id */
  subagentDelta: 'subagent:delta',
  /** renderer -> main: catch-up parts for a subagent already mid-run */
  subagentSnapshot: 'subagent:snapshot',
  /** renderer -> main: every subagent currently running (window (re)load) */
  subagentListRunning: 'subagent:listRunning',
  /**
   * renderer -> main: cancel ONE running subagent by its session id.
   *
   * Keyed by sub chat id rather than the background job id `tasks:cancel` uses,
   * because that is the only handle the UI has for a FOREGROUND delegate (which
   * has no job at all) â€” and it's the id every subagent surface already knows.
   */
  subagentCancel: 'subagent:cancel',

  modelsList: 'models:list',
  modelsRecent: 'models:recent',
  modelsHidden: 'models:hidden',
  modelsSetHidden: 'models:setHidden',
  modelsSetProviderHidden: 'models:setProviderHidden',

  contextCompact: 'context:compact',
  /** Load project instruction files (AGENTS.md/CLAUDE.md/CONTEXT.md) for a cwd. */
  contextInstructions: 'context:instructions',

  updateCheck: 'update:check',
  updateInstall: 'update:install',
  updateGetState: 'update:get-state',
  /** main -> renderer: auto-update status changes */
  updateStatus: 'update:status',

  /** Does the system clipboard hold anything pasteable (text or an image)? */
  clipboardHasContent: 'clipboard:has-content',
  /** Run cut/copy/paste/selectAll as a real editing command on the sender. */
  clipboardExec: 'clipboard:exec',

  browserOpen: 'browser:open',
  browserNavigate: 'browser:navigate',
  browserBack: 'browser:back',
  browserForward: 'browser:forward',
  browserReload: 'browser:reload',
  browserStop: 'browser:stop',
  browserToggleDevTools: 'browser:toggle-devtools',
  browserInspectElement: 'browser:inspect-element',
  browserNewTab: 'browser:new-tab',
  browserCloseTab: 'browser:close-tab',
  browserActivateTab: 'browser:activate-tab',
  browserMoveTab: 'browser:move-tab',
  browserProxyGet: 'browser:proxy-get',
  browserProxySet: 'browser:proxy-set',
  /** main -> renderer/browser toolbar: the dedicated browser proxy changed */
  browserProxyChanged: 'browser:proxy-changed',
  /** main -> browser toolbar: navigation state */
  browserState: 'browser:state',
  /** main -> browser toolbar: open tab list */
  browserTabs: 'browser:tabs',

  /**
   * Cookie editor â€” the built-in equivalent of the Cookie-Editor extension.
   * Reads/writes the browser partition's jar directly, and speaks Cookie-Editor's
   * JSON on import/export so blobs move between it and Chrome unchanged.
   */
  cookiesList: 'cookies:list',
  cookiesSet: 'cookies:set',
  cookiesRemove: 'cookies:remove',
  cookiesClear: 'cookies:clear',
  cookiesImport: 'cookies:import',
  /**
   * browser chrome -> main: reserve N px for the chrome so a panel can cover
   * the page. BrowserViews always paint above the window's webContents, so
   * growing the chrome is the only way for chrome UI to sit on top.
   */
  browserChromeHeight: 'browser:chrome-height',

  /** renderer -> main: a session's background processes (the Services panel) */
  servicesList: 'services:list',
  /** renderer -> main: full buffered output of one service, for the log view */
  servicesOutput: 'services:output',
  servicesStop: 'services:stop',
  servicesRestart: 'services:restart',
  servicesOpen: 'services:open',

  workspaceInspect: 'workspace:inspect',
  workspaceList: 'workspace:list',
  workspaceRead: 'workspace:read',
  workspacePreview: 'workspace:preview',
  workspaceWrite: 'workspace:write',
  workspaceConfirmDiscard: 'workspace:confirmDiscard',
  gitAvailable: 'git:available',
  gitStatus: 'git:status',
  gitStatusMulti: 'git:status-multi',
  gitProjectRepos: 'git:project-repos',
  gitBranches: 'git:branches',
  gitWorktrees: 'git:worktrees',
  gitCreateWorktree: 'git:create-worktree',
  gitRemoveWorktree: 'git:remove-worktree',
  gitPruneWorktrees: 'git:prune-worktrees',
  gitRenameBranch: 'git:rename-branch',

  /** Forge = the git host (GitHub/Azure DevOps/GitLab/Bitbucket) behind `origin`. */
  forgeStatus: 'forge:status',
  forgePush: 'forge:push',
  forgePull: 'forge:pull',
  forgeReset: 'forge:reset',
  /** Multi-repo variants: these take a SESSION id, not a path. */
  forgePullMulti: 'forge:pull-multi',
  forgeResetMulti: 'forge:reset-multi',
  forgePushMulti: 'forge:push-multi',
  forgeCreateUrl: 'forge:create-url',
  forgeListHosts: 'forge:list-hosts',
  forgeSetHostKind: 'forge:set-host-kind',
  remoteStart: 'remote:start',
  remoteStop: 'remote:stop',
  remoteStatus: 'remote:status',
  /** main -> renderer: Remote Workspace sharing status changed */
  remoteState: 'remote:state',
  /** main -> renderer: a streamed event from a phone-driven turn (live desktop mirror) */
  remoteDelta: 'remote:delta'
} as const

export type ChannelName = (typeof CHANNELS)[keyof typeof CHANNELS]
