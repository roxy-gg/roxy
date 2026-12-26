import { useState, useRef, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Server, ArrowRight } from 'lucide-react'
import {
  matchesAccount,
  subscriptionIds,
  type Host,
  type Setup,
  type ServerAccount,
  type Subscription
} from '@shared/hosting'
import { resolveSeed } from '@shared/providers'
import { ProviderLogo } from '../lib/providerLogos'
import { useRoxyStore } from '../lib/store'
import { api } from '../lib/api'
import { hostingError, refreshHost, reloadHosts, useHosting } from '../lib/hosting'
import { Button, Input } from './ui'

const card = 'sq sq-xl sq-ring rounded-xl border border-border bg-surface p-4 space-y-3'

function pairingError(error: unknown) {
  const message = String(error)
  if (message.includes('keychain')) return 'hosting.keychain'
  if (/timeout|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/i.test(message)) return 'hosting.pairTimeout'
  if (message.includes('ECONNREFUSED')) return 'hosting.pairRefused'
  if (message.includes('hosting:401')) return 'hosting.pairRejected'
  if (message.endsWith('Error: pin')) return 'hosting.pairIdentity'
  return 'hosting.pairError'
}

export function HostingSettings(): JSX.Element {
  const { t } = useTranslation()
  const servers = useHosting((s) => s.servers)
  const [target, setTarget] = useState<Host>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const providers = useRoxyStore((s) => s.providers)
  const [profiles, setProfiles] = useState<ServerAccount[]>([])
  const [suggestions, setSuggestions] = useState<ServerAccount[]>()
  const [linked, setLinked] = useState<ServerAccount[]>()
  const [active, setActive] = useState<string | null>()
  const [approval, setApproval] = useState<{ name: string; code?: string }>()
  const generation = useRef(0)
  useEffect(
    () => () => {
      generation.current++
    },
    []
  )
  useEffect(() => {
    let mounted = true
    void api.hosting
      .subscriptions()
      .then((items) => {
        if (mounted) setProfiles(items)
      })
      .catch(() => {
        if (mounted) setError(t('hosting.error'))
      })
    return () => {
      mounted = false
    }
  }, [providers, t])
  const available = [
    ...profiles,
    ...(suggestions ?? []).filter(
      (profile) =>
        !profiles.some(
          (local) =>
            matchesAccount(profile, local) ||
            (!profile.identity && profile.name === local.name && profile.seedId === local.seedId)
        )
    )
  ]
  const options = subscriptionIds.map((seedId) => ({
    id: seedId,
    seedId,
    name: resolveSeed(seedId).name,
    identity: undefined,
    model: undefined
  }))

  async function openSetup(host: Host): Promise<void> {
    const state = await refreshHost(host)
    if (!state) throw Error('offline')
    setLinked(state.accounts)
    setSuggestions(state.profiles)
    setActive(state.providerId)
    setTarget(host)
  }

  async function sync(host: Host, choices: Setup): Promise<void> {
    const result = await api.hosting.call(host.id, { op: 'setup', choices })
    setNotice(
      result.added === undefined
        ? t('hosting.imported', { count: result.skipped ?? 0 })
        : t('hosting.synced', {
            added: result.added,
            skipped: result.skipped ?? 0,
            unlinked: result.unlinked ?? 0
          })
    )
    const state = await refreshHost(host)
    if (state) {
      setLinked(state.accounts)
      setSuggestions(state.profiles)
      setActive(state.providerId)
    }
  }

  async function link(host: Host, profile: Subscription, runId: number): Promise<void> {
    setApproval({ name: profile.name })
    const deadline = Date.now() + 16 * 60_000
    try {
      let { attempt } = await api.hosting.call(host.id, { op: 'authorize', profile })
      while (attempt?.status === 'waiting' && Date.now() < deadline) {
        if (runId !== generation.current) break
        setApproval({ name: profile.name, code: attempt.userCode })
        await new Promise((resolve) => setTimeout(resolve, 1800))
        if (runId !== generation.current) break
        attempt = (await api.hosting.call(host.id, { op: 'authorization', id: attempt.id })).attempt
      }
      if (attempt?.status === 'waiting')
        await api.hosting.call(host.id, { op: 'cancelAuthorization', id: attempt.id })
      if (runId === generation.current && attempt?.status !== 'connected')
        throw Error('hosting:422')
    } finally {
      setApproval(undefined)
      if (runId === generation.current) await openSetup(host)
    }
  }
  function run(task: () => Promise<void>, pairing = false): void {
    setBusy(true)
    setError('')
    setNotice('')
    void task()
      .catch((e) => setError(t(pairing ? pairingError(e) : hostingError(e))))
      .finally(() => setBusy(false))
  }
  return (
    <div className="space-y-4 text-sm text-text">
      <p className="text-text-muted">{t('hosting.description')}</p>
      {target ? (
        <form
          className={card}
          onSubmit={(e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            const choices: Setup = {
              skills: data.has('skills'),
              mcp: data.has('mcp'),
              profiles: data.has('profiles'),
              preferences: data.has('preferences')
            }
            run(async () => {
              await sync(target, choices)
              setTarget(undefined)
            })
          }}
        >
          <h3 className="font-medium">{t('hosting.bring')}</h3>
          <p className="text-xs leading-relaxed text-text-muted">
            {t('hosting.bringBody', { server: target.name })}
          </p>
          {(['skills', 'mcp', 'preferences'] as const).map((item) => (
            <label key={item} className="flex items-center gap-2">
              <input type="checkbox" name={item} defaultChecked />
              {t(`hosting.${item}`)}
            </label>
          ))}
          {suggestions && (
            <label className="flex items-center gap-2">
              <input type="checkbox" name="profiles" defaultChecked />
              {t('hosting.profileSync')}
            </label>
          )}
          <fieldset disabled={busy} className="space-y-2 border-t border-border pt-3">
            <h3 className="font-medium">{t('hosting.subscriptions')}</h3>
            {linked === undefined ? (
              <p className="text-xs text-text-muted">{t('hosting.upgrade')}</p>
            ) : (
              <>
                {linked.map((p) => (
                  <div key={p.id} className="flex items-center gap-2 py-1">
                    <ProviderLogo id={p.seedId} name={p.name} size={18} />
                    <span className="min-w-0 flex-1 truncate">
                      {p.name}
                      <span className="block truncate text-xs text-text-muted">
                        {p.identity} {p.model}
                      </span>
                    </span>
                    {p.id === active ? (
                      <span className="text-xs text-success">{t('hosting.default')}</span>
                    ) : (
                      <Button
                        size="sm"
                        type="button"
                        onClick={() =>
                          run(async () => {
                            await api.hosting.call(target.id, { op: 'useProvider', id: p.id })
                            await openSetup(target)
                          })
                        }
                      >
                        {t('hosting.makeDefault')}
                      </Button>
                    )}
                  </div>
                ))}
                {available
                  .filter((p) => !linked.some((a) => matchesAccount(p, a)))
                  .map((p) => (
                    <div key={p.id} className="flex items-center gap-2 py-1">
                      <ProviderLogo id={p.seedId} name={p.name} size={18} />
                      <span className="min-w-0 flex-1 truncate">
                        {p.name}
                        <span className="block truncate text-xs text-text-muted">
                          {p.identity} {p.model}
                        </span>
                      </span>
                      {subscriptionIds.includes(p.seedId) ? (
                        <Button
                          type="button"
                          size="sm"
                          data-host-link={p.id}
                          onClick={() => run(() => link(target, p, ++generation.current))}
                        >
                          {t('hosting.linkAccount')}
                        </Button>
                      ) : (
                        <span className="text-xs text-text-subtle">{t('hosting.profileOnly')}</span>
                      )}
                    </div>
                  ))}
                {options.length > 0 && (
                  <details open={!available.length && !linked.length}>
                    <summary className="cursor-pointer text-xs text-text-muted">
                      {t('hosting.addSubscription')}
                    </summary>
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      {options.map((p) => (
                        <Button
                          type="button"
                          key={p.id}
                          variant="ghost"
                          className="justify-start gap-2 text-xs"
                          onClick={() => run(() => link(target, p, ++generation.current))}
                        >
                          <ProviderLogo id={p.seedId} name={p.name} size={16} />
                          {p.name}
                        </Button>
                      ))}
                    </div>
                  </details>
                )}
              </>
            )}
          </fieldset>
          {approval && (
            <div role="status" className="space-y-2 rounded-lg bg-elevated p-3">
              <div>{t('hosting.approve', { name: approval.name, server: target.name })}</div>
              {approval.code && (
                <code className="block select-all text-lg tracking-widest">{approval.code}</code>
              )}
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  generation.current++
                  setApproval(undefined)
                }}
              >
                {t('common.cancel')}
              </Button>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              type="button"
              disabled={busy}
              onClick={() => {
                setError('')
                setTarget(undefined)
              }}
            >
              {t('hosting.skip')}
            </Button>
            <Button disabled={busy} variant="primary">
              {t(busy ? 'hosting.busy' : 'hosting.bring')}
            </Button>
          </div>
        </form>
      ) : (
        <>
          {servers.map((s) => (
            <div
              key={s.id}
              className="flex flex-wrap items-center gap-3 border-b border-border pb-3"
            >
              <Server size={16} />
              <div className="mr-auto">
                <div>{s.name}</div>
                <div className="text-xs text-text-muted">
                  {s.address}{' '}
                  {s.online !== undefined && t(s.online ? 'hosting.online' : 'hosting.offline')}
                </div>
              </div>
              <Button size="sm" disabled={busy} onClick={() => run(() => openSetup(s))}>
                {t('hosting.bring')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(t('hosting.confirmForget', { server: s.name })))
                    run(async () => {
                      await api.hosting.forget(s.id)
                      await reloadHosts()
                    })
                }}
              >
                {t('hosting.forget')}
              </Button>
            </div>
          ))}
          <form
            className={card}
            onSubmit={(e) => {
              e.preventDefault()
              const form = e.currentTarget
              const data = new FormData(form)
              run(async () => {
                const host = await api.hosting.pair(
                  String(data.get('name')),
                  String(data.get('address')),
                  String(data.get('pair'))
                )
                form.reset()
                await reloadHosts()
                const state = await refreshHost(host)
                if (!state) {
                  setError(t('hosting.error'))
                  return
                }
                setLinked(state.accounts)
                setSuggestions(state.profiles)
                setActive(state.providerId)
                if (data.has('sync')) {
                  try {
                    await sync(host, {
                      skills: true,
                      mcp: true,
                      preferences: true,
                      profiles: !!state.profiles
                    })
                    if (!state.accounts?.length) setTarget(host)
                  } catch {
                    setTarget(host)
                    setError(t('hosting.syncFailed'))
                  }
                } else setNotice(t('hosting.paired'))
              }, true)
            }}
          >
            <h3 className="font-medium">{t('hosting.connect')}</h3>
            <p className="text-xs leading-relaxed text-text-muted">{t('hosting.install')}</p>
            <code className="block select-text break-all rounded-lg bg-bg p-3 text-xs">
              curl -fsSL https://roxy.gg/hosting/install.sh | sudo --preserve-env=SSH_CONNECTION
              bash
            </code>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                {t('hosting.name')}
                <Input required maxLength={48} name="name" />
              </label>
              <label className="space-y-1 text-xs">
                {t('hosting.address')}
                <Input required name="address" placeholder="192.168.1.42:7443" />
              </label>
            </div>
            <label className="block space-y-1 text-xs">
              {t('hosting.key')}
              <Input
                required
                type="password"
                autoComplete="off"
                name="pair"
                placeholder="rxhost_pair_..."
              />
            </label>
            <label className="flex items-start gap-2 text-xs leading-relaxed">
              <input type="checkbox" className="mt-0.5" name="sync" defaultChecked />
              <span>
                <span className="block font-medium">{t('hosting.bring')}</span>
                <span className="text-text-muted">{t('hosting.syncDescription')}</span>
              </span>
            </label>
            <p className="text-xs leading-relaxed text-text-muted">{t('hosting.trust')}</p>
            <div className="flex justify-end">
              <Button variant="primary" disabled={busy}>
                {t(busy ? 'hosting.busy' : 'hosting.connect')}
                <ArrowRight size={14} />
              </Button>
            </div>
          </form>
        </>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs text-success">
          {notice}
        </p>
      )}
    </div>
  )
}
