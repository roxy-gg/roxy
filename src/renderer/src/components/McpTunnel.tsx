import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Cable, Check, Copy, KeyRound } from 'lucide-react'
import { useRoxyStore } from '../lib/store'
import { api } from '../lib/api'
import { Button, Switch } from './ui'

export function McpTunnel(): JSX.Element {
  const { t } = useTranslation()
  const state = useRoxyStore((s) => s.mcpTunnel)
  const [control, setControl] = useState(false)
  const [busy, setBusy] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [copied, setCopied] = useState<'url' | 'token' | 'error' | null>(null)
  const running = state?.phase === 'online' || state?.phase === 'starting'

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), 2500)
    return () => clearTimeout(timer)
  }, [copied])

  async function toggle(): Promise<void> {
    setBusy(true)
    setCopied(null)
    try {
      const next = await (running ? api.mcpTunnel.stop() : api.mcpTunnel.start(control))
      useRoxyStore.setState({ mcpTunnel: next })
      setControl(false)
      setUnavailable(false)
    } catch {
      setUnavailable(true)
    } finally {
      setBusy(false)
    }
  }

  async function copy(which: 'url' | 'token'): Promise<void> {
    if (state?.phase !== 'online') return
    try {
      if (which === 'url') await navigator.clipboard.writeText(state.url)
      else await api.mcpTunnel.copyToken()
      setCopied(which)
    } catch {
      setCopied('error')
    }
  }

  return (
    <section
      aria-labelledby="settings-mcp-tunnel-heading"
      className="sq sq-xl sq-ring mb-6 flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 text-xs text-text-muted"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3
          id="settings-mcp-tunnel-heading"
          className="flex items-center gap-2 text-sm font-medium text-text"
        >
          <Cable className="size-4" />
          {t('mcpTunnel.heading')}
        </h3>
        <span role="status" className="me-auto text-success">
          {state?.phase === 'starting' && t('mcpTunnel.starting')}
          {state?.phase === 'online' &&
            t('mcpTunnel.online', {
              time: new Date(state.expiresAt).toLocaleString(undefined, {
                weekday: 'short',
                hour: 'numeric',
                minute: '2-digit'
              })
            })}
        </span>
        <Button
          size="sm"
          variant={running ? 'danger' : 'primary'}
          disabled={busy || !state || (unavailable && !running)}
          onClick={() => void toggle()}
        >
          {running ? t('mcpTunnel.stop') : t('mcpTunnel.start')}
        </Button>
      </div>
      <p className="leading-relaxed">{t('mcpTunnel.readAccess')}</p>
      {running ? (
        <p className="font-medium text-text">
          {state.control ? t('mcpTunnel.controlActive') : t('mcpTunnel.readOnly')}
        </p>
      ) : (
        <div className="flex items-center justify-between gap-3 text-text">
          {t('mcpTunnel.control')}
          <Switch
            checked={control}
            disabled={busy || !state}
            label={t('mcpTunnel.control')}
            onChange={setControl}
          />
        </div>
      )}
      {(running ? state.control : control) && (
        <p className="leading-relaxed text-warning">{t('mcpTunnel.controlWarning')}</p>
      )}
      {state?.phase === 'online' && (
        <div className="flex flex-col gap-3 border-t border-border pt-3">
          <p className="leading-relaxed">{t('mcpTunnel.setup')}</p>
          <code dir="ltr" className="select-text break-all rounded-md bg-bg px-3 py-2 text-text">
            {state.url}
          </code>
          <div className="flex flex-wrap gap-2" aria-live="polite">
            <Button size="sm" onClick={() => void copy('url')}>
              {copied === 'url' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied === 'url' ? t('chat.copied') : t('mcpTunnel.copyUrl')}
            </Button>
            <Button size="sm" onClick={() => void copy('token')}>
              {copied === 'token' ? (
                <Check className="size-3.5" />
              ) : (
                <KeyRound className="size-3.5" />
              )}
              {copied === 'token' ? t('chat.copied') : t('mcpTunnel.copyToken')}
            </Button>
          </div>
          {copied === 'error' && (
            <p role="alert" className="text-danger">
              {t('mcpTunnel.copyFailed')}
            </p>
          )}
          <p>{t('mcpTunnel.stopHint')}</p>
        </div>
      )}
      {unavailable && (
        <p role="alert" className="text-danger">
          {t('mcpTunnel.unavailable')}
        </p>
      )}
      {state?.phase === 'error' && (
        <p role="alert" className="text-danger">
          {t('mcpTunnel.error')}
        </p>
      )}
      {state?.phase === 'expired' && <p role="status">{t('mcpTunnel.expired')}</p>}
    </section>
  )
}
