import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { clipboard } from 'electron'
import WebSocket from 'ws'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { McpTunnelState } from '../../shared/api'
import { tunnelServer } from './mcp-tunnel-tools'

let state: McpTunnelState = { phase: 'off' }
let host:
  | {
      socket: WebSocket
      token: string
      timeout: NodeJS.Timeout
      notify: (state: McpTunnelState) => void
    }
  | undefined

export function tunnelStatus(): McpTunnelState {
  return state
}

export function copyTunnelToken(): void {
  if (!host || state.phase !== 'online' || state.expiresAt <= Date.now())
    throw new Error('Tunnel offline')
  clipboard.writeText(host.token)
}

export function stopTunnel(phase: 'off' | 'expired' | 'error' = 'off'): McpTunnelState {
  const old = host
  host = undefined
  state = { phase }
  if (old) {
    clearTimeout(old.timeout)
    old.socket.terminate()
    old.notify(state)
  }
  return state
}

export function startTunnel(
  control: boolean,
  notify: (state: McpTunnelState) => void
): McpTunnelState {
  if (host) return state
  if (process.env.ROXY_MCP === '0') return stopTunnel('error')
  const token = randomBytes(32).toString('base64url')
  let base: URL
  let socket: WebSocket
  try {
    base = new URL(process.env.ROXY_MCP_RELAY || 'https://roxy.gg')
    if (base.username || base.password || base.pathname !== '/' || base.search || base.hash)
      return stopTunnel('error')
    if (
      base.protocol !== 'https:' &&
      !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
    )
      return stopTunnel('error')
    socket = new WebSocket(base.origin.replace(/^http/, 'ws') + '/api/mcp/host', {
      headers: { 'X-Roxy-Verifier': createHash('sha256').update(token).digest('hex') },
      handshakeTimeout: 10000,
      maxPayload: 128 * 1024,
      perMessageDeflate: false
    })
  } catch {
    return stopTunnel('error')
  }
  state = { phase: 'starting', control }
  const fail = (): void => {
    if (host?.socket === socket) stopTunnel('error')
  }
  host = { socket, token, notify, timeout: setTimeout(fail, 12000) }
  socket.on('error', fail)
  socket.on('close', fail)
  // Fail closed on a silent partition, even when the OS still considers TCP open.
  let lastPing = Date.now()
  socket.on('ping', () => {
    lastPing = Date.now()
  })
  const watchdog = setInterval(() => {
    if (Date.now() - lastPing > 60000) fail()
  }, 15000)
  socket.once('close', () => clearInterval(watchdog))
  const active = (): boolean =>
    host?.socket === socket && state.phase === 'online' && state.expiresAt > Date.now()
  let inFlight = 0
  socket.on('message', async (raw) => {
    if (host?.socket !== socket) return
    try {
      const frame = JSON.parse(raw.toString())
      if (state.phase === 'starting') {
        const { id, expiresAt } = frame
        if (
          typeof id !== 'string' ||
          !/^[a-f0-9-]{36}$/.test(id) ||
          !Number.isSafeInteger(expiresAt) ||
          expiresAt <= Date.now() ||
          expiresAt > Date.now() + 13 * 3600000
        )
          return fail()
        clearTimeout(host.timeout)
        host.timeout = setTimeout(() => {
          if (host?.socket === socket) stopTunnel('expired')
        }, expiresAt - Date.now())
        state = { phase: 'online', control, url: `${base.origin}/api/mcp/${id}`, expiresAt }
        notify(state)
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
      const server = tunnelServer(control, active)
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
      inFlight++
      try {
        await server.connect(transport)
        const request = new Request(`${base.origin}/api/mcp`, {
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
  return state
}
