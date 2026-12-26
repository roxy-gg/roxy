/**
 * Live integration check for the CLIProxyAPI sidecar service.
 *
 * This is deliberately NOT part of `npm run smoke`: it downloads a ~20MB release
 * from GitHub and spawns a real process, which is the wrong thing to do on every
 * commit. It exists because the parts most likely to break — asset naming,
 * checksum verification, extraction, config generation, the spawn, the health
 * gate, and the Management API contract — cannot be covered by a pure unit test.
 *
 * Run: npx electron test/.out/cliproxy.cjs  (see the command at the bottom)
 * or:  npm run smoke:cliproxy
 *
 * It stops short of an actual OAuth login (that needs a human and a real
 * ChatGPT account) but does verify that the login endpoint hands back a usable
 * authorization URL, which is the last step Roxy controls.
 */
import { createHash } from 'node:crypto'
import net from 'node:net'
import { createReadStream, mkdtempSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { app, BrowserWindow } from 'electron'
import * as repo from '../src/main/db/repo'
import { closeDb } from '../src/main/db/database'
import {
  CLAUDE_PROVIDER_ID,
  CODEX_PROVIDER_ID,
  GEMINI_PROVIDER_ID,
  KIMI_PROVIDER_ID,
  GROK_PROVIDER_ID,
  META_PROVIDER_ID,
  DEVIN_PROVIDER_ID,
  upstreamFor,
  checksumsUrl,
  releaseAsset,
  sha256For
} from '../src/shared/cliproxy'
import {
  baseUrl,
  disconnect,
  describeBadDownload,
  ensureRunning,
  installFromFile,
  installHostedGrant,
  signInForHost,
  extract,
  listProxyModels,
  localApiKey,
  prefixForAuthFile,
  reconcileConnections,
  prepareConnection,
  routeModel,
  listConnectionModels,
  disconnectConnection,
  pollLogin,
  PINNED_SHA256,
  shutdownCliProxy,
  startLogin,
  status,
  stop
} from '../src/main/services/cliproxy'
import { listModels } from '../src/main/services/models'

let pass = 0
const fails: string[] = []

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    pass++
    console.log(`  \u2713 ${name}`)
  } else {
    fails.push(name)
    console.error(`  \u2717 ${name}${detail ? ` \u2014 ${detail}` : ''}`)
  }
}

// Throwaway userData so this never touches a real install's tokens.
const tmp = mkdtempSync(path.join(os.tmpdir(), 'roxy-cliproxy-test-'))
app.setPath('userData', tmp)
app.on('window-all-closed', () => undefined)

async function main(): Promise<void> {
  // ---- initial state ----
  const before = await status()
  check('starts not-installed on a fresh userData', before.status === 'not-installed')
  check('no port before starting', before.port === null)
  check('no accounts before signing in', before.accounts.length === 0)

  // ---- install + start (downloads, verifies, extracts, spawns, health-checks) ----
  console.log('  … downloading + starting the sidecar (this takes a moment)')
  const started = Date.now()
  // Exercise progress IPC: a windowless test misses Chromium buffer corruption.
  const window = new BrowserWindow({ show: false })
  let url: string
  try {
    await window.loadURL('about:blank')
    url = await ensureRunning()
    check('download verifies while broadcasting progress to a window', true)
  } finally {
    window.destroy()
  }
  console.log(`  … up in ${((Date.now() - started) / 1000).toFixed(1)}s`)

  check('ensureRunning returns a loopback base URL', /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(url))
  const running = await status()
  check('status is running', running.status === 'running', running.error)
  check('a port was assigned', typeof running.port === 'number')
  check('baseUrl() agrees with ensureRunning', baseUrl() === url)
  check('download reported completion', running.progress === 100)

  // The binary landed where the service expects it, and it is executable.
  const bin = path.join(
    tmp,
    'cliproxy',
    `v${running.version}`,
    process.platform === 'win32' ? 'cli-proxy-api.exe' : 'cli-proxy-api'
  )
  check('binary extracted to the versioned install dir', await exists(bin))

  // ---- the generated config ----
  const config = await fs.readFile(path.join(tmp, 'cliproxy', 'config.yaml'), 'utf8')
  check('config binds loopback only', config.includes('host: "127.0.0.1"'))
  check('config disables remote management', config.includes('allow-remote: false'))
  check('config disables the control panel', config.includes('disable-control-panel: true'))
  check('config disables usage telemetry', config.includes('usage-statistics-enabled: false'))
  check('config disables plugins', config.includes('enabled: false'))
  check(
    'config points at the shared auth dir',
    config.includes(path.join(tmp, 'cliproxy', 'auths').replace(/\\/g, '\\\\'))
  )

  // ---- secrets are generated, not hardcoded ----
  const key = await localApiKey()
  check('a local api key was generated', key.startsWith('roxy-') && key.length > 32)
  const key2 = await localApiKey()
  check('the local api key is stable across calls', key === key2)

  // ---- the proxy actually answers on its OpenAI-compatible surface ----
  const res = await fetch(`${url}/models`, { headers: { Authorization: `Bearer ${key}` } })
  check('GET /v1/models returns 200 with the local key', res.ok, `status ${res.status}`)

  const unauth = await fetch(`${url}/models`, { headers: { Authorization: 'Bearer wrong-key' } })
  check('a wrong key is rejected', unauth.status === 401, `status ${unauth.status}`)

  // No credential is signed in, so the catalog is legitimately empty — the point
  // is that it parses and returns a list rather than throwing.
  const models = await listProxyModels(CODEX_PROVIDER_ID)
  check('listProxyModels returns an array', Array.isArray(models))
  check('no models before signing in', models.length === 0)
  check(
    'listProxyModels is empty for a non-subscription provider',
    (await listProxyModels('openai')).length === 0
  )

  // ---- two accounts of one upstream have disjoint durable routing ----
  const authDir = path.join(tmp, 'cliproxy', 'auths')
  const firstFile = 'codex-isolation-a.json'
  const secondFile = 'codex-isolation-b.json'
  await stop()
  await fs.writeFile(
    path.join(authDir, firstFile),
    JSON.stringify({ type: 'codex', email: 'a@example.test', access_token: 'synthetic-a' })
  )
  await fs.writeFile(
    path.join(authDir, secondFile),
    JSON.stringify({ type: 'codex', email: 'b@example.test', access_token: 'synthetic-b' })
  )
  await ensureRunning()
  const bindings = await reconcileConnections()
  const first = bindings.find((p) => p.proxyAuthFile === firstFile)!
  const second = bindings.find((p) => p.proxyAuthFile === secondFile)!
  check(
    'same-upstream files create distinct connections',
    !!first && !!second && first.id !== second.id
  )
  check(
    'each account has its own deterministic prefix',
    first.proxyPrefix === prefixForAuthFile(firstFile) && first.proxyPrefix !== second.proxyPrefix
  )
  check(
    'reconciliation is idempotent',
    (await reconcileConnections()).map((p) => p.id).join() === bindings.map((p) => p.id).join()
  )
  const disk = JSON.parse(await fs.readFile(path.join(authDir, firstFile), 'utf8'))
  check('management prefix PATCH persists to the auth file', disk.prefix === first.proxyPrefix)
  check(
    'request routing includes exactly the bound prefix',
    routeModel(first.id, 'gpt-5') === `${first.proxyPrefix}/gpt-5`
  )
  let crossAccountRejected = false
  try {
    routeModel(first.id, `${second.proxyPrefix}/gpt-5`)
  } catch {
    crossAccountRejected = true
  }
  check('request routing rejects another account prefix', crossAccountRejected)
  const scopedModels = await listConnectionModels(first.id)
  check('per-file catalog is populated for a synthetic Codex account', scopedModels.length > 0)
  const codexModels = await listModels(first.id)
  check(
    'ChatGPT models report image input, so the agent can look at its own stills',
    codexModels.some((m) => m.imageInput === true),
    codexModels.map((m) => `${m.id}=${m.imageInput}`).join()
  )
  check(
    'per-file catalog returns bare model ids',
    scopedModels.every((m) => !m.id.startsWith('roxy-'))
  )
  check(
    'bare and prefixed catalog entries are deduplicated',
    new Set(scopedModels.map((m) => m.id)).size === scopedModels.length
  )
  const localSecrets = JSON.parse(
    await fs.readFile(path.join(tmp, 'cliproxy', 'secrets.json'), 'utf8')
  ) as { managementKey: string }
  const managementHeaders = {
    Authorization: `Bearer ${localSecrets.managementKey}`,
    'Content-Type': 'application/json'
  }
  const managementURL = baseUrl()!.replace('/v1', '/v0/management')
  const disabled = await fetch(`${managementURL}/auth-files/status`, {
    method: 'PATCH',
    headers: managementHeaders,
    body: JSON.stringify({ name: secondFile, disabled: true })
  })
  check('management can mark an account unhealthy', disabled.ok)
  check(
    'reconciliation retains disabled account bindings',
    (await reconcileConnections()).some((p) => p.id === second.id)
  )
  check(
    'published accounts retain their disabled health',
    (await status()).accounts.some((a) => a.file === secondFile && a.disabled)
  )
  let unhealthyRejected = false
  try {
    await prepareConnection(second.id)
  } catch {
    unhealthyRejected = true
  }
  check('disabled account preparation fails closed', unhealthyRejected)
  await fetch(`${managementURL}/auth-files/status`, {
    method: 'PATCH',
    headers: managementHeaders,
    body: JSON.stringify({ name: secondFile, disabled: false })
  })
  await stop()
  await ensureRunning()
  check(
    'bound account survives sidecar restart',
    (await prepareConnection(first.id)).proxyPrefix === first.proxyPrefix
  )
  const restartedCatalog = (await fetch(`${baseUrl()}/models`, {
    headers: { Authorization: `Bearer ${key}` }
  }).then((r) => r.json())) as { data: { id: string }[] }
  check(
    'startup reload registers persisted per-file prefixes',
    restartedCatalog.data.some((m) => m.id.startsWith(`${first.proxyPrefix}/`)) &&
      restartedCatalog.data.some((m) => m.id.startsWith(`${second.proxyPrefix}/`))
  )
  await stop()
  await disconnectConnection(first.id)
  check(
    'offline disconnect deletes only the bound file',
    !(await exists(path.join(authDir, firstFile))) && (await exists(path.join(authDir, secondFile)))
  )
  check(
    'offline disconnect preserves the sibling database connection',
    repo.listConnectedProviders().some((p) => p.id === second.id)
  )
  await fs.rm(path.join(authDir, secondFile))
  let missingRejected = false
  try {
    await prepareConnection(second.id)
  } catch {
    missingRejected = true
  }
  check('missing credential fails closed instead of using a sibling', missingRejected)
  await disconnectConnection(second.id)
  await ensureRunning()
  check('unknown OAuth state is not reported as successful', !(await pollLogin('unknown-state')).ok)
  const grant = {
    type: 'codex' as const,
    email: 'hosted@example.org',
    account_id: 'demo',
    access_token: 'fixture',
    refresh_token: 'fixture-refresh',
    expired: '2099-01-01T00:00:00Z'
  }
  const hosted = await installHostedGrant(CODEX_PROVIDER_ID, grant)
  check(
    'hosted account uses a private routing prefix',
    hosted.proxyPrefix === prefixForAuthFile(hosted.proxyAuthFile!)
  )
  const reconnected = await installHostedGrant(
    CODEX_PROVIDER_ID,
    { ...grant, access_token: 'replacement' },
    hosted.id
  )
  check('hosted reconnect keeps the existing connection', reconnected.id === hosted.id)
  const stored = JSON.parse(await fs.readFile(path.join(authDir, hosted.proxyAuthFile!), 'utf8'))
  check(
    'hosted reconnect installs refresh credentials',
    stored.access_token === 'replacement' && stored.refresh_token === grant.refresh_token
  )
  await disconnectConnection(hosted.id)
  for (const id of [CODEX_PROVIDER_ID, CLAUDE_PROVIDER_ID, GEMINI_PROVIDER_ID, DEVIN_PROVIDER_ID]) {
    const controller = new AbortController()
    let opened = false
    await signInForHost(
      id,
      controller.signal,
      () => {},
      async () => {
        opened = true
        controller.abort()
      }
    ).catch(() => {})
    check(`${id}: isolated sign-in reaches the local browser and cancels`, opened)
  }

  // All new upstreams must bind and route by file, including Devin's multi-vendor catalog.
  for (const id of [KIMI_PROVIDER_ID, GROK_PROVIDER_ID, META_PROVIDER_ID, DEVIN_PROVIDER_ID]) {
    const spec = upstreamFor(id)!
    const file = `${spec.upstream}-integration.json`
    await stop()
    await fs.writeFile(
      path.join(authDir, file),
      JSON.stringify({
        type: spec.upstream,
        access_token: 'synthetic-token',
        api_key: 'synthetic-key'
      })
    )
    await ensureRunning()
    const row = (await reconcileConnections()).find((p) => p.proxyAuthFile === file)
    check(`${id}: credential binds to the correct provider`, row?.seedId === id)
    if (!row) continue
    const catalog = await listConnectionModels(row.id)
    check(`${id}: per-file catalog is populated`, catalog.length > 0)
    check(
      `${id}: models route through the bound account`,
      catalog.every((m) => routeModel(row.id, m.id) === `${row.proxyPrefix}/${m.id}`)
    )
    if (id === DEVIN_PROVIDER_ID) {
      check(
        'Devin retains models from other vendors',
        catalog.some((m) => /claude|gpt/.test(m.id))
      )
    }
    await disconnectConnection(row.id)
    check(`${id}: disconnect removes its credential`, !(await exists(path.join(authDir, file))))
  }
  await ensureRunning()
  // Simulate provider-issued device challenges without creating real login sessions.
  const realFetch = globalThis.fetch
  try {
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      if (['/kimi-auth-url?', '/xai-auth-url?', '/meta-auth-url?'].some((p) => url.includes(p))) {
        return Response.json({
          url: 'https://example.test/activate',
          state: url,
          user_code: 'TEST-CODE'
        })
      }
      return realFetch(input, init)
    }
    for (const id of [KIMI_PROVIDER_ID, GROK_PROVIDER_ID, META_PROVIDER_ID]) {
      const challenge = await startLogin(id)
      check(
        `${id}: device login starts without a callback listener`,
        challenge.url === 'https://example.test/activate'
      )
      check(
        `${id}: device code is published for the UI`,
        (await status()).deviceCodes?.[id] === 'TEST-CODE'
      )
    }
  } finally {
    globalThis.fetch = realFetch
    await stop()
  }
  check(
    'stopping clears pending device codes',
    Object.keys((await status()).deviceCodes ?? {}).length === 0
  )
  await ensureRunning()
  const devinLogin = await startLogin(DEVIN_PROVIDER_ID)
  const devinURL = new URL(devinLogin.url)
  check(
    'Devin login uses the proxy port for its callback',
    devinURL.searchParams.get('redirect_uri') === baseUrl()!.replace('/v1', '/callback')
  )
  check('Devin login returns a PKCE challenge', !!devinURL.searchParams.get('code_challenge'))

  // ---- the management API is reachable and the Codex login flow starts ----
  const login = await startLogin(CODEX_PROVIDER_ID)
  check(
    'startLogin returns an OpenAI authorization URL',
    login.url.startsWith('https://auth.openai.com/')
  )
  check('the auth URL targets the Codex client', login.url.includes('client_id=app_'))
  check('the auth URL uses PKCE', login.url.includes('code_challenge_method=S256'))
  check('startLogin returns a state token', login.state.length > 0)
  let duplicateLoginRejected = false
  try {
    await startLogin(CODEX_PROVIDER_ID)
  } catch (error) {
    duplicateLoginRejected = /already in progress/.test(String(error))
  }
  check('an unfinished login holds the upstream lock', duplicateLoginRejected)
  check('the auth URL carries that state', login.url.includes(`state=${login.state}`))

  // The bug this guards against: the endpoint happily returns a valid URL while
  // nothing binds :1455, so the user completes consent and *then* gets
  // ERR_CONNECTION_REFUSED with the authorization code stranded in the address
  // bar. A 200 from the management API is not evidence that a listener exists -
  // only a connection is.
  const callbackBound = await new Promise<boolean>((resolve) => {
    const socket = new net.Socket()
    socket.setTimeout(2000)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('timeout', () => {
      socket.destroy()
      resolve(false)
    })
    socket.once('error', () => resolve(false))
    socket.connect(1455, '127.0.0.1')
  })
  check('the OAuth callback listener is accepting connections', callbackBound)

  // ---- the SECOND subscription drives a different upstream on the same proxy ----
  //
  // This is the check that would have caught the whole feature being wrong. The
  // pinned release publishes no `gemini-auth-url`; Google's subscription is
  // reachable only through the Antigravity route, and `gemini` in this sidecar
  // means a pay-per-token API key instead. If upstream ever renames or drops
  // that route, this fails here rather than in a user's browser.
  const geminiLogin = await startLogin(GEMINI_PROVIDER_ID)
  check(
    'gemini startLogin returns a Google authorization URL',
    geminiLogin.url.startsWith('https://accounts.google.com/'),
    geminiLogin.url.slice(0, 60)
  )
  check(
    'the gemini auth URL requests cloud-platform scope',
    geminiLogin.url.includes('cloud-platform')
  )
  check('gemini startLogin returns a state token', geminiLogin.state.length > 0)
  check('the gemini auth URL redirects to its own callback port', geminiLogin.url.includes('51121'))
  // Two upstreams, two listeners, one process - a shared port would mean one
  // login silently swallowing the other's callback.
  const geminiCallbackBound = await new Promise<boolean>((resolve) => {
    const socket = new net.Socket()
    socket.setTimeout(2000)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('timeout', () => {
      socket.destroy()
      resolve(false)
    })
    socket.once('error', () => resolve(false))
    socket.connect(51121, '127.0.0.1')
  })
  check('the gemini OAuth callback listener is accepting connections', geminiCallbackBound)

  // ---- Claude, the third subscription on the same proxy ----
  const claudeLogin = await startLogin(CLAUDE_PROVIDER_ID)
  check(
    'claude startLogin returns an Anthropic authorization URL',
    claudeLogin.url.startsWith('https://claude.ai/') ||
      claudeLogin.url.startsWith('https://console.anthropic.com/'),
    claudeLogin.url.slice(0, 60)
  )
  check('the claude auth URL uses PKCE', claudeLogin.url.includes('code_challenge_method=S256'))
  check('claude startLogin returns a state token', claudeLogin.state.length > 0)
  check('the claude auth URL redirects to its own callback port', claudeLogin.url.includes('54545'))
  const claudeCallbackBound = await new Promise<boolean>((resolve) => {
    const socket = new net.Socket()
    socket.setTimeout(2000)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('timeout', () => {
      socket.destroy()
      resolve(false)
    })
    socket.once('error', () => resolve(false))
    socket.connect(54545, '127.0.0.1')
  })
  check('the claude OAuth callback listener is accepting connections', claudeCallbackBound)

  // ---- teardown leaves the install (and would-be tokens) in place ----
  const stopped = await stop()
  check('stop() reports stopped, not not-installed', stopped.status === 'stopped')
  check('stop() clears the port', stopped.port === null)
  check('the binary survives a stop', await exists(bin))

  const dead = await fetch(`${url}/models`, {
    headers: { Authorization: `Bearer ${key}` }
  }).catch(() => null)
  check('the port stops answering after stop()', dead === null || !dead.ok)

  // ---- restarting reuses the install (no second download) ----
  const restarted = Date.now()
  await ensureRunning()
  const elapsed = Date.now() - restarted
  check('restart skips the download', elapsed < 20_000, `${elapsed}ms`)
  check('restart is running again', (await status()).status === 'running')

  // ---- disconnect wipes ONE provider's tokens, not the whole auth dir ----
  //
  // Stand in for two signed-in subscriptions: disconnect must remove the token
  // files for the provider it was given, whether or not the Management API call
  // succeeds - and must leave the OTHER subscription untouched. The naive
  // implementation (DELETE ?all=true, then rm -rf auth-dir) passes the first
  // half of this and silently signs the user out of their Google plan because
  // they disconnected ChatGPT.
  const auths = path.join(tmp, 'cliproxy', 'auths')
  const codexToken = path.join(auths, 'codex-test.json')
  const geminiToken = path.join(auths, 'antigravity-test.json')
  // Claude writes `claude-*.json`, NOT `anthropic-*.json` - the on-disk sweep
  // matches the credential type, not the login route it came from.
  const claudeToken = path.join(auths, 'claude-test.json')
  await fs.mkdir(auths, { recursive: true })
  await fs.writeFile(codexToken, '{"type":"codex"}')
  await fs.writeFile(geminiToken, '{"type":"antigravity"}')
  await fs.writeFile(claudeToken, '{"type":"claude"}')
  check('a token file exists before disconnect', await exists(codexToken))

  await disconnect(CODEX_PROVIDER_ID)
  check("disconnect removes that provider's token file", !(await exists(codexToken)))
  check("disconnect leaves the other subscription's token file", await exists(geminiToken))
  check("disconnect leaves claude's token file", await exists(claudeToken))
  // Other subscriptions are still signed in, so the proxy has work to do.
  check('disconnect keeps the proxy up for the other subscription', (await status()).port !== null)

  await disconnect(CLAUDE_PROVIDER_ID)
  check('disconnect removes the claude token file', !(await exists(claudeToken)))
  check('disconnect leaves gemini alone', await exists(geminiToken))
  check('the proxy is still up for the last subscription', (await status()).port !== null)

  await disconnect(GEMINI_PROVIDER_ID)
  check('disconnecting the last provider removes its token too', !(await exists(geminiToken)))
  check('disconnect stops the proxy once nothing is signed in', (await status()).port === null)
  check('disconnect reports no accounts', (await status()).accounts.length === 0)
  // The install is a cache, not a credential - re-signing in shouldn't re-download.
  check('disconnect keeps the binary', await exists(bin))

  // ---- regression: a corrupt archive must never reach tar ----
  //
  // The original bug. install() hashed the download STREAM and then handed the
  // FILE to tar, so anything that damaged the file after the socket (a short
  // write, a full disk, an antivirus scanner rewriting the temp file) sailed
  // through the checksum gate and detonated inside tar as
  // "ZIP decompression failed (-5): Unknown error" — which reads like a broken
  // release rather than a broken download. The gate now hashes what is on disk.
  {
    const probe = path.join(tmp, 'corrupt-probe')
    await fs.mkdir(probe, { recursive: true })

    // Build a valid archive from the install we already verified, then damage it
    // the way a truncated write would.
    const goodZip = path.join(probe, 'good.zip')
    const tarExe =
      process.platform === 'win32'
        ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
        : 'tar'
    await execFileAsync(tarExe, ['-a', '-cf', goodZip, '-C', path.dirname(bin), path.basename(bin)])

    const goodHash = await sha256OfFile(goodZip)
    const bytes = await fs.readFile(goodZip)
    const corrupt = path.join(probe, 'corrupt.zip')
    await fs.writeFile(corrupt, bytes.subarray(0, Math.floor(bytes.length * 0.75)))

    // What the NEW code checks: the file tar will actually open.
    check('on-disk hash rejects a corrupt archive', (await sha256OfFile(corrupt)) !== goodHash)
    check('on-disk hash still accepts a good archive', (await sha256OfFile(goodZip)) === goodHash)

    // Confirm the corrupt file really is what produces the reported failure, so
    // this test keeps testing the thing it claims to.
    let tarError = ''
    try {
      await execFileAsync(tarExe, ['-xf', corrupt, '-C', probe])
    } catch (e) {
      tarError = e instanceof Error ? e.message : String(e)
    }
    check(
      'the corrupt archive is what breaks tar',
      tarError.length > 0,
      'tar unexpectedly succeeded'
    )

    // extract() must translate that into something a human can act on, rather
    // than surfacing tar's raw "(-5)" dump in the sign-in panel.
    let friendly = ''
    try {
      await extract(corrupt, probe)
    } catch (e) {
      friendly = e instanceof Error ? e.message : String(e)
    }
    check(
      'extract() reports a corrupt archive in plain language',
      /corrupt/i.test(friendly),
      friendly
    )
    check('extract() does not leak tar internals', !/-5|Unknown error/.test(friendly), friendly)
  }

  // ---- a failed integrity check must DIAGNOSE, not guess ----
  //
  // The first version of this message blamed "network or antivirus"
  // unconditionally. That is a guess wearing a diagnosis's clothes: it sends
  // people to disable their AV for what is usually a captive portal or a
  // TLS-inspecting proxy. The bytes on disk already say which it was, so these
  // assert that each distinct failure gets its own accurate explanation.
  {
    const d = path.join(tmp, 'diagnosis')
    await fs.mkdir(d, { recursive: true })

    // A captive portal / intercepting proxy answers with a web page.
    const portal = path.join(d, 'portal.zip')
    await fs.writeFile(portal, '<!DOCTYPE html>\n<html><body>Sign in</body></html>')
    const mPortal = await describeBadDownload(portal, 48, 48, 48)
    check('captive portal is named as interception', /proxy, VPN, or network sign-in/.test(mPortal))
    check('captive portal does not blame antivirus', !/antivirus/i.test(mPortal), mPortal)

    // Content replaced with something that is not an archive at all.
    const junk = path.join(d, 'junk.zip')
    await fs.writeFile(junk, Buffer.alloc(2048, 0x41))
    check(
      'substituted content is named as a replaced archive',
      /not a valid archive/.test(await describeBadDownload(junk, 2048, 2048, 2048))
    )

    // A real zip header, but the transfer ended early.
    const zip = path.join(d, 'short.zip')
    await fs.writeFile(
      zip,
      Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(1000)])
    )
    const mShort = await describeBadDownload(zip, 1004, 20854695, 1004)
    check('a truncated download reports both byte counts', /1004 of 20854695/.test(mShort))
    check('a truncated download does not blame antivirus', !/antivirus/i.test(mShort), mShort)

    // THE REPORTED CASE. With no content-length (a proxy that re-chunks the
    // response) the length check cannot fire, and the old code fell through to
    // a flat antivirus claim with nothing behind it.
    const mNoLen = await describeBadDownload(zip, 1004, 0, 1004)
    check(
      'a missing content-length is admitted, not papered over',
      /no length to check against/.test(mNoLen)
    )
    check('a missing content-length points at the proxy', /proxy/.test(mNoLen), mNoLen)

    // Downloaded N but only M reached disk: the one case that really does
    // implicate local software.
    const mWrite = await describeBadDownload(zip, 1004, 20854695, 20854695)
    check(
      'a short write reports downloaded vs on-disk',
      /20854695 bytes downloaded, 1004 on disk/.test(mWrite)
    )
    check('a short write is where antivirus is named', /Antivirus/.test(mWrite))

    // Full length, right shape, wrong hash.
    check(
      'intact-but-wrong-hash reports evidence, not just a verdict',
      /failed its integrity check/.test(await describeBadDownload(zip, 1004, 1004, 1004))
    )

    // With digests available it must distinguish the three real causes rather
    // than blaming the network for all of them - which is what a live report
    // proved it was doing.
    const D = (over: Record<string, string>): Record<string, string> => ({
      expected: 'a'.repeat(64),
      actual: 'b'.repeat(64),
      stream: 'b'.repeat(64),
      asset: 'CLIProxyAPI_8.0.32_darwin_aarch64.tar.gz',
      ...over
    })

    // (a) We downloaded a real release, just the wrong one. Our bug, not theirs.
    const wrongAsset = await describeBadDownload(
      zip,
      1004,
      1004,
      1004,
      D({
        actual: PINNED_SHA256['CLIProxyAPI_8.0.32_linux_amd64.tar.gz'],
        stream: PINNED_SHA256['CLIProxyAPI_8.0.32_linux_amd64.tar.gz']
      }) as never
    )
    check(
      'a wrong-platform archive is named as a Roxy bug',
      /bug in Roxy/.test(wrongAsset),
      wrongAsset
    )
    check('...and it does not blame the network', !/network/i.test(wrongAsset), wrongAsset)

    // (b) Received and written disagree -> altered locally after transfer.
    const localAlt = await describeBadDownload(
      zip,
      1004,
      1004,
      1004,
      D({ stream: 'c'.repeat(64) }) as never
    )
    check(
      'a stream/disk mismatch is named as local alteration',
      /altered after it arrived/.test(localAlt)
    )

    // (c) Consistent bytes that match nothing known -> genuinely not the release.
    const notRelease = await describeBadDownload(zip, 1004, 1004, 1004, D({}) as never)
    check('otherwise it reports both hashes', /sha256 bbbbbbbbbbbb/.test(notRelease), notRelease)
    check(
      'the three digest cases are distinguishable',
      new Set([wrongAsset, localAlt, notRelease]).size === 3
    )

    // If several shapes collapse to one message this is theatre, not diagnosis.
    const messages = new Set([mPortal, mShort, mNoLen, mWrite])
    check('the failure modes stay distinguishable', messages.size === 4, `${messages.size}/4`)
  }

  // ---- the pinned digest must be right, because we now trust it over the network ----
  //
  // install() prefers PINNED_SHA256 to whatever checksums.txt says, since a
  // proxy that can corrupt a 20MB archive can trivially rewrite 1KB of text.
  // That inverts the risk: a WRONG pin now breaks every install instead of
  // being silently corrected by the network. So verify it against upstream.
  {
    const asset = releaseAsset(process.platform, process.arch)
    check('this platform has a release asset', !!asset)
    check('...and it has a pinned digest', !!asset && !!PINNED_SHA256[asset])

    const res = await fetch(checksumsUrl())
    check('upstream checksums.txt is reachable', res.ok, `status ${res.status}`)
    if (res.ok && asset) {
      const text = await res.text()
      const upstream = sha256For(text, asset)
      check('upstream publishes a digest for this asset', !!upstream)
      check(
        'the pinned digest matches upstream exactly',
        upstream === PINNED_SHA256[asset],
        `pinned=${PINNED_SHA256[asset]} upstream=${upstream}`
      )
      // Every pin, not just this platform's - a bad entry only breaks the
      // machines that use it, which is exactly the bug that hides in review.
      let allMatch = true
      for (const [name, digest] of Object.entries(PINNED_SHA256)) {
        if (sha256For(text, name) !== digest) {
          allMatch = false
          check(`pin for ${name} matches upstream`, false, digest)
        }
      }
      check('every pinned digest matches upstream', allMatch)
    }
  }

  // ---- manual install (the escape hatch for blocked networks) ----
  //
  // Retries and a second network stack cannot help a network that blocks
  // github.com outright, so the user can supply the archive themselves. It must
  // still be checksum-verified: a different delivery route is not a reason to
  // run unverified code.
  {
    const d = path.join(tmp, 'manual')
    await fs.mkdir(d, { recursive: true })

    const bogus = path.join(d, 'bogus.zip')
    await fs.writeFile(bogus, Buffer.alloc(4096, 0x42))
    let rejected = ''
    try {
      await installFromFile(bogus)
    } catch (e) {
      rejected = e instanceof Error ? e.message : String(e)
    }
    check('a mismatched archive is refused', rejected.length > 0)
    check(
      '...and the message names what was expected',
      /doesn't match the expected/.test(rejected),
      rejected
    )
    check('...and nothing was installed from it', (await status()).status !== 'running')
  }
}

/** sha256 of a file's contents on disk — what extraction actually reads. */
async function sha256OfFile(file: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}

const execFileAsync = promisify(execFile)

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

app.whenReady().then(async () => {
  console.log('cliproxy sidecar integration test\n')
  // Generous: a real download over a slow link is the dominant cost.
  const watchdog = setTimeout(() => {
    console.error('\nCLIPROXY TEST TIMEOUT (180s)')
    shutdownCliProxy()
    app.exit(2)
  }, 180_000)
  watchdog.unref?.()

  try {
    await main()
  } catch (e) {
    fails.push('fatal: ' + (e instanceof Error ? e.message : String(e)))
    console.error('\nFATAL', e)
  } finally {
    clearTimeout(watchdog)
    shutdownCliProxy()
    closeDb()
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined)
    const ok = fails.length === 0
    console.log(
      ok
        ? `\nCLIPROXY OK \u2014 ${pass} checks passed`
        : `\nCLIPROXY FAILED \u2014 ${fails.length} failing: ${fails.join(', ')}`
    )
    setTimeout(() => app.exit(ok ? 0 : 1), 150)
  }
})
