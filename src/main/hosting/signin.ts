import { createServer } from 'node:http'
import { shell } from 'electron'

// Only known provider pages may open in the desktop browser. Never accept an
// arbitrary loopback listener or URL from a paired host.
const redirects: Record<string, [string, string]> = {
  'codex-subscription': [
    'https://auth.openai.com/oauth/authorize',
    'http://localhost:1455/auth/callback'
  ],
  'gemini-subscription': [
    'https://accounts.google.com/o/oauth2/v2/auth',
    'http://localhost:51121/oauth-callback'
  ],
  'claude-subscription': ['https://claude.ai/oauth/authorize', 'http://localhost:54545/callback'],
  'devin-subscription': ['https://app.devin.ai/auth/cli/continue', 'http://127.0.0.1:8317/callback']
}
const devices: Record<string, string[]> = {
  'github-copilot': ['github.com'],
  'kimi-subscription': ['kimi.com', 'kimi.ai'],
  'grok-subscription': ['x.ai', 'grok.com'],
  'meta-subscription': ['meta.com', 'meta.ai']
}

export async function openApproval(
  seedId: string,
  raw: string,
  submit: (state: string, code: string) => Promise<void>,
  open = shell.openExternal,
  localProxyPort?: number
): Promise<() => void> {
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash)
    throw Error('provider')
  const redirect = url.searchParams.get('redirect_uri')
  if (!redirect) {
    if (
      !devices[seedId]?.some(
        (domain) => url.hostname === domain || url.hostname.endsWith('.' + domain)
      )
    )
      throw Error('provider')
    if (seedId === 'github-copilot' && url.href !== 'https://github.com/login/device')
      throw Error('provider')
    await open(url.href)
    return () => {}
  }
  const spec = redirects[seedId]
  const state = url.searchParams.get('state')
  const target = new URL(redirect)
  if (
    !state ||
    !spec ||
    url.origin + url.pathname !== spec[0] ||
    url.searchParams.getAll('redirect_uri').length !== 1 ||
    url.searchParams.getAll('state').length !== 1
  )
    throw Error('provider')
  if (seedId === 'devin-subscription') {
    if (!/^http:\/\/127\.0\.0\.1:83(?:1[7-9]|[2-9]\d)\/callback$/.test(redirect))
      throw Error('provider')
    if (localProxyPort !== undefined) {
      if (Number(target.port) !== localProxyPort) throw Error('provider')
      await open(url.href)
      return () => {}
    }
  } else if (redirect !== spec[1]) throw Error('provider')
  let consumed = false
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) {
      res.writeHead(400).end()
      return
    }
    const incoming = new URL(target.origin + req.url)
    const code = incoming.searchParams.get('code')
    if (
      consumed ||
      req.method !== 'GET' ||
      req.headers.host !== target.host ||
      incoming.origin !== target.origin ||
      incoming.pathname !== target.pathname ||
      incoming.searchParams.get('state') !== state ||
      !code
    ) {
      res.writeHead(400).end()
      return
    }
    consumed = true
    try {
      await submit(state, code)
      res
        .writeHead(200, { 'Content-Type': 'text/plain' })
        .end('Roxy: return to the app to finish signing in.')
    } catch {
      res.writeHead(502).end()
    } finally {
      close()
    }
  })
  function close(): void {
    clearTimeout(timer)
    server.close()
  }
  const timer = setTimeout(close, 300000)
  try {
    await new Promise<void>((resolve, reject) =>
      server.once('error', reject).listen(Number(target.port), '127.0.0.1', () => resolve())
    )
    await open(url.href)
    return close
  } catch (e) {
    close()
    throw e
  }
}
