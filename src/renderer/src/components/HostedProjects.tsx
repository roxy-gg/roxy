import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import {
  Check,
  ListTree,
  ChevronRight,
  ChevronDown,
  ChevronsUpDown,
  FolderOpen,
  Monitor,
  Plus,
  Server,
  X,
  GitBranch,
  GitPullRequest
} from 'lucide-react'
import { ModelPickerView } from './ModelPicker'
import {
  AgentPickerView,
  ContextPickerView,
  ThinkingPickerView,
  ContextMeterView
} from './InferenceControls'
import { ChatBackground } from './ChatBackground'
import { WorkspacePath } from './ChatView'
import {
  WorkspaceInspector,
  WorkspaceSummary,
  WorkspaceFileCanvas,
  useWorkspaceInspection,
  type WorkspaceSelection
} from './WorkspaceInspector'
import { backgroundOpacity } from '@shared/background'
import { useBackground } from '../lib/background'
import type { ModelCatalogResult, ModelInfo } from '@shared/api'
import { BrailleSpinner } from './ThinkingIndicator'
import { CanvasTranscript } from '../canvas/CanvasTranscript'
import type { Message } from '@shared/types'
import { projectName } from '@shared/hosting'
import type { Host, HostAction, HostReply } from '@shared/hosting'
import { api } from '../lib/api'
import {
  useHosting,
  createHosted,
  setHostedDraft,
  showHosted,
  refreshHost,
  reloadHosts,
  hostingError,
  type Target
} from '../lib/hosting'
import { Button, Input } from './ui'
import { Composer } from './Composer'
import { SessionInfo } from './SessionInfo'
import { QueuedMessage } from './QueuedMessage'
import {
  Queue,
  QueueSection,
  QueueList,
  QueueSectionTrigger,
  QueueSectionContent,
  QueueSectionLabel
} from './Queue'
import { StripRow } from './WorkstreamStrip'
import { ProviderLogo } from '../lib/providerLogos'
import { popoverClass, triggerClass, usePopover } from './InferenceControls'

function WatchServer({ host }: { host: Host }): null {
  useEffect(() => {
    let closed = false,
      timer: ReturnType<typeof setTimeout>
    async function poll(): Promise<void> {
      await refreshHost(host)
      if (!closed) timer = setTimeout(poll, document.hidden ? 10000 : 3500)
    }
    void poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [host.id, host.address])
  return null
}

export function HostingSync(): JSX.Element {
  const servers = useHosting((s) => s.servers)
  useEffect(() => {
    if (api.hosting) void reloadHosts().catch(() => useHosting.setState({ failed: true }))
  }, [])
  return (
    <>
      {servers.map((host) => (
        <WatchServer key={host.id} host={host} />
      ))}
    </>
  )
}

export function ProjectPicker({ local }: { local: () => Promise<void> }): JSX.Element {
  const { t } = useTranslation()
  const servers = useHosting((s) => s.servers)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState<Host>()
  const [alias, setAlias] = useState('')
  const [error, setError] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const dismiss = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])
  async function upload(host: Host, project?: string): Promise<void> {
    setOpen(false)
    setError('')
    setRetry(undefined)
    if (
      !window.confirm(
        [t('hosting.uploadBody', { server: host.name }), t('hosting.gitUpload')].join('\n\n')
      )
    )
      return
    setBusy(true)
    try {
      const { session, uploadIssue } = await api.hosting.call(host.id, { op: 'upload', project })
      if (uploadIssue) {
        setError(t(`hosting.uploadIssues.${uploadIssue.reason}`, { path: uploadIssue.path }))
        if (uploadIssue.reason === 'name' || uploadIssue.reason === 'duplicate') {
          setAlias(uploadIssue.reason === 'duplicate' ? `${uploadIssue.path}-2` : '')
          setRetry(host)
        }
        return
      }
      if (session) {
        showHosted({ host, session })
        void refreshHost(host)
      }
    } catch (e) {
      setError(t(hostingError(e)))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div
      ref={ref}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false)
      }}
    >
      <button
        className="press-scale flex h-9 w-full items-center justify-center gap-2 sq sq-lg rounded-lg bg-white text-sm font-medium text-black hover:bg-white/90"
        title={t('sidebar.newProjectTitle')}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
          setError('')
          setRetry(undefined)
        }}
        disabled={busy}
      >
        {busy ? <BrailleSpinner className="text-sm" /> : <FolderOpen size={16} />}
        {t('sidebar.newProject')}
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 max-h-64 w-full overflow-auto rounded-xl border border-border bg-surface p-1 shadow-xl">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start"
            onClick={() => {
              setOpen(false)
              void local()
            }}
          >
            <Monitor size={14} />
            {t('hosting.local')}
          </Button>
          {servers.map((h) => (
            <Button
              key={h.id}
              variant="ghost"
              size="sm"
              className="w-full justify-start"
              onClick={() => void upload(h)}
              disabled={!h.online}
              title={t('hosting.upload', { server: h.name })}
            >
              <Server size={14} />
              <span className="truncate">{h.name}</span>
              {h.online === false && t('hosting.offline')}
            </Button>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="break-words py-1 text-xs text-danger">
          {error}
        </p>
      )}
      {retry && (
        <form
          className="space-y-1"
          onSubmit={(e) => {
            e.preventDefault()
            void upload(retry, alias)
          }}
        >
          <Input
            maxLength={120}
            value={alias}
            aria-label={t('hosting.uploadAs')}
            placeholder={t('hosting.uploadAs')}
            onChange={(e) => setAlias(e.target.value)}
          />
          <Button
            size="sm"
            className="w-full"
            disabled={busy || !projectName.safeParse(alias).success}
          >
            {t('hosting.retryUpload')}
          </Button>
        </form>
      )}
    </div>
  )
}

function HostedAccountPicker({
  data,
  disabled,
  onSelect
}: {
  data?: HostReply
  disabled: boolean
  onSelect: (id: string) => void
}): JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { open, setOpen, ref, anchor } = usePopover(288)
  const current = data?.accounts?.find((p) => p.id === data.providerId)
  const label = data?.model || current?.name || t('models.selectModel')
  if (!data?.accounts?.length) {
    if (data?.model)
      return <span className="truncate px-1.5 text-xs text-text-muted">{data.model}</span>
    return (
      <button
        type="button"
        className={triggerClass}
        disabled={disabled}
        title={t('hosting.setupRequired')}
        onClick={() => navigate('/settings/hosting')}
      >
        <Plus size={14} />
        {t('onboarding.connectProvider')}
      </button>
    )
  }
  return (
    <div ref={ref} className="relative min-w-0">
      <button
        type="button"
        className={`${triggerClass} max-w-full`}
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={`${t('hosting.provider')}: ${label}`}
        onClick={() => setOpen(!open)}
      >
        {current && <ProviderLogo id={current.seedId} name={current.name} size={14} />}
        <span className="max-w-[200px] truncate">{label}</span>
        <ChevronsUpDown className="h-3 w-3 shrink-0 opacity-60" />
      </button>
      {open && !disabled && (
        <div
          role="listbox"
          aria-label={t('hosting.provider')}
          className={popoverClass}
          style={anchor}
        >
          <p className="px-3 py-2 text-xs text-text-muted">{t('hosting.legacyModels')}</p>
          <div className="p-1">
            {data.accounts.map((account) => {
              const selected = account.id === current?.id
              return (
                <button
                  key={account.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-text hover:bg-white/5 aria-selected:bg-accent/15"
                  onClick={() => {
                    setOpen(false)
                    if (!selected || !data.model) onSelect(account.id)
                  }}
                >
                  <ProviderLogo id={account.seedId} name={account.name} size={18} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {(selected && data.model) || account.model || account.name}
                    </span>
                    <span className="block truncate text-text-muted">
                      {account.name} {account.identity}
                    </span>
                  </span>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-accent" />}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

type ChatAction = Extract<
  HostAction,
  {
    op:
      | 'send'
      | 'stop'
      | 'useProvider'
      | 'removeQueued'
      | 'editQueued'
      | 'moveQueued'
      | 'setConfig'
      | 'compact'
      | 'cancelTool'
      | 'cancelSubagent'
  }
>
const hiddenModels = new Set<string>()
function HostedControls({
  host,
  session,
  data,
  offline,
  disabled,
  dispatch
}: {
  host: Host
  session: string
  data: HostReply
  offline: boolean
  disabled: boolean
  dispatch: (action: ChatAction) => Promise<void>
}): JSX.Element {
  const [catalogs, setCatalogs] = useState<Record<string, ModelCatalogResult>>({})
  const fetching = useRef(new Set<string>())
  const loadedAt = useRef(new Map<string, number>())
  const retryOnReconnect = useRef(new Set<string>())
  const [loading, setLoading] = useState<Record<string, boolean>>({})
  const ensureModels = useCallback(
    async (id: string, refresh = false) => {
      if (fetching.current.has(id)) return
      const last = loadedAt.current.get(id)
      if (!refresh && last !== undefined && Date.now() - last < 60000) return
      fetching.current.add(id)
      setLoading((old) => ({ ...old, [id]: true }))
      try {
        const result = await api.hosting
          .call(host.id, { op: 'models', id, refresh })
          .catch(() => null)
        if (!result?.catalog || result.catalog.error === 'unavailable')
          retryOnReconnect.current.add(id)
        else retryOnReconnect.current.delete(id)
        if (result?.catalog?.models.length) loadedAt.current.set(id, Date.now())
        else loadedAt.current.delete(id)
        setCatalogs((old) => ({
          ...old,
          [id]: result?.catalog ?? { models: [], error: 'unavailable' }
        }))
      } finally {
        fetching.current.delete(id)
        setLoading((old) => ({ ...old, [id]: false }))
      }
    },
    [host.id]
  )
  const providers = useMemo(
    () =>
      data.accounts?.map((a) => ({
        ...a,
        defaultModel: a.model,
        name: data.accounts!.some((other) => other.id !== a.id && other.name === a.name)
          ? `${a.name} (${a.identity || a.id.slice(0, 6)})`
          : a.name
      })) ?? [],
    [data.accounts]
  )
  useEffect(() => {
    if (offline) return
    function resume(): void {
      if (document.hidden) return
      for (const p of providers) void ensureModels(p.id, retryOnReconnect.current.has(p.id))
    }
    // Window focus can fire before networking returns. Retry once the session
    // itself is reachable, even if the OS never dispatches an online event.
    resume()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
    return () => {
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
      window.removeEventListener('online', resume)
    }
  }, [providers, ensureModels, offline])
  const models: Record<string, ModelInfo[]> = useMemo(
    () => Object.fromEntries(Object.entries(catalogs).map(([id, c]) => [id, c.models])),
    [catalogs]
  )
  const config = data.config!
  const info = models[config.providerId ?? '']?.find((m) => m.id === config.model)
  const update = (patch: Extract<HostAction, { op: 'setConfig' }>['patch']) =>
    dispatch({ op: 'setConfig', session, patch })
  return (
    <>
      <ModelPickerView
        providers={providers}
        config={config}
        models={models}
        modelsLoading={loading}
        disabled={disabled}
        settingsPath="/settings/hosting"
        modelsTried={Object.fromEntries(Object.keys(catalogs).map((id) => [id, true]))}
        modelErrors={Object.fromEntries(Object.entries(catalogs).map(([id, c]) => [id, c.error]))}
        hiddenModels={hiddenModels}
        ensureModels={ensureModels}
        refreshModels={(id) => void ensureModels(id, true)}
        selectModel={(providerId, model) => update({ providerId, model })}
      />
      <fieldset key={String(disabled)} disabled={disabled} className="contents">
        <AgentPickerView
          activeAgentId={config.agentId}
          setActiveAgent={(agentId) =>
            void update({ agentId: agentId === 'plan' ? 'plan' : 'build' })
          }
        />
        <ThinkingPickerView
          info={info}
          config={config}
          setReasoningEffort={(reasoningEffort) => void update({ reasoningEffort })}
        />
        <ContextPickerView
          info={info}
          config={config}
          setContextLimit={(contextLimit) => void update({ contextLimit })}
        />
        {data.tokens && (
          <ContextMeterView
            {...data.tokens}
            config={config}
            info={info}
            empty={!data.messages?.length}
            compacting={false}
            compactConversation={() => void dispatch({ op: 'compact', session })}
          />
        )}
      </fieldset>
    </>
  )
}

export function HostedChat({ target: { host, session } }: { target: Target }): JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [data, setData] = useState<HostReply>()
  const [offline, setOffline] = useState(false)
  const [error, setError] = useState('')
  const draftKey = `hosted:${host.id}:${session}`
  const draft = useHosting((s) => s.drafts[draftKey])
  const row = useHosting((s) =>
    s.servers.find((h) => h.id === host.id)?.sessions?.find((c) => c.id === session)
  )
  const background = useBackground()
  const empty = !data?.messages?.length && !data?.busy
  const opacity = backgroundOpacity(background.settings, empty)
  const wallpaper = !!background.rendered && opacity > 0
  const historyKey = useRef<string>()
  const activity = useRef<number>()
  const creating = !!row?.creating || !!row?.createFailed
  const [pending, setPending] = useState(false)
  const [publication, setPublication] = useState<HostReply>()
  const [publishing, setPublishing] = useState(false)
  const [git, setGit] = useState<HostReply['git']>()
  useEffect(() => {
    if (!data?.gitTransfer) return
    let active = true
    void api.hosting
      .call(host.id, { op: 'gitInfo', session })
      .then((reply) => {
        if (active) setGit(reply.git)
      })
      .catch(() => {
        if (active) setGit(undefined)
      })
    return () => {
      active = false
    }
  }, [host.id, session, data?.gitTransfer, data?.busy])
  async function publish(): Promise<void> {
    if (publishing || !row) return
    setPublishing(true)
    setError('')
    setPublication(undefined)
    try {
      setPublication(
        await api.hosting.call(host.id, {
          op: 'publishPR',
          session,
          title: row.title.slice(0, 200)
        })
      )
    } catch (e) {
      setError(t(hostingError(e)))
    } finally {
      setPublishing(false)
    }
  }
  const [revision, setRevision] = useState(0)
  const [pin, setPin] = useState(0)
  const [infoOpen, setInfoOpen] = useState(false)
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [file, setFile] = useState<WorkspaceSelection | null>(null)
  const inspection = useWorkspaceInspection(
    undefined,
    inspectorOpen,
    data?.cwd ? draftKey : undefined
  )
  const selection =
    inspectorOpen && file && inspection.snapshot?.roots.some((r) => r.id === file.rootId)
      ? file
      : null
  const closeInspector = (): void => {
    setInspectorOpen(false)
    setFile(null)
  }
  useEffect(() => {
    if (creating) return
    let closed = false,
      timer: ReturnType<typeof setTimeout>
    async function read(): Promise<void> {
      const result = await api.hosting
        .call(host.id, { op: 'read', session, historyKey: historyKey.current })
        .catch(() => null)
      if (closed) return
      setOffline(!result)
      if (result) {
        historyKey.current = result.historyKey
        const now = Date.now()
        const origin = now - (result.activityAge ?? 0)
        if (!result.busy) activity.current = undefined
        else if (
          !activity.current ||
          (result.activityAge !== undefined && Math.abs(activity.current - origin) > 750)
        )
          activity.current = origin
        setData((old) => ({
          ...result,
          accounts:
            JSON.stringify(old?.accounts) === JSON.stringify(result.accounts)
              ? old?.accounts
              : result.accounts,
          messages: result.messages ?? old?.messages,
          tokens: result.tokens ?? old?.tokens
        }))
        useHosting.setState((state) => {
          const server = state.servers.find((s) => s.id === host.id)
          const item = server?.sessions?.find((c) => c.id === session)
          if (!item || item.busy === !!result.busy) return state
          return {
            servers: state.servers.map((s) =>
              s !== server
                ? s
                : {
                    ...s,
                    sessions: s.sessions?.map((c) =>
                      c === item ? { ...c, busy: !!result.busy } : c
                    )
                  }
            )
          }
        })
      }
      timer = setTimeout(read, result?.busy && !document.hidden ? 550 : 3000)
    }
    void read()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [host.id, session, revision, creating])
  async function dispatch(action: ChatAction): Promise<void> {
    if (pending || offline) return
    setPending(true)
    setError('')
    try {
      const reply = await api.hosting.call(host.id, action)
      if (reply.config)
        setData((old) => ({
          ...old,
          config: reply.config,
          model: reply.config!.model,
          providerId: reply.config!.providerId
        }))
      if (action.op === 'send') {
        setHostedDraft(draftKey, action.requestId)
        setPin((n) => n + 1)
      }
      setRevision((v) => v + 1)
      void refreshHost(host)
    } catch (e) {
      setError(t(hostingError(e)))
      if (action.op === 'editQueued') throw Error(t(hostingError(e)))
    } finally {
      setPending(false)
    }
  }
  const stopHosted = (): void => void dispatch({ op: 'stop', session })
  const messages: Message[] = useMemo(
    () =>
      (data?.messages ?? []).map((m): Message => {
        const content = [
          m.content,
          ...(m.attachments ?? []).map((name) => t('hosting.attachment', { name })),
          m.failure
        ]
          .filter(Boolean)
          .join('\n\n')
        return {
          id: m.id,
          chatId: draftKey,
          role: m.role === 'user' ? 'user' : m.role === 'system' ? 'system' : 'assistant',
          content,
          parts: m.parts?.length
            ? [...m.parts, ...(m.failure ? [{ type: 'text' as const, text: m.failure }] : [])]
            : [{ type: 'text', text: content }],
          createdAt: m.createdAt ?? 0
        }
      }),
    [data?.messages, draftKey, t]
  )
  const locked = !data || pending || offline || !!data.busy || !!data.queue?.length
  return (
    <div
      className="@container/chat relative flex h-full min-w-0 flex-1 bg-bg"
      data-inspector-open={inspectorOpen || undefined}
      data-file-open={!!selection || undefined}
      data-shared-pane={
        (background.settings.sidebarStyle !== 'default' && !!background.rendered) || undefined
      }
    >
      <main
        className="chat-background-host relative isolate flex h-full min-h-0 min-w-0 flex-1 flex-col text-text"
        data-wallpaper={wallpaper || undefined}
        data-glass={(wallpaper && background.settings.glass) || undefined}
        style={{ '--chat-wallpaper-opacity': opacity } as React.CSSProperties}
      >
        {wallpaper && background.settings.sidebarStyle === 'default' && (
          <ChatBackground empty={empty} />
        )}
        <div
          {...(selection ? { inert: '' } : {})}
          className="titlebar reserve-controls-right flex h-12 shrink-0 items-center gap-2 px-4"
        >
          <FolderOpen className="h-4 w-4 shrink-0 text-text-muted" />
          <span className="min-w-0 truncate text-sm font-medium">{row?.title ?? host.name}</span>
          {data?.cwd ? (
            <WorkspacePath chat={{ workspacePath: data.cwd, worktreePath: null, repos: null }} />
          ) : (
            <span className="truncate text-xs text-text-subtle">{row?.project}</span>
          )}
          {data?.info && (data.info.description || data.info.tasks.length > 0) && (
            <button
              type="button"
              title={t('chat.descriptionAndTasks')}
              aria-expanded={infoOpen}
              className="press-scale flex shrink-0 items-center gap-1 sq sq-md rounded-md px-1.5 py-0.5 text-[11px] text-text-subtle hover:bg-white/5 hover:text-text"
              onClick={() => setInfoOpen((v) => !v)}
            >
              <ListTree size={14} />
              {data.info.tasks.length > 0 && (
                <span className="tabular-nums">
                  {data.info.tasks.filter((task) => task.status === 'completed').length}/
                  {data.info.tasks.length}
                </span>
              )}
              <ChevronRight
                size={12}
                className={`transition-transform duration-200 ease-out-quart ${infoOpen ? 'rotate-90' : ''}`}
              />
            </button>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {data?.cwd && (
              <WorkspaceSummary
                snapshot={inspection.snapshot}
                failed={inspection.failed}
                open={inspectorOpen}
                onToggle={() => (inspectorOpen ? closeInspector() : setInspectorOpen(true))}
              />
            )}
            <button
              className="no-drag rounded p-1 text-text-muted hover:bg-elevated"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              title={t('hosting.back')}
              onClick={() => showHosted(null)}
            >
              <X size={16} />
            </button>
          </div>
        </div>
        <div {...(selection ? { inert: '' } : {})} className="flex min-h-0 flex-1 flex-col">
          {row?.createFailed && (
            <div
              role="alert"
              className="flex items-center justify-center gap-2 p-2 text-xs text-danger"
            >
              {t('hosting.retryCreate')}
              <Button
                size="sm"
                onClick={() =>
                  void createHosted(host, row.project, row).catch(() =>
                    setError(t('hosting.error'))
                  )
                }
              >
                {t('common.retry')}
              </Button>
            </div>
          )}
          {infoOpen && data?.info && <SessionInfo chat={data.info} />}
          {messages.length === 100 && (
            <p className="text-center text-xs text-text-muted">{t('hosting.history')}</p>
          )}
          {!messages.length && !data?.busy ? (
            <div className="min-h-0 flex-1" />
          ) : (
            <CanvasTranscript
              hosted
              transparent={wallpaper}
              hostedActivityStart={activity.current}
              chatId={draftKey}
              messages={messages}
              streaming={
                data?.busy
                  ? (data.liveParts ?? (data.live ? [{ type: 'text', text: data.live }] : []))
                  : null
              }
              pinSignal={pin}
              onCancelSubagent={(subChatId) =>
                void dispatch({ op: 'cancelSubagent', session, subChatId })
              }
              onCancelTool={(callId) => void dispatch({ op: 'cancelTool', session, callId })}
            />
          )}
          <div className="max-h-36 overflow-auto px-4">
            <div className="mx-auto max-w-3xl">
              {data?.paused && <p className="text-xs text-text-muted">{t('hosting.paused')}</p>}
              {data?.queued?.length ? (
                <Queue>
                  <QueueSection defaultOpen>
                    <QueueSectionTrigger>
                      <QueueSectionLabel
                        label={t('chat.queued')}
                        count={data.queued.length}
                        icon={<ListTree className="h-3.5 w-3.5 text-text-subtle" />}
                      />
                      {data.busy && (
                        <span className="ml-auto text-[10px] text-text-subtle">
                          {t('chat.runsAfterReply')}
                        </span>
                      )}
                    </QueueSectionTrigger>
                    <QueueSectionContent>
                      <QueueList>
                        {data.queued.map((q, i) => (
                          <QueuedMessage
                            key={q.id}
                            item={{ ...q, chatId: draftKey, state: 'pending' }}
                            index={i}
                            total={data.queued!.length}
                            pending={offline || pending}
                            actions={{
                              editQueued: (id, text, images) =>
                                dispatch({ op: 'editQueued', id, session, text, images }),
                              removeQueued: (id) => dispatch({ op: 'removeQueued', id, session }),
                              moveQueued: (id, direction) =>
                                dispatch({ op: 'moveQueued', id, session, direction })
                            }}
                          />
                        ))}
                      </QueueList>
                    </QueueSectionContent>
                  </QueueSection>
                </Queue>
              ) : (
                data?.queue?.map((q, i) => (
                  <p
                    key={data.queueIds?.[i] ?? i}
                    className="flex items-center gap-2 py-1 text-xs text-text-muted"
                  >
                    <span className="flex-1 truncate">
                      {t('hosting.queued')}: {q}
                    </span>
                    {data.queueIds?.[i] && (
                      <button
                        title={t('common.remove')}
                        disabled={offline || pending}
                        onClick={() =>
                          void dispatch({ op: 'removeQueued', session, id: data.queueIds![i] })
                        }
                      >
                        <X size={14} />
                      </button>
                    )}
                  </p>
                ))
              )}
            </div>
          </div>
          {error && (
            <div className="px-4">
              <p role="alert" className="mx-auto mb-2 max-w-3xl text-xs text-danger">
                {error}
              </p>
            </div>
          )}
          {publication?.published && (
            <div
              className="mx-auto mb-2 w-full max-w-3xl px-4 text-xs text-text-muted"
              role="status"
            >
              <button
                className="underline"
                onClick={() => void api.system.openExternal(publication.published!)}
              >
                {publication.pushedBranch
                  ? t('hosting.finishPR', { branch: publication.pushedBranch })
                  : t('hosting.viewPR')}
              </button>
            </div>
          )}
          <Composer
            chatId={draftKey}
            sending={data?.busy}
            onStop={!pending && !offline ? stopHosted : undefined}
            onSend={(text, images) =>
              draft && dispatch({ op: 'send', session, text, images, requestId: draft.requestId })
            }
            hosted={{
              draft,
              supportsImages: !!data?.supportsImages,
              update: (fn) => {
                setHostedDraft(draftKey, fn)
                setError('')
              },
              pending,
              disabled: offline || !data?.model,
              placeholder: t('hosting.prompt', { server: host.name }),
              controls:
                data?.config && data.accounts?.length ? (
                  <HostedControls
                    data={data}
                    host={host}
                    session={session}
                    offline={offline}
                    disabled={locked}
                    dispatch={dispatch}
                  />
                ) : (
                  <HostedAccountPicker
                    data={data}
                    disabled={locked}
                    onSelect={(id) => void dispatch({ op: 'useProvider', session, id })}
                  />
                )
            }}
          />
          <StripRow>
            {(git?.branch || row?.branch) && (
              <span className="flex min-w-0 items-center gap-1.5 text-text-muted">
                <GitBranch size={13} />
                <span className="truncate">{git?.branch || row?.branch}</span>
              </span>
            )}
            <button
              type="button"
              className={triggerClass}
              onClick={() => navigate('/settings/hosting')}
              title={host.address}
            >
              <Server size={13} />
              <span className="truncate">{host.name}</span>
            </button>
            {offline && <span className="text-danger">{t('hosting.offline')}</span>}
            {git && !git.hasOrigin && (
              <span className="truncate text-text-subtle" title={t('hosting.publishSnapshot')}>
                {t('hosting.desktopGit')}
              </span>
            )}
            {data?.gitTransfer && (
              <button
                type="button"
                className={`${triggerClass} ml-auto shrink-0 disabled:opacity-50`}
                title={t(git?.hasOrigin ? 'hosting.publish' : 'hosting.publishSnapshot')}
                disabled={publishing || !row || locked}
                onClick={() => void publish()}
              >
                {publishing ? <BrailleSpinner className="text-xs" /> : <GitPullRequest size={13} />}
                {t('hosting.publish')}
              </button>
            )}
            {data && !data.gitTransfer && (
              <span
                className="truncate text-text-subtle"
                title={t(data.config ? 'hosting.upgradeGit' : 'hosting.legacyModels')}
              >
                {t(data.config ? 'hosting.upgradeGit' : 'hosting.legacyModels')}
              </span>
            )}
          </StripRow>
        </div>
        {selection && (
          <WorkspaceFileCanvas
            key={JSON.stringify(selection)}
            sessionId={draftKey}
            snapshot={inspection.snapshot}
            selection={selection}
            onEdit={() => setFile({ ...selection, comparison: false })}
            onBack={() => setFile(null)}
          />
        )}
      </main>
      {inspectorOpen && (
        <WorkspaceInspector
          key={inspection.snapshot?.roots.map((r) => r.id).join(',')}
          sessionId={draftKey}
          snapshot={inspection.snapshot}
          failed={inspection.failed}
          onSelect={setFile}
          onClose={closeInspector}
        />
      )}
    </div>
  )
}
