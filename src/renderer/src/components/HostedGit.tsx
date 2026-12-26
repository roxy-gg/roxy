import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { GitBranch, CheckCircle2 } from 'lucide-react'
import { FORGE_NAMES } from '@shared/forge'
import { gitProvider, type GitAccount, type GitProvider, type HostAction } from '@shared/hosting'
import { Button, Input } from './ui'

export function HostedGit({
  server,
  accounts,
  oauth,
  connect,
  disconnect
}: {
  server: string
  accounts?: GitAccount[]
  oauth?: GitProvider[]
  connect: (action: Extract<HostAction, { op: 'signInGit' }>) => void
  disconnect: (account: GitAccount) => void
}): JSX.Element {
  const { t } = useTranslation()
  const [selected, setSelected] = useState<GitProvider>()
  const [token, setToken] = useState(false)
  if (!accounts) return <p className="text-xs text-text-muted">{t('hosting.gitUpgrade')}</p>
  return (
    <>
      <p className="text-xs leading-relaxed text-text-muted">{t('hosting.gitBody', { server })}</p>
      <div className="divide-y divide-border">
        {gitProvider.options.map((provider) => {
          const name = FORGE_NAMES[provider]
          const account = accounts.find((a) => a.provider === provider)
          const configured = oauth?.includes(provider)
          const expanded = selected === provider
          return (
            <div key={provider} className="py-3">
              <div className="flex flex-wrap items-center gap-2">
                {account && !account.needsLogin ? (
                  <CheckCircle2 className="text-success" size={18} />
                ) : (
                  <GitBranch size={18} className="text-text-muted" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{name}</div>
                  <div className="truncate text-xs text-text-muted">
                    {account
                      ? [account.identity, account.organization].filter(Boolean).join(' / ')
                      : t('hosting.gitMissing')}
                  </div>
                  {account && (
                    <div
                      className={
                        account.needsLogin ? 'text-xs text-danger' : 'text-xs text-text-muted'
                      }
                    >
                      {t(
                        account.needsLogin
                          ? 'settings.providers.needsReconnect'
                          : account.renewable
                            ? 'hosting.gitRefresh'
                            : 'hosting.gitManual'
                      )}
                    </div>
                  )}
                </div>
                {account && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      if (window.confirm(t('hosting.gitConfirm', { server, name }))) {
                        setSelected(undefined)
                        disconnect(account)
                      }
                    }}
                  >
                    {t('settings.providers.disconnect')}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  aria-expanded={expanded}
                  data-host-git={provider}
                  onClick={() => {
                    setSelected(expanded ? undefined : provider)
                    setToken(false)
                  }}
                >
                  {t(
                    expanded
                      ? 'common.cancel'
                      : account
                        ? 'settings.providers.reconnect'
                        : 'hosting.linkAccount'
                  )}
                </Button>
              </div>
              {expanded && (
                <form
                  autoComplete="off"
                  className="mt-3 space-y-3 rounded-lg bg-bg p-3 text-xs"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const form = event.currentTarget
                    const data = new FormData(form)
                    const organization =
                      account?.organization ?? (data.get('org')?.toString() || undefined)
                    const method = token
                      ? { type: 'token' as const, token: String(data.get('token')).trim() }
                      : { type: 'device' as const, clientId: data.get('clientId')?.toString() }
                    form.reset()
                    setSelected(undefined)
                    connect({
                      op: 'signInGit',
                      provider,
                      method,
                      organization,
                      revision: account?.revision
                    })
                  }}
                >
                  {provider === 'azure-devops' && !account && (
                    <label className="block space-y-1">
                      {t('hosting.gitOrg')}
                      <Input name="org" required pattern="[A-Za-z0-9][A-Za-z0-9\-]{0,49}" />
                    </label>
                  )}
                  {token ? (
                    <>
                      <label className="block space-y-1">
                        {t('hosting.gitTokenLabel')}
                        <Input
                          key="token"
                          required
                          autoFocus
                          type="password"
                          autoComplete="new-password"
                          maxLength={8192}
                          name="token"
                        />
                      </label>
                      <p className="leading-relaxed text-text-muted">{t('hosting.gitTokenHelp')}</p>
                      {provider === 'gitlab' && (
                        <p className="text-text-muted">{t('hosting.gitLabScope')}</p>
                      )}
                    </>
                  ) : (
                    <>
                      {!configured && (
                        <>
                          <label className="block space-y-1">
                            {t('hosting.gitApp')}
                            <Input
                              key="client"
                              required
                              name="clientId"
                              pattern="[a-zA-Z0-9._\-]{3,128}"
                            />
                          </label>
                          <p className="leading-relaxed text-text-muted">
                            {t('hosting.gitAppHelp')}
                          </p>
                        </>
                      )}
                      <p className="leading-relaxed text-text-muted">
                        {t('hosting.gitAuthorize', { server })}
                      </p>
                    </>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      className="text-text-muted hover:text-text underline underline-offset-2"
                      type="button"
                      onClick={() => setToken(!token)}
                    >
                      {t(token ? 'hosting.gitSignIn' : 'hosting.gitToken')}
                    </button>
                    <Button type="submit" size="sm">
                      {t(token ? 'hosting.linkAccount' : 'hosting.gitSignIn')}
                    </Button>
                  </div>
                </form>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}
