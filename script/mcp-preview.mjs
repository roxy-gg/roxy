// Temporary public preview of the same relay that ships with roxy.gg. Only
// the isolated MCP listener is reachable, never the Electron/Vite dev server.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import electron from 'electron'

const smoke = process.argv.includes('--smoke')
const ui = process.argv.includes('--ui-test')
const entry = smoke ? 'test/.out/mcp-tunnel.cjs' : 'out/main/index.js'
await access(entry).catch(() => {
  throw new Error('Run npm run build in roxy first.')
})
const web = path.resolve(process.env.ROXY_GG_DIR || '../roxy.gg', 'package.json')
const { createMcpRelay } = createRequire(web)('tsx/cjs/api').require(
  './src/server/mcp-relay.ts',
  web
)
const relay = createMcpRelay()
relay.listen(3118, '127.0.0.1')
await once(relay, 'listening')

const edge = spawn(
  process.env.CLOUDFLARED_BIN || 'cloudflared',
  ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', 'http://127.0.0.1:3118'],
  { stdio: ['ignore', 'ignore', 'pipe'] }
)
let closed = false
function shutdown() {
  if (closed) return
  closed = true
  edge.kill()
  relay.close()
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
process.once('exit', shutdown)
edge.once('error', () => {
  console.error('Could not launch cloudflared. Install it or set CLOUDFLARED_BIN.')
  process.exitCode = 1
  shutdown()
})
edge.once('exit', () => {
  if (!closed) {
    console.error('Temporary relay disconnected. Restart the preview to reconnect.')
    process.exitCode = 1
    shutdown()
  }
})

try {
  console.log('Waiting for the temporary Cloudflare endpoint and DNS...')
  const timeout = setTimeout(shutdown, 180_000)
  let origin
  const lines = createInterface({ input: edge.stderr })
  lines.on('line', (line) => {
    origin ??= line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0]
  })
  while (!closed) {
    await delay(1500)
    if (!origin || closed) continue
    try {
      const health = await fetch(`${origin}/api/mcp/health`, {
        signal: AbortSignal.timeout(5000),
        redirect: 'error'
      })
      if (health.ok && (await health.json()).service === 'roxy-mcp') break
    } catch {
      // The hostname is announced before the edge and DNS are necessarily ready.
    }
  }
  clearTimeout(timeout)
  if (closed) throw new Error('MCP preview did not start.')
  console.log(
    `Relay ready: ${origin}. ${smoke ? 'Testing with synthetic data.' : 'Open Settings > Add-ons > MCP Tunnel > Start Tunnel.'}`
  )
  const desktop = spawn(electron, [ui ? 'test/mcp-tunnel-ui.cjs' : smoke ? entry : '.'], {
    stdio: 'inherit',
    env: { ...process.env, [smoke ? 'ROXY_TEST_MCP_RELAY' : 'ROXY_MCP_RELAY']: origin }
  })
  const [code] = await once(desktop, 'exit')
  if (code !== 0) process.exitCode = code ?? 1
} finally {
  shutdown()
}
