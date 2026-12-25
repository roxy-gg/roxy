import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, clipboard, safeStorage } from 'electron'
import WebSocket from 'ws'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { McpTunnelState } from '../../shared/api'
import { tunnelServer } from './mcp-tunnel-tools'

type Credentials = { origin: string; token: string; hostKey: string }
type Host = Credentials & {
  socket?: WebSocket
  retry?: NodeJS.Timeout
  persistent: boolean
  attempts: number
}
let state: McpTunnelState = { phase: 'off' }
let host: Host | undefined
let notify: (next: McpTunnelState) => void = () => {}
const credentialFile = (): string => join(app.getPath('userData'), 'mcp-tunnel.enc')

function relayOrigin(): string {
  const base = new URL(process.env.ROXY_MCP_RELAY || 'https://roxy.gg')
  const local =
    base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)
  if (
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash ||
    (base.protocol !== 'https:' && !local)
  )
    throw new Error('Invalid MCP relay')
  return base.origin
}

function secureStorage(): boolean {
  return (
    safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  )
}

export function tunnelStatus(): McpTunnelState {
  return state
}

export function copyTunnelToken(): void {
  if (!host || state.phase !== 'online') throw new Error('Tunnel offline')
  clipboard.writeText(host.token)
}

// Closing Roxy takes the desktop offline. Only an explicit Stop forgets the grant.
export function shutdownTunnel(): void {
  const old = host
  host = undefined
  state = { phase: 'off' }
  clearTimeout(old?.retry)
  old?.socket?.terminate()
}

export function stopTunnel(): McpTunnelState {
  shutdownTunnel()
  try {
    rmSync(credentialFile(), { force: true })
  } catch {
    state = { phase: 'storage-error' }
  }
  notify(state)
  return state
}

export function restoreTunnel(onState: typeof notify): void {
  notify = onState
  if (host || !existsSync(credentialFile())) return
  try {
    if (!secureStorage()) throw new Error('Keychain unavailable')
    const { origin, token, hostKey } = JSON.parse(
      safeStorage.decryptString(readFileSync(credentialFile()))
    )
    if (
      origin !== relayOrigin() ||
      process.env.ROXY_MCP === '0' ||
      typeof token !== 'string' ||
      !/^[\w-]{43}$/.test(token) ||
      typeof hostKey !== 'string' ||
      !/^[\w-]{43}$/.test(hostKey)
    )
      throw new Error('Invalid saved grant')
    host = { origin, token, hostKey, persistent: true, attempts: 0 }
    connect(host)
  } catch {
    state = { phase: 'storage-error' }
  }
}

export function startTunnel(): McpTunnelState {
  if (host) return state
  if (existsSync(credentialFile())) return (state = { phase: 'storage-error' })
  if (process.env.ROXY_MCP === '0') return (state = { phase: 'error' })
  try {
    const origin = relayOrigin()
    const credentials: Credentials = {
      origin,
      token: randomBytes(32).toString('base64url'),
      hostKey: randomBytes(32).toString('base64url')
    }
    // Quick Tunnel hostnames are disposable. Never send a saved grant to a new origin.
    const persistent = !new URL(origin).hostname.endsWith('.trycloudflare.com') && secureStorage()
    if (persistent)
      writeFileSync(credentialFile(), safeStorage.encryptString(JSON.stringify(credentials)), {
        mode: 0o600,
        flag: 'wx'
      })
    host = { ...credentials, persistent, attempts: 0 }
    connect(host)
  } catch {
    state = { phase: existsSync(credentialFile()) ? 'storage-error' : 'error' }
  }
  return state
}

function connect(current: Host): void {
  if (host !== current) return
  const { origin, token, hostKey, persistent } = current
  const verifier = createHash('sha256').update(token).digest('hex')
  const id = createHash('sha256').update(`${hostKey}:${verifier}`).digest('base64url')
  const url = `${origin}/api/mcp/${id}`
  const status = (phase: 'starting' | 'online' | 'reconnecting'): void => {
    state = { phase, url, persistent }
    notify(state)
  }
  if (!current.attempts) status('starting')
  const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/api/mcp/host', {
    headers: { 'X-Roxy-Verifier': verifier, 'X-Roxy-Host-Key': hostKey },
    handshakeTimeout: 10000,
    maxPayload: 128 * 1024,
    perMessageDeflate: false
  })
  current.socket = socket
  const fail = (): void => {
    if (host !== current || current.socket !== socket) return
    current.socket = undefined
    socket.terminate()
    status('reconnecting')
    const wait = Math.min(30000, 1000 * 2 ** current.attempts++)
    current.retry = setTimeout(() => connect(current), wait + Math.random() * 500)
  }
  socket.on('error', fail)
  socket.on('close', fail)
  let lastPing = Date.now()
  socket.on('ping', () => {
    lastPing = Date.now()
  })
  const hello = setTimeout(fail, 12000)
  const watchdog = setInterval(() => {
    if (Date.now() - lastPing > 60000) fail()
  }, 15000)
  socket.once('close', () => {
    clearTimeout(hello)
    clearInterval(watchdog)
  })
  const active = (): boolean =>
    host === current && current.socket === socket && state.phase === 'online'
  let inFlight = 0
  socket.on('message', async (raw) => {
    if (host !== current || current.socket !== socket) return
    try {
      const frame = JSON.parse(raw.toString())
      if (state.phase !== 'online') {
        if (frame.id !== id) return fail()
        clearTimeout(hello)
        current.attempts = 0
        status('online')
        return
      }
      if (
        !active() ||
        typeof frame.token !== 'string' ||
        !/^[\w-]{43}$/.test(frame.token) ||
        !timingSafeEqual(Buffer.from(token), Buffer.from(frame.token)) ||
        typeof frame.key !== 'string' ||
        Array.isArray(frame.body)
      )
        return
      const { key, body, accept, version } = frame
      if (inFlight >= 8) return socket.send(JSON.stringify({ key, status: 429 }))
      // Each POST gets its own stateless SDK server and request-id space.
      const server = tunnelServer(active)
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
      inFlight++
      try {
        await server.connect(transport)
        const request = new Request(url, {
          method: 'POST',
          headers: {
            accept,
            'content-type': 'application/json',
            ...(version ? { 'mcp-protocol-version': version } : {})
          }
        })
        const response = await transport.handleRequest(request, { parsedBody: body })
        const reply = JSON.stringify({
          key,
          status: response.status,
          body: response.status === 202 ? null : await response.json()
        })
        if (active())
          socket.send(
            Buffer.byteLength(reply) <= 512 * 1024 ? reply : JSON.stringify({ key, status: 500 })
          )
      } catch {
        if (active()) socket.send(JSON.stringify({ key, status: 500 }))
      } finally {
        inFlight--
        await server.close()
      }
    } catch {
      fail()
    }
  })
}
