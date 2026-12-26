import { useState, useEffect, useRef, type MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import {
  Check,
  ChevronDown,
  ChevronsUpDown,
  Folder,
  Monitor,
  Plus,
  Server,
  X,
  Ellipsis,
  SquarePen,
  Trash2,
  Square
} from 'lucide-react'
import { ContextMenuRow, ContextMenuSurface, CONTEXT_MENU_PAD, CONTEXT_ROW_H } from './ContextMenu'
import { CanvasTranscript } from '../canvas/CanvasTranscript'
import type { Message } from '@shared/types'
import { projectName } from '@shared/hosting'
import type { Host, HostAction, HostReply } from '@shared/hosting'
import { api } from '../lib/api'
import {
  useHosting,
  setHostedDraft,
  showHosted,
  refreshHost,
  reloadHosts,
  hostingError,
  type Target
} from '../lib/hosting'
import { Button, Input } from './ui'
import { Composer } from './Composer'
import { StripRow } from './WorkstreamStrip'
import { ProviderLogo } from '../lib/providerLogos'
import { popoverClass, triggerClass, usePopover } from './InferenceControls'

function WatchServer({ host }: { host: Host }): null {
  useEffect(() => {
    let closed = false,
      timer: ReturnType<typeof setTimeout>
    async function poll(): Promise<void> {
      await refreshHost(host)
      if (!closed) timer = setTimeout(poll, 10000)
    }
    void poll()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [host.id, host.address])
  return null
}

export function HostedProjects({ rail = false }: { rail?: boolean }): JSX.Element {
  const { t } = useTranslation()
  const servers = useHosting((s) => s.servers)
  const active = useHosting((s) => s.active)
  type Row = NonNullable<HostReply['sessions']>[number]
  const [menu, setMenu] = useState<{
    x: number
    y: number
    host: Host
    project: string
    row?: Row
  }>()
  const [editing, setEditing] = useState<string>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [collapsed, setCollapsed] = useState<string[]>([])
  useEffect(() => {
    if (api.hosting) void reloadHosts().catch(() => setError(t('hosting.error')))
  }, [])
  if (rail)
    return (
      <>
        {servers.map((host) => (
          <WatchServer key={host.id} host={host} />
        ))}
      </>
    )
  function openMenu(event: MouseEvent, host: Host, project: string, row?: Row): void {
    event.preventDefault()
    setMenu({ x: event.clientX, y: event.clientY, host, project, row })
  }
  async function manage(host: Host, action: HostAction): Promise<void> {
    if (pending) return
    setPending(true)
    setError('')
    try {
      const { session } = await api.hosting.call(host.id, action)
      if (action.op === 'deleteSessions') {
        useHosting.setState((state) => {
          const drafts = { ...state.drafts }
          for (const id of action.ids) delete drafts[`hosted:${host.id}:${id}`]
          return {
            drafts,
            active:
              state.active?.host.id === host.id && action.ids.includes(state.active.session)
                ? null
                : state.active
          }
        })
      }
      if (action.op === 'create')
        setCollapsed((keys) => keys.filter((k) => k !== host.id + action.project))
      if (session) {
        showHosted({ host, session })
      }
      await refreshHost(host)
    } catch (e) {
      setError(t(hostingError(e)))
      void refreshHost(host)
    } finally {
      setPending(false)
    }
  }
  function stopSession(host: Host, session: string): void {
    void manage(host, { op: 'stop', session })
  }
  function remove(host: Host, project: string, row?: Row): void {
    setMenu(undefined)
    const server = servers.find((s) => s.id === host.id)
    if (!server?.online || !server.projects) return
    const rows =
      server.sessions?.filter((s) => s.project === project && (!row || row.id === s.id)) ?? []
    if (!rows.length) return
    if (rows.some((s) => s.busy)) {
      setError(t('hosting.locked'))
      return
    }
    const prompt = row
      ? t('hosting.confirmDelete', { server: host.name, project, title: row.title })
      : t('hosting.confirmClear', { server: host.name, project, total: rows.length })
    if (window.confirm(prompt))
      void manage(host, { op: 'deleteSessions', project, ids: rows.map((s) => s.id) })
  }
  const menuHost = servers.find((s) => s.id === menu?.host.id)
  return (
    <>
      {menu && menuHost?.online && menuHost.projects && (
        <ContextMenuSurface
          x={menu.x}
          y={menu.y}
          height={CONTEXT_MENU_PAD + 2 * CONTEXT_ROW_H}
          onClose={() => setMenu(undefined)}
        >
          {menu.row ? (
            <ContextMenuRow
              role="menuitem"
              icon={SquarePen}
              label={t('sidebar.menu.rename')}
              onSelect={() => {
                setEditing(menu.row?.id)
                setMenu(undefined)
              }}
            />
          ) : (
            <ContextMenuRow
              role="menuitem"
              icon={Plus}
              label={t('sidebar.newSessionInProject')}
              onSelect={() => {
                setMenu(undefined)
                void manage(menu.host, { op: 'create', project: menu.project })
              }}
            />
          )}
          <ContextMenuRow
            role="menuitem"
            danger
            icon={Trash2}
            label={t(menu.row ? 'sidebar.deleteSession' : 'hosting.clearSessions')}
            disabled={pending || !menuHost.sessions?.some((s) => s.project === menu.project)}
            onSelect={() => remove(menu.host, menu.project, menu.row)}
          />
        </ContextMenuSurface>
      )}
      {pending && (
        <p role="status" className="text-xs text-text-muted">
          {t('hosting.busy')}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {servers.map((host) => (
        <div key={host.id} className="mt-2 flex flex-col gap-2 text-xs text-text-muted">
          <WatchServer host={host} />
          {host.online === false && (
            <span>
              {host.name} · {t('hosting.offline')}
            </span>
          )}
          {host.online && !host.projects && (
            <p className="px-1 text-xs text-text-subtle">{t('hosting.updateNode')}</p>
          )}
          {(host.projects ?? [...new Set(host.sessions?.map((s) => s.project))]).map((project) => {
            const key = host.id + project
            const open = !collapsed.includes(key)
            return (
              <div key={project}>
                <div
                  className="flex items-center gap-1 px-1"
                  onContextMenu={(e) => openMenu(e, host, project)}
                >
                  <button
                    aria-expanded={open}
                    onClick={() =>
                      setCollapsed(open ? [...collapsed, key] : collapsed.filter((k) => k !== key))
                    }
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium hover:text-text"
                  >
                    <Folder size={14} className="shrink-0" />
                    <span className="truncate">{project}</span>
                    <span
                      className="max-w-[45%] truncate rounded bg-elevated px-1.5 py-0.5 text-[10px]"
                      title={host.address}
                    >
                      {host.name}
                    </span>
                  </button>
                  {host.projects && (
                    <button
                      type="button"
                      title={t('hosting.manage', { name: project })}
                      disabled={!host.online || pending}
                      className="rounded p-1 text-text-subtle hover:bg-elevated hover:text-text"
                      onClick={(e) => openMenu(e, host, project)}
                    >
                      <Ellipsis size={14} />
                    </button>
                  )}
                  <button
                    title={t('sidebar.newSessionInProject')}
                    disabled={!host.online || pending}
                    className="rounded p-1 hover:bg-elevated hover:text-text"
                    onClick={() => void manage(host, { op: 'create', project })}
                  >
                    <Plus size={14} />
                  </button>
                </div>
                {open &&
                  host.sessions
                    ?.filter((s) => s.project === project)
                    .map((s) => (
                      <div
                        key={s.id}
                        onContextMenu={(e) => openMenu(e, host, project, s)}
                        className={`group flex w-full items-center gap-1 rounded-lg pr-1 hover:bg-white/5 hover:text-text ${active?.host.id === host.id && active.session === s.id ? 'bg-elevated text-text' : ''}`}
                      >
                        {editing === s.id ? (
                          <input
                            autoFocus
                            defaultValue={s.title}
                            maxLength={200}
                            aria-label={t('sidebar.menu.rename')}
                            className="my-1 ml-6 min-w-0 flex-1 rounded bg-surface px-1 py-0.5 text-text"
                            onFocus={(e) => e.currentTarget.select()}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.currentTarget.value = s.title
                                e.currentTarget.blur()
                              } else if (e.key === 'Enter') e.currentTarget.blur()
                            }}
                            onBlur={(e) => {
                              setEditing(undefined)
                              const title = e.currentTarget.value.trim()
                              if (title && title !== s.title)
                                void manage(host, { op: 'rename', session: s.id, title })
                            }}
                          />
                        ) : (
                          <button
                            className="min-w-0 flex-1 truncate rounded-lg py-1.5 pl-6 text-left"
                            onClick={() => showHosted({ host, session: s.id })}
                          >
                            {s.title}
                          </button>
                        )}
                        {s.busy ? (
                          <button
                            title={t('sidebar.stopSession')}
                            disabled={pending || !host.online}
                            className="p-1.5 text-accent"
                            onClick={() => stopSession(host, s.id)}
                          >
                            <Square size={12} fill="currentColor" />
                          </button>
                        ) : (
                          host.projects && (
                            <button
                              title={t('sidebar.deleteSession')}
                              disabled={pending || !host.online}
                              className="rounded p-1 text-text-subtle opacity-0 hover:bg-white/5 hover:text-danger group-hover:opacity-100 group-focus-within:opacity-100"
                              onClick={() => remove(host, project, s)}
                            >
                              <Trash2 size={14} />
                            </button>
                          )
                        )}
                      </div>
                    ))}
              </div>
            )
          })}
        </div>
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
    if (!window.confirm(t('hosting.uploadBody', { server: host.name }))) return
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
      <Button
        className="w-full"
        variant="primary"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
          setError('')
          setRetry(undefined)
        }}
        disabled={busy}
      >
        <Folder size={16} />
        {t(busy ? 'hosting.busy' : 'sidebar.newProject')}
        <ChevronDown size={14} />
      </Button>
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

export function HostedChat({ target: { host, session } }: { target: Target }): JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [data, setData] = useState<HostReply>()
  const [offline, setOffline] = useState(false)
  const [error, setError] = useState('')
  const draftKey = `hosted:${host.id}:${session}`
  const draft = useHosting((s) => s.drafts[draftKey])
  const title = useHosting(
    (s) => s.servers.find((h) => h.id === host.id)?.sessions?.find((c) => c.id === session)?.title
  )
  const [pending, setPending] = useState(false)
  const [revision, setRevision] = useState(0)
  const [pin, setPin] = useState(0)
  useEffect(() => {
    let closed = false,
      timer: ReturnType<typeof setTimeout>
    async function read(): Promise<void> {
      const result = await api.hosting.call(host.id, { op: 'read', session }).catch(() => null)
      if (closed) return
      setOffline(!result)
      if (result) setData(result)
      timer = setTimeout(read, result?.busy ? 1000 : 3000)
    }
    void read()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [host.id, session, revision])
  async function dispatch(
    action: Extract<HostAction, { op: 'send' | 'stop' | 'useProvider' | 'removeQueued' }>
  ): Promise<void> {
    if (pending || offline) return
    setPending(true)
    setError('')
    try {
      await api.hosting.call(host.id, action)
      if (action.op === 'send') {
        setHostedDraft(draftKey, action.requestId)
        setPin((n) => n + 1)
      }
      setRevision((v) => v + 1)
      void refreshHost(host)
    } catch (e) {
      setError(t(hostingError(e)))
    } finally {
      setPending(false)
    }
  }
  const stopHosted = (): void => void dispatch({ op: 'stop', session })
  const messages: Message[] = (data?.messages ?? []).map((m) => {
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
      parts: [{ type: 'text', text: content }],
      createdAt: m.createdAt ?? 0
    }
  })
  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-bg text-text">
      <div className="titlebar reserve-controls-right flex h-12 shrink-0 items-center gap-2 px-5 text-xs text-text-muted">
        <span className="truncate">{title ?? host.name}</span>
        <button
          className="no-drag ml-auto rounded p-1 hover:bg-elevated"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          title={t('hosting.back')}
          onClick={() => showHosted(null)}
        >
          <X size={16} />
        </button>
      </div>
      {messages.length === 100 && (
        <p className="text-center text-xs text-text-muted">{t('hosting.history')}</p>
      )}
      {!messages.length && !data?.busy ? (
        <div className="flex flex-1 items-center justify-center text-lg font-semibold">
          {data && t('hosting.empty', { server: host.name })}
        </div>
      ) : (
        <CanvasTranscript
          hosted
          chatId={draftKey}
          messages={messages}
          streaming={data?.busy ? (data.live ? [{ type: 'text', text: data.live }] : []) : null}
          pinSignal={pin}
          onCancelSubagent={stopHosted}
          onCancelTool={stopHosted}
        />
      )}
      <div className="max-h-36 overflow-auto px-4">
        <div className="mx-auto max-w-3xl">
          {data?.paused && <p className="text-xs text-text-muted">{t('hosting.paused')}</p>}
          {data?.queue?.map((q, i) => (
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
          ))}
        </div>
      </div>
      {error && (
        <div className="px-4">
          <p role="alert" className="mx-auto mb-2 max-w-3xl text-xs text-danger">
            {error}
          </p>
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
          controls: (
            <HostedAccountPicker
              data={data}
              disabled={!data || pending || offline || !!data.busy || !!data.queue?.length}
              onSelect={(id) => void dispatch({ op: 'useProvider', session, id })}
            />
          )
        }}
      />
      <StripRow>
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
      </StripRow>
    </main>
  )
}
