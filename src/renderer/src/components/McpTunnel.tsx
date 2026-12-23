import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Cable, Check, Copy, KeyRound } from 'lucide-react'
import { useRoxyStore } from '../lib/store'
import { api } from '../lib/api'
import { Button } from './ui'

export function McpTunnel(): JSX.Element {
  const { t } = useTranslation()
  const state = useRoxyStore((s) => s.mcpTunnel)
  const [busy, setBusy] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [copied, setCopied] = useState<'url' | 'token' | 'error' | null>(null)
  const running = state && ('url' in state || state.phase === 'storage-error')

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), 2500)
    return () => clearTimeout(timer)
  }, [copied])

  async function toggle(): Promise<void> {
    setBusy(true)
    setCopied(null)
    try {
      const next = await (running ? api.mcpTunnel.stop() : api.mcpTunnel.start())
      useRoxyStore.setState({ mcpTunnel: next })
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
        <span
          role="status"
          className={state?.phase === 'online' ? 'me-auto text-success' : 'me-auto'}
        >
          {state?.phase === 'starting' && t('mcpTunnel.starting')}
          {state?.phase === 'reconnecting' && t('mcpTunnel.reconnecting')}
          {state?.phase === 'online' && t('mcpTunnel.live')}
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
      <p className="leading-relaxed">{t('mcpTunnel.access')}</p>
      {state && 'url' in state && !state.persistent && <p>{t('mcpTunnel.temporary')}</p>}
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
          <p>{t('mcpTunnel.revoke')}</p>
        </div>
      )}
      {unavailable && (
        <p role="alert" className="text-danger">
          {t('mcpTunnel.unknown')}
        </p>
      )}
      {state?.phase === 'error' && (
        <p role="alert" className="text-danger">
          {t('mcpTunnel.startFailed')}
        </p>
      )}
      {state?.phase === 'storage-error' && (
        <p role="alert" className="text-danger">
          {t('mcpTunnel.storageError')}
        </p>
      )}
    </section>
  )
}
