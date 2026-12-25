// Drive the built main, preload and renderer with a clean, disposable profile.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { app, clipboard } = require('electron')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const {
  StreamableHTTPClientTransport
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js')

assert(['https:', 'http:'].includes(new URL(process.env.ROXY_MCP_RELAY).protocol))
if (!process.env.ROXY_MCP_RELAY.startsWith('https://'))
  assert.equal(new URL(process.env.ROXY_MCP_RELAY).hostname, '127.0.0.1')
app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'roxy-mcp-ui-')))
process.env.ROXY_TRACK_DISABLE = '1'
process.env.ROXY_SKILLS = '0'
delete process.env.ELECTRON_RENDERER_URL
let token
clipboard.writeText = (text) => {
  token = text
}

async function test() {
  const created = once(app, 'browser-window-created')
  require('../out/main/index.js')
  const [, win] = await created
  const page = win.webContents
  const run = (code) => page.executeJavaScript(code)
  await once(page, 'did-finish-load')
  await run('window.roxy.settings.completeOnboarding()')
  page.reload()
  await once(page, 'did-finish-load')
  await run(`location.hash = '/settings/mcp-tunnel'`)
  const panel = `document.querySelector('#settings-mcp-tunnel-panel')`
  const button = `${panel}?.querySelector('button')`
  async function waitFor(check) {
    for (let i = 0; i < 160; i++) {
      if (await run(check)) return
      await delay(100)
    }
    throw new Error(`Timed out: ${check}`)
  }
  await waitFor(`${button}?.disabled === false`)
  assert.equal(await run(`${panel}.querySelectorAll('button').length`), 1)
  assert.equal(await run(`${panel}.querySelectorAll('[role=switch]').length`), 0)
  assert.equal(await run('window.roxy.mcpTunnel.status().then(s => s.phase)'), 'off')
  await run(`${button}.click()`)
  await waitFor(`!!${panel}?.querySelector('code')`)
  assert.equal(await run(`${panel}.querySelector('[role=status]').textContent`), 'Live')
  const url = new URL(await run(`${panel}.querySelector('code').textContent`))
  assert.equal(url.origin, process.env.ROXY_MCP_RELAY)
  await run(`${panel}.querySelector('button:has(.lucide-key-round)').click()`)
  await waitFor(`!!${panel}.querySelector('.lucide-check')`)
  assert(token && !url.href.includes(token))
  const headers = { Authorization: `Bearer ${token}` }
  const client = new Client({ name: 'ui-test', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(url, { requestInit: { headers, redirect: 'error' } })
  )
  const { tools } = await client.listTools()
  assert.equal(tools.length, 15)
  assert(tools.some((tool) => tool.name === 'chat_queue'))
  await client.close()
  await run(`${button}.click()`)
  await waitFor(`${panel} && !${panel}.querySelector('code')`)
  assert.equal(await run('window.roxy.mcpTunnel.status().then(s => s.phase)'), 'off')
  await delay(500)
  assert.equal((await fetch(url, { headers })).status, 401)
  console.log(
    'Built Electron UI: Start, token copy, public MCP discovery, Stop and revocation passed'
  )
}

setTimeout(() => app.exit(1), 60_000)
test()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
