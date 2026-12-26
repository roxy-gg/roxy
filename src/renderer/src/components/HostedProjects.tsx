import { useState, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { Check, ChevronDown, ChevronsUpDown, Folder, Monitor, Plus, Server, X } from 'lucide-react'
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
import { Button } from './ui'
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
  const { servers, active } = useHosting()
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
  async function create(host: Host, action: HostAction): Promise<void> {
    setPending(true)
    setError('')
    try {
      const { session } = await api.hosting.call(host.id, action)
      if (session) {
        showHosted({ host, session })
        void refreshHost(host)
      }
    } catch (e) {
      setError(t(hostingError(e)))
    } finally {
      setPending(false)
    }
  }
  return (
    <>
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
          {[...new Set(host.sessions?.map((s) => s.project))].map((project) => {
            const key = host.id + project
            const open = !collapsed.includes(key)
            return (
              <div key={project}>
                <div className="flex items-center gap-1 px-1">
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
                  <button
                    title={t('sidebar.newSessionInProject')}
                    disabled={!host.online || pending}
                    className="rounded p-1 hover:bg-elevated hover:text-text"
                    onClick={() => void create(host, { op: 'create', project })}
                  >
                    <Plus size={14} />
                  </button>
                </div>
                {open &&
                  host.sessions
                    ?.filter((s) => s.project === project)
                    .map((s) => (
                      <button
                        key={s.id}
                        onClick={() => showHosted({ host, session: s.id })}
                        className={`flex w-full items-center gap-2 rounded-lg py-1.5 pl-6 pr-2 text-left hover:bg-white/5 hover:text-text ${active?.host.id === host.id && active.session === s.id ? 'bg-elevated text-text' : ''}`}
                      >
                        <span className="truncate">{s.title}</span>
                        {s.busy && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-success" />}
                      </button>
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
  async function upload(host: Host): Promise<void> {
    setOpen(false)
    setError('')
    if (!window.confirm(t('hosting.uploadBody', { server: host.name }))) return
    setBusy(true)
    try {
      const { session } = await api.hosting.call(host.id, { op: 'upload' })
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
        onClick={() => setOpen(!open)}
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
        <p role="alert" className="py-1 text-xs text-danger">
          {error}
        </p>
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
  const area = useRef<HTMLDivElement>(null)
  const following = useRef(true)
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
  useEffect(() => {
    if (area.current && following.current) area.current.scrollTop = area.current.scrollHeight
  }, [data])
  async function dispatch(
    action: Extract<HostAction, { op: 'send' | 'stop' | 'useProvider' }>
  ): Promise<void> {
    if (pending || offline) return
    setPending(true)
    setError('')
    try {
      await api.hosting.call(host.id, action)
      if (action.op === 'send') {
        setHostedDraft(draftKey, '', action.requestId)
        following.current = true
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
      <div
        ref={area}
        onScroll={(e) => {
          const el = e.currentTarget
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 70
        }}
        className="min-h-0 flex-1 overflow-auto px-6"
      >
        <div className="mx-auto max-w-3xl space-y-5 py-5 text-sm leading-relaxed">
          {data?.messages?.length === 100 && (
            <p className="text-xs text-text-muted">{t('hosting.history')}</p>
          )}
          {data?.messages?.length === 0 && !data.busy && (
            <h2 className="pt-[25vh] text-center text-lg font-semibold">
              {t('hosting.empty', { server: host.name })}
            </h2>
          )}
          {data?.messages?.map((m) => (
            <div
              key={m.id}
              className={`select-text whitespace-pre-wrap break-words ${m.role === 'user' ? 'ml-auto w-fit max-w-[85%] rounded-xl bg-surface-2 px-4 py-2' : ''}`}
            >
              {m.content}
              {m.failure && <p className="mt-1 text-xs text-danger">{m.failure}</p>}
            </div>
          ))}
          {data?.busy && (
            <div className="select-text whitespace-pre-wrap break-words">
              {data.live || t('hosting.busy')}
            </div>
          )}
          {data?.paused && <p className="text-xs text-text-muted">{t('hosting.paused')}</p>}
          {data?.queue?.map((q, i) => (
            <p key={i} className="truncate text-xs text-text-muted">
              {t('hosting.queued')}: {q}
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
        onSend={(text) =>
          draft && dispatch({ op: 'send', session, text, requestId: draft.requestId })
        }
        hosted={{
          value: draft?.value ?? '',
          onChange: (value) => {
            setHostedDraft(draftKey, value)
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
