import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID, X509Certificate } from 'node:crypto'
import { createServer } from 'node:https'
import { existsSync, mkdtempSync, readFileSync, realpathSync, promises as fs } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, ipcMain } from 'electron'
import { registerIpc } from '../src/main/ipc'
import { voiceState } from '../src/main/services/voice'
import { setNarreteWindow } from '../src/main/services/narrete'
import { CHANNELS } from '../src/shared/ipc'
import { closeDb, getDb } from '../src/main/db/database'
import * as repo from '../src/main/db/repo'
import { handleHostedRequest as call, initHostedStorage } from '../src/main/hosting/runtime'
import { allowed, snapshot } from '../src/main/hosting/files'
import {
  cleanOrigin,
  sourceBase,
  exportCommits,
  preparePublication
} from '../src/main/hosting/repository'
import { post } from '../src/main/hosting/transport'
import { openApproval } from '../src/main/hosting/signin'
import { subscriptions } from '../src/main/hosting/client'
import { clientAction, matchesAccount, replySchema, subscription } from '../src/shared/hosting'
import { beginDesktopLogin, pollDesktopLogin } from '../src/main/hosting/desktop-login'
import { gitCredential } from '../src/main/hosting/git-store'
import { installSubscription } from '../src/main/hosting/grants'
import { startAutomation, stopAutomation } from '../src/main/services/automation'
import { claimTurn } from '../src/main/services/turn-state'
import { displayParts } from '../src/main/hosting/transcript'
import { startToolRun } from '../src/main/services/tool-runs'
import { defaultWorktreeRoot } from '../src/main/services/git'

const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'roxy-host-test-')))
app.setPath('userData', temp)
app.on('window-all-closed', () => {
  /* main() still has runtime tests after the UI closes */
})
process.env.HOME = temp
process.env.USERPROFILE = temp
process.env.ROXY_MCP = '0'
process.env.ROXY_SKILLS = '0'
process.env.ROXY_TRACK_DISABLE = '1'

async function transport(): Promise<void> {
  const openssl =
    process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl'
  execFileSync(
    openssl,
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=roxy.local',
      '-keyout',
      'key.pem',
      '-out',
      'cert.pem'
    ],
    { cwd: temp }
  )
  const cert = readFileSync(join(temp, 'cert.pem'))
  const pin = new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase()
  let received = 0
  const server = createServer({ cert, key: readFileSync(join(temp, 'key.pem')) }, (req, res) => {
    received++
    req.resume()
    res.end(
      JSON.stringify({
        path: req.url,
        zip: req.headers['content-encoding'],
        auth: req.headers.authorization
      })
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const url = `127.0.0.1:${(server.address() as { port: number }).port}`
    await assert.rejects(post(url, 'wrong', {}), /pin/)
    assert.equal(received, 0)
    assert.deepEqual(await post(url, pin, {}), { path: '/v1/pair' })
    assert.deepEqual(await post(url, pin, 'abc'.repeat(4000), 'fixture'), {
      path: '/v1/call',
      zip: 'gzip',
      auth: 'Bearer fixture'
    })
  } finally {
    server.close()
  }
}

async function testGitLogin(): Promise<void> {
  const original = globalThis.fetch
  const host = 'fixture-host'
  const doc = 'capability[]=authtype\ncapability[]=state\nprotocol=https\nhost=github.com\n'
  const start = {
    op: 'signInGit' as const,
    provider: 'github' as const,
    method: { type: 'device' as const, clientId: 'fixture-client' }
  }
  let renewals = 0
  let user = 42
  globalThis.fetch = async (url, init) => {
    const fields = new URLSearchParams(String(init?.body))
    if (String(url) === 'https://github.com/login/device/code') {
      assert.equal(fields.get('scope'), 'repo')
      return Response.json({
        user_code: 'TEST',
        device_code: 'private-device',
        expires_in: 120,
        interval: 1
      })
    }
    if (String(url) === 'https://github.com/login/oauth/access_token') {
      if (fields.get('grant_type') === 'refresh_token') {
        renewals++
        assert.equal(fields.get('refresh_token'), 'private-refresh')
        return Response.json({
          access_token: 'private-rotated',
          refresh_token: 'private-next',
          expires_in: 3600
        })
      }
      assert.equal(fields.get('device_code'), 'private-device')
      return Response.json({
        access_token: 'private-access',
        refresh_token: 'private-refresh',
        expires_in: 30
      })
    }
    if (String(url) === 'https://api.github.com/user')
      return Response.json({ id: user, login: 'demo' })
    if (String(url) === 'https://gitlab.com/api/v4/user') {
      assert.equal(new Headers(init?.headers).get('private-token'), 'private-lab')
      return Response.json({ id: 7, username: 'test' })
    }
    if (String(url) === 'https://dev.azure.com/team/_apis/connectionData')
      return Response.json({ authenticatedUser: { id: randomUUID(), providerDisplayName: 'test' } })
    throw Error('unexpected URL')
  }
  try {
    const open = async (url: string) => {
      assert.equal(url, 'https://github.com/login/device')
    }
    const cancelled = beginDesktopLogin(host, start, open)
    assert.equal((await pollDesktopLogin(host, cancelled.id, true, call)).status, 'failed')
    const login = beginDesktopLogin(host, start, open)
    assert.equal((await pollDesktopLogin('other', login.id, false, call)).status, 'failed')
    const send = async (value: unknown) => {
      assert.equal(clientAction.safeParse(value).success, false)
      assert.ok(!JSON.stringify(value).includes('private-device'))
      return call(value)
    }
    for (let i = 0; i < 100; i++) {
      const attempt = await pollDesktopLogin(host, login.id, false, send)
      assert.ok(!JSON.stringify(attempt).includes('private-'))
      if (attempt.status !== 'waiting') {
        assert.equal(attempt.status, 'connected')
        break
      }
      await new Promise((r) => setTimeout(r, 30))
    }
    const state = await call({ op: 'list' })
    const account = state.gitAccounts![0]
    assert.equal(account.identity, 'demo')
    assert.equal(account.renewable, true)
    assert.ok(!JSON.stringify(state).includes('private-'))
    assert.ok(
      !JSON.stringify(getDb().prepare('SELECT * FROM hosting_git').all()).includes('private-')
    )
    assert.equal(await gitCredential('get', doc.replace('https', 'http')), '')
    assert.equal(await gitCredential('get', doc.replace('github.com', 'github.com.invalid')), '')
    const results = await Promise.all([gitCredential('get', doc), gitCredential('get', doc)])
    assert.equal(renewals, 1)
    assert.ok(
      results.every((r) => r.includes('password=private-rotated') && !r.includes('private-next'))
    )
    await gitCredential('erase', doc + 'password=private-access\n')
    assert.equal((await call({ op: 'list' })).gitAccounts![0].needsLogin, false)
    await gitCredential('erase', doc + 'password=private-rotated\n')
    assert.equal((await call({ op: 'list' })).gitAccounts![0].needsLogin, true)
    const replace = {
      op: 'installGit',
      grant: { provider: 'github', accessToken: 'private-new' },
      revision: account.revision
    }
    user = 44
    await assert.rejects(call(replace), /provider/)
    user = 42
    const updated = (await call(replace)).gitAccounts![0]
    assert.equal(updated.needsLogin, false)
    assert.equal(updated.renewable, false)
    await assert.rejects(call(replace), /stale/)
    await call({ op: 'disconnectGit', provider: 'github', revision: updated.revision })
    assert.equal(await gitCredential('get', doc), '')
    const lab = await call({
      op: 'installGit',
      grant: { provider: 'gitlab', accessToken: 'private-lab' }
    })
    assert.equal(await gitCredential('get', doc), '')
    assert.equal(
      await gitCredential('get', doc.replace('github.com', 'gitlab.com')),
      'username=oauth2\npassword=private-lab\n\n'
    )
    await call({ op: 'disconnectGit', provider: 'gitlab', revision: lab.gitAccounts![0].revision })
    const azure = await call({
      op: 'installGit',
      grant: { provider: 'azure-devops', organization: 'team', accessToken: 'private-azure' }
    })
    const ado = 'protocol=https\nhost=dev.azure.com\npath='
    assert.equal(await gitCredential('get', ado + 'team2/demo/_git/repo'), '')
    assert.ok((await gitCredential('get', ado + 'team/demo/_git/repo')).includes('private-azure'))
    await call({
      op: 'disconnectGit',
      provider: 'azure-devops',
      revision: azure.gitAccounts![0].revision
    })
  } finally {
    globalThis.fetch = original
  }
}

async function testSubscriptions(session: string): Promise<void> {
  const original = globalThis.fetch
  const profile = { seedId: 'github-copilot', name: 'Work', identity: '123:demo', model: 'chosen' }
  const auth = { op: 'authorize', profile }
  const oldDefault = repo.getSettings().activeProviderId
  const loginUrl = 'https://github.com/login/device'
  let available = ['first', 'chosen']
  globalThis.fetch = async (url) => {
    const path = new URL(String(url)).pathname
    if (path === '/login/device/code')
      return Response.json({
        user_code: 'MOCK',
        device_code: 'never-leave-host',
        verification_uri: loginUrl,
        interval: 1
      })
    if (path === '/login/oauth/access_token') return Response.json({ access_token: 'fake-oauth' })
    if (path === '/user') return Response.json({ id: 123, login: 'demo' })
    if (path === '/copilot_internal/v2/token')
      return Response.json({
        token: 'fake-inference',
        expires_at: Math.floor(Date.now() / 1000) + 600
      })
    if (path === '/models')
      return Response.json({
        data: available.map((id) => ({
          id,
          name: id,
          model_picker_enabled: true,
          capabilities: { type: 'chat' }
        }))
      })
    throw Error('unexpected provider request')
  }
  try {
    const start = await call(auth)
    assert.equal(start.attempt?.userCode, 'MOCK')
    assert.equal(JSON.stringify(start).includes('never-leave-host'), false)
    assert.equal('url' in replySchema.parse(start), false)
    for (let i = 0; i < 100; i++) {
      const poll = await call({ op: 'authorization', id: start.attempt!.id })
      if (poll.attempt?.status !== 'waiting') {
        assert.equal(poll.attempt?.status, 'connected')
        break
      }
      await new Promise((r) => setTimeout(r, 40))
    }
    const linked = (await call({ op: 'list' })).accounts!.find((a) => a.seedId === profile.seedId)!
    assert.equal(linked.model, 'chosen')
    const login = beginDesktopLogin(
      'host',
      { op: 'signInProvider', profile, reconnect: linked.id },
      async (url) => {
        assert.equal(url, loginUrl)
      }
    )
    let finished = false
    for (let i = 0; i < 100; i++) {
      const attempt = await pollDesktopLogin('host', login.id, false, async (value) => {
        assert.equal(clientAction.safeParse(value).success, false)
        assert.equal(installSubscription.parse(value).grant.type, 'github-copilot')
        return call(value)
      })
      assert.ok(!/fake-oauth|never-leave-host/.test(JSON.stringify(attempt)))
      if (attempt.status !== 'waiting') {
        finished = attempt.status === 'connected'
        break
      }
      await new Promise((r) => setTimeout(r, 35))
    }
    assert.ok(finished)
    const other = {
      op: 'installSubscription',
      profile: { ...profile, identity: '888:other' },
      reconnect: linked.id,
      grant: { type: 'github-copilot', accessToken: 'fake-oauth' }
    }
    await assert.rejects(call(other), /provider/)
    const proxy = installSubscription.parse({
      op: 'installSubscription',
      profile: { name: 'test', seedId: 'codex-subscription' },
      grant: {
        type: 'codex',
        access_token: 'fixture',
        refresh_token: 'refresh',
        base_url: 'https://example.org',
        headers: {},
        prefix: 'untrusted'
      }
    })
    assert.deepEqual(proxy.grant, {
      type: 'codex',
      access_token: 'fixture',
      refresh_token: 'refresh'
    })
    assert.ok(matchesAccount({ ...profile, identity: '123:renamed' }, linked))
    const reused = await call({ op: 'authorize', profile: { ...profile, identity: '123:renamed' } })
    assert.equal(reused.attempt?.accountId, linked.id)
    assert.equal(reused.attempt?.status, 'connected')
    assert.equal('url' in reused, false)
    assert.equal(matchesAccount({ ...profile, identity: '124:demo' }, linked), false)
    assert.equal(repo.getSettings().activeProviderId, oldDefault)
    await call({ op: 'useProvider', id: linked.id, session })
    assert.equal(repo.getChat(session)?.providerId, linked.id)
    assert.equal(repo.getChat(session)?.model, 'chosen')
    const catalog = replySchema.parse(await call({ op: 'models', id: linked.id })).catalog!
    assert.deepEqual(
      catalog.models.map((m) => m.id),
      available
    )
    available = [...available, 'after-wake']
    assert.deepEqual(
      (await call({ op: 'models', id: linked.id, refresh: true })).catalog?.models.map((m) => m.id),
      available
    )
    await assert.rejects(call({ op: 'models', id: randomUUID() }), /provider/)
    const patch = { op: 'setConfig', session, patch: { providerId: linked.id, model: 'first' } }
    assert.equal((await call(patch)).config?.model, 'first')
    await assert.rejects(
      call({ ...patch, patch: { providerId: linked.id, model: 'not-in-account' } }),
      /provider/
    )
    await assert.rejects(call({ ...patch, patch: { providerId: linked.id } }))
    const tuned = await call({
      ...patch,
      patch: { agentId: 'plan', contextLimit: 64000, reasoningEffort: 'low' }
    })
    assert.equal(tuned.config?.agentId, 'plan')
    assert.equal(tuned.config?.contextLimit, 64000)
    const unlock = claimTurn(session, new AbortController())!
    await assert.rejects(call({ ...patch, patch: { agentId: 'build' } }), /busy/)
    unlock()
    assert.equal(repo.getSettings().activeProviderId, oldDefault)
    assert.equal(JSON.stringify(linked).includes('fake-'), false)
    await assert.rejects(call({ op: 'useProvider', session, id: randomUUID() }))
    await assert.rejects(
      call({ op: 'callback', id: start.attempt!.id, state: 'unrelated', code: 'mock' })
    )
    await assert.rejects(call({ op: 'authorize', profile: { ...profile, seedId: 'unsupported' } }))
    for (const n of [1, 2]) {
      const p = repo.storeCliProxyProvider(
        'codex-subscription',
        'http://127.0.0.1:1234',
        'dummy-key',
        { file: `mock-${n}.json`, email: `test-${n}@example.org`, prefix: `fixture${n}` }
      )
      repo.recordRecentModel(p.id, `choice${n}`)
    }
    const local = subscriptions()
    const profiles = subscriptions('fixture-host')
    assert.equal(profiles.length, 4)
    assert.ok(profiles.every((p) => p.id.length === 64))
    assert.ok(
      !/dummy-key|proxyAuthFile|baseURL|proxyPrefix|fake-oauth|fixture.invalid|apiKey/.test(
        JSON.stringify(profiles)
      )
    )
    const again = await call({ op: 'setup', profiles, servers: [], skills: [] })
    assert.equal(again.skipped, 3)
    assert.equal(again.added, 1)
    assert.equal((await call({ op: 'list' })).accounts?.length, 4)
    for (const profile of local) {
      const reuse = await call({ op: 'authorize', profile })
      assert.equal(reuse.attempt?.accountId, profile.id)
      assert.equal('url' in reuse, false)
    }
    assert.equal(local.length, 3)
    assert.equal(local.filter((p) => p.seedId === 'codex-subscription').length, 2)
    assert.ok(!/dummy-key|proxyAuthFile|baseURL|proxyPrefix|fake-oauth/.test(JSON.stringify(local)))
    assert.deepEqual(subscription.parse({ ...profile, apiKey: 'not-allowed' }), profile)
  } finally {
    globalThis.fetch = original
  }
  const url =
    'https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=fixture'
  const noop = async () => {}
  await assert.rejects(openApproval('codex-subscription', url.replace('1455', '2048'), noop, noop))
  await assert.rejects(
    openApproval('codex-subscription', url.replace('auth.openai.com', 'example.org'), noop, noop)
  )
  let approved = false
  const close = await openApproval(
    'codex-subscription',
    url,
    async (state, code) => {
      assert.equal(state, 'fixture')
      assert.equal(code, 'example')
      approved = true
    },
    noop
  )
  try {
    const base = 'http://localhost:1455/auth/callback?code=example&state='
    assert.equal((await original(base + 'other')).status, 400)
    assert.equal(approved, false)
    assert.equal((await original(base + 'fixture')).status, 200)
    assert.equal(approved, true)
  } finally {
    close()
  }
}

async function desktop(session: string): Promise<void> {
  repo.completeOnboarding()
  registerIpc()
  let paired = false
  const host = { id: 'demo', name: 'Germany', address: 'localhost:7443' }
  for (const channel of [CHANNELS.hostingList, CHANNELS.hostingPair, CHANNELS.hostingCall])
    ipcMain.removeHandler(channel)
  ipcMain.handle(CHANNELS.hostingList, () => (paired ? [host] : []))
  ipcMain.handle(CHANNELS.hostingPair, (_, name) => {
    if (name === 'timeout') throw Error('timeout')
    if (name === 'rejected') throw Error('hosting:401')
    paired = true
    return host
  })
  let imports = 0
  let refreshed = false
  let copilotLoads = 0
  let connectionLost = false
  const selected: string[] = []
  const copilot = repo.listConnectedProviders().find((p) => p.seedId === 'github-copilot')!
  let authorizationRequests = 0
  const sends: string[] = []
  let running = false
  let stopped = false
  ipcMain.handle(CHANNELS.hostingCall, async (_, id, action) => {
    assert.equal(id, 'demo')
    if (['authorize', 'signInGit', 'signInProvider'].includes(action.op)) {
      authorizationRequests++
      throw Error('Unexpected authorization')
    }
    if (action.op === 'publishPR') {
      assert.equal(action.session, session)
      return { published: 'https://github.com/example/demo/pull/42' }
    }
    if (action.op === 'setup') {
      assert.deepEqual(action.choices, {
        skills: true,
        mcp: true,
        preferences: true,
        profiles: true
      })
      imports++
      return { added: imports === 1 ? 3 : 0, skipped: imports === 1 ? 0 : 3, unlinked: 3 }
    }
    if (action.op === 'list' && imports < 2)
      return {
        configured: true,
        sessions: [],
        accounts: [],
        profiles: [],
        desktopSignIn: true,
        gitAccounts: []
      }
    if (action.op === 'upload') return { uploadIssue: { reason: 'duplicate', path: 'example' } }
    if (action.op === 'setConfig' && action.patch.providerId) {
      assert.equal(action.patch.providerId, copilot.id)
      assert.equal(action.patch.model, 'after-wake')
      selected.push(action.patch.model)
      return { config: { ...repo.setChatConfig(session, action.patch) } }
    }
    if (action.op === 'models') {
      if (action.id === copilot.id) {
        copilotLoads++
        if (copilotLoads === 3) {
          connectionLost = true
          throw Error('Simulated network outage')
        }
        if (action.refresh) refreshed = true
        return {
          catalog: {
            models: (refreshed
              ? ['first', 'chosen', 'after-wake']
              : copilotLoads > 1
                ? ['first', 'chosen']
                : ['first']
            ).map((id) => ({ id, name: id, toolCall: true, reasoning: true }))
          }
        }
      }
      return {
        catalog: {
          models: [
            {
              id: 'fixture',
              name: 'Fixture',
              toolCall: true,
              reasoning: true,
              contextLimit: 128000
            }
          ]
        }
      }
    }
    if (action.op === 'create') {
      assert.ok(action.clientId && action.title)
      await new Promise((r) => setTimeout(r, 650))
    }
    if (action.op === 'read') {
      if (connectionLost) {
        connectionLost = false
        throw Error('Simulated offline session')
      }
      const state = await call(action)
      if (action.session !== session)
        return { ...state, accounts: [], providerId: null, model: null }
      return {
        ...state,
        busy: running,
        paused: stopped,
        liveParts: running
          ? [
              {
                type: 'tool',
                tool: 'read',
                title: 'live-fixture.ts',
                state: 'running',
                callId: 'live-fixture'
              }
            ]
          : undefined,
        activityAge: running ? 4300 : undefined
      }
    }
    if (action.op === 'send') {
      assert.equal(action.session, session)
      assert.equal(action.text, '@roxy hosted draft')
      assert.equal(action.images?.[0]?.name, 'fixture.png')
      sends.push(action.requestId)
      if (sends.length === 1) throw Error('fixture send failure')
      running = true
      return {}
    }
    if (action.op === 'stop') {
      assert.equal(action.session, session)
      running = false
      stopped = true
      return {}
    }
    return call(action)
  })
  const win = new BrowserWindow({
    show: false,
    width: 1152,
    height: 820,
    webPreferences: {
      backgroundThrottling: false,
      preload: join(process.cwd(), 'out/preload/index.js'),
      sandbox: false
    }
  })
  ipcMain.removeHandler(CHANNELS.voiceState)
  ipcMain.handle(CHANNELS.voiceState, () => voiceState())
  setNarreteWindow(win)
  win.webContents.on('console-message', (_e, level, message, line, file) => {
    if (level >= 3) console.error(message, line, file)
  })
  try {
    await win.loadFile(join(process.cwd(), 'out/renderer/index.html'))
    const result = await win.webContents.executeJavaScript(`(async()=>{
   const wait=async f=>{for(let i=0;i<150;i++){const v=f();if(v)return v;await new Promise(r=>setTimeout(r,40))}throw Error('Missing '+f.toString()+' '+document.body.innerText.slice(0,160))}
   window.addEventListener('error',e=>console.error(e.error?.stack))
   location.hash='/settings/hosting'
   const form=await wait(()=>document.querySelector('#settings-hosting-panel form'))
   for(const n of ['name','address','pair'])form.elements.namedItem(n).value='fixture'
   for(const [name,expected] of [['timeout','connection timed out'],['rejected','rejected the pairing key']]){
     form.elements.namedItem('name').value=name
     form.requestSubmit()
     await wait(()=>document.querySelector('#settings-hosting-panel [role=alert]')?.textContent.includes(expected))
   }
   form.elements.namedItem('name').value='Germany'
   if(!form.elements.namedItem('sync').checked)throw Error('One-step setup not selected')
   form.requestSubmit()
   const box=await wait(()=>document.querySelector('input[name=skills]'))
   if(document.querySelector('[data-host-link]'))throw Error('Inference shown during setup')
   document.querySelector('[data-host-step="2"]').click()
   await wait(()=>document.querySelectorAll('[data-host-git]').length===3)
   document.querySelector('[data-host-git="azure-devops"]').click()
   await wait(()=>document.querySelector('input[name=org]'))
   document.querySelector('[data-host-step="0"]').click()
   await wait(()=>!box.form.hidden)
   box.form.requestSubmit()
   await wait(()=>document.querySelectorAll('[data-host-link]').length===3)
   if(box.form.querySelector('input[name=key],input[name=model]'))throw Error('Unexpected manual fields')
   if(box.form.querySelector('input[name=subscription]')) throw Error('Setup must not trigger sign-in')
   await wait(()=>document.querySelector('#settings-hosting-panel [role=status]')?.textContent.includes('Added 3'))
   document.querySelector('[data-host-step="0"]').click()
   await wait(()=>!box.form.hidden)
   box.form.requestSubmit()
   await wait(()=>document.querySelector('#settings-hosting-panel [role=status]')?.textContent.includes('Kept 3'))
   location.hash='/'
   const badge=await wait(()=>document.querySelector('span[title="localhost:7443"]'))
   const picker=await wait(()=>Array.from(document.querySelectorAll('button[aria-expanded]')).find(el=>el.textContent.includes('New project')))
   picker.click()
   const upload=await wait(()=>document.querySelector('button[title="Upload folder to Germany"]:not(:disabled)'))
   window.confirm=()=>true
   upload.click()
   await wait(()=>document.querySelector('input[aria-label="Server project name"]')?.value==='example-2')
   const group=badge.closest('button').parentElement.parentElement
   const chat=await wait(()=>Array.from(group.querySelectorAll('button')).find(el=>el.textContent.includes(${JSON.stringify(repo.getChat(session)?.title)})))
   chat.click()
   await wait(()=>document.querySelector('main [data-canvas-surface]'))
   const inspector=await wait(()=>document.querySelector('main [data-workspace-toggle]'))
   const publish=await wait(()=>document.querySelector('main button[title*="Publish committed changes"]:not(:disabled)'))
   publish.click()
   await wait(()=>Array.from(document.querySelectorAll('main [role=status] button')).some(el=>el.textContent.trim()==='View pull request'))
   inspector.click()
   await wait(()=>document.querySelector('#workspace-inspector')?.textContent.includes('example.txt'))
   inspector.click()
   await wait(()=>!document.querySelector('#workspace-inspector'))
   const field=()=>document.querySelector('main .composer-panel textarea')
   const enter=value=>{
     const el=field()
     el.focus()
     Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,value)
     el.dispatchEvent(new Event('input',{bubbles:true}))
   }
   const press=key=>field().dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
   const drawn=new Set()
   const paint=CanvasRenderingContext2D.prototype.fillText
   CanvasRenderingContext2D.prototype.fillText=function(text,...args){drawn.add(text);return paint.call(this,text,...args)}
   if(!field() || !document.querySelector('main input[type=file]')||document.querySelector('main select'))throw Error('Hosted composer controls')
   const dt=new DataTransfer()
   dt.items.add(new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),c=>c.charCodeAt(0))],'fixture.png',{type:'image/png'}))
   field().dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:dt}))
   await wait(()=>document.querySelector('main .composer-panel img[alt="fixture.png"]'))
   const panel=()=>document.querySelector('main .composer-panel')
   await wait(()=>panel().querySelector('[title="Thinking effort"]') && panel().querySelector('[title="Context window"]'))
   panel().querySelector('[title="Agent mode"]').click()
   const plan=await wait(()=>Array.from(panel().querySelectorAll('button')).find(el=>el.textContent.trim()==='Plan'))
   plan.click()
   await wait(()=>panel().querySelector('[title="Agent mode"]').textContent==='Plan')
   panel().querySelector('[aria-haspopup=dialog]').click()
   await wait(()=>document.querySelector('[data-model-picker-menu]')?.textContent.includes('Fixture'))
   const menu=()=>document.querySelector('[data-model-picker-menu]')
   const tabs=menu().querySelectorAll('[data-provider-carousel] button')
   if(tabs.length!==4)throw Error('Missing server accounts')
   const github=Array.from(tabs).find(el=>el.title==='Work')
   github.click()
   await wait(()=>menu().querySelector('[title="first"]'))
   if(menu().querySelector('[title="chosen"]'))throw Error('Expected the first catalog to have one model')
   const now=Date.now
   try{
     Date.now=()=>now()+90000
     window.dispatchEvent(new Event('focus'))
     await wait(()=>menu()?.querySelector('[title="chosen"]'))
   }finally{Date.now=now}
   await wait(()=>menu().querySelector('[title="first"]')&&menu().querySelector('[title="chosen"]'))
   if(menu().querySelector('[title="Fixture"]'))throw Error('Wrong catalog')
   menu().querySelector('button[title="Refresh models for this account"]').click()
   await wait(()=>menu()?.querySelector('[role=status]'))
   if(menu().querySelector('[title="first"], [title="Fixture"]')) throw Error('Model refresh leaked stale or unrelated results')
   await wait(()=>document.querySelector('main')?.innerText.includes('Offline'))
   await wait(()=>!document.querySelector('main')?.innerText.includes('Offline'))
   await wait(()=>!panel().querySelector('[aria-haspopup=dialog]')?.disabled)
   panel().querySelector('[aria-haspopup=dialog]').click()
   const githubAgain=await wait(()=>menu()?.querySelector('[data-provider-carousel] [title="Work"]'))
   githubAgain.click()
   const nextModel=await wait(()=>menu()?.querySelector('[title="after-wake"]'))
   nextModel.click()
   await wait(()=>panel().querySelector('[aria-haspopup=dialog]')?.textContent.includes('after-wake'))
   enter('@roxy hosted draft')
   const other=Array.from(group.querySelectorAll('[data-hosted-session]')).find(el=>el!==chat)
   other.click()
   await wait(()=>document.querySelector('main .composer-panel')?.textContent.includes('Connect a provider'))
   if(field().value)throw Error('Draft crossed hosted sessions')
   enter('not configured')
   press('Enter')
   if(!document.querySelector('main .composer-panel button[aria-label=Send]').disabled)throw Error('Missing provider allowed a send')
   chat.click()
   await wait(()=>field()?.value==='@roxy hosted draft' && document.querySelector('main .composer-panel [aria-haspopup=dialog]'))
   press('Enter')
   await wait(()=>document.querySelector('main [role=alert]'))
   if(field().value!=='@roxy hosted draft')throw Error('Lost failed draft')
   press('Enter')
   await wait(()=>!field().value && document.querySelector('main .composer-panel button[title="Stop (Esc)"]'))
   await wait(()=>drawn.has('live-fixture.ts'))
   CanvasRenderingContext2D.prototype.fillText=paint
   enter('next draft')
   press('Escape')
   await wait(()=>document.querySelector('main')?.innerText.includes('Stopped.'))
   if(field().value!=='next draft')throw Error('Stop cleared draft')
   const rows=()=>group.querySelectorAll('[data-hosted-session]')
   const drag=async(source,target)=>{
    const dt=new DataTransfer()
    const emit=(el,name)=>el.dispatchEvent(new DragEvent(name,{bubbles:true,cancelable:true,dataTransfer:dt,clientY:target.getBoundingClientRect().top+1}))
    emit(source,'dragstart');await new Promise(r=>setTimeout(r,50));emit(target,'dragover');await new Promise(r=>setTimeout(r,50));emit(target,'drop');emit(source,'dragend')
   }
   const [firstRow,secondRow]=rows()
   await drag(secondRow.closest('li'),firstRow.closest('li'))
   await wait(()=>rows()[0]===secondRow)
   const localFolder=Array.from(document.querySelectorAll('[draggable=true]')).find(el=>el.querySelector('span[title]')?.title.endsWith('example')&&!el.contains(badge))
   if(!localFolder)throw Error('Missing local project')
   await drag(badge.closest('[draggable=true]'),localFolder.parentElement)
   await wait(()=>JSON.parse(localStorage.getItem('roxy.sidebar.mixed-order.v1')).projects[0]==='hosted:demo:example')
   window.confirm=()=>false
   group.querySelector('button[title="Delete session"]').click()
   if(rows().length!==2)throw Error('Removed without confirmation')
   window.confirm=message=>message.includes('example')&&message.includes('Germany')
   other.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))
   const menuItem=label=>wait(()=>Array.from(document.querySelectorAll('[role=menuitem]')).find(el=>el.textContent===label))
   const rename=await menuItem('Rename')
   rename.click()
   const edit=await wait(()=>group.querySelector('input[aria-label=Rename]'))
   edit.focus()
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(edit,'New title')
   edit.dispatchEvent(new Event('input',{bubbles:true}))
   await new Promise(r=>setTimeout(r,40))
   edit.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))
   await wait(()=>group.textContent.includes('New title'))
   group.querySelector('button[title="Delete session"]').click()
   await wait(()=>rows().length===1)
   const add=group.querySelector('button[title="New session in this project"]')
   add.click()
   await wait(()=>rows().length===2)
   if(document.body.textContent.includes('Working...'))throw Error('Global working label')
   const immediate=rows()[0]
   if(!immediate.closest('li').querySelector('[title="Delete session"]').disabled)throw Error('Expected optimistic session')
   const firstTitle=immediate.textContent
   await wait(()=>!immediate.closest('li')?.querySelector('[title="Delete session"]')?.disabled)
   if(rows()[0]!==immediate||immediate.textContent!==firstTitle)throw Error('Session remounted or changed name')
   group.querySelector('button[title="Manage example"]').click()
   const clear=await menuItem('Delete all sessions')
   clear.click()
   await wait(()=>rows().length===0)
   add.click()
   await wait(()=>rows().length===1)
   await wait(()=>!rows()[0].closest('li').querySelector('[title="Delete session"]').disabled)
   group.querySelector('button[title="Manage example"]').click()
   window.confirm=()=>false
   ;(await menuItem('Delete project')).click()
   if(!badge.isConnected)throw Error('Canceled project removal')
   return badge.textContent
  })()`)
    assert.equal(result, 'Germany')
    assert.equal(authorizationRequests, 0)
    assert.equal(imports, 2)
    assert.deepEqual(selected, ['after-wake'])
    assert.ok(copilotLoads >= 4)
    assert.equal(sends.length, 2)
    assert.equal(sends[0], sends[1])
    assert.ok(stopped)
    assert.equal((await call({ op: 'list' })).sessions?.length, 1)
    assert.equal(repo.getChat(session), undefined)
  } finally {
    win.destroy()
  }
}

async function testPublication(): Promise<void> {
  const origin = 'https://github.com/example/demo.git'
  assert.equal(cleanOrigin('git@github.com:example/demo.git'), origin)
  assert.equal(
    cleanOrigin('git@ssh.dev.azure.com:v3/team/My%20Project/code'),
    'https://dev.azure.com/team/My%20Project/_git/code'
  )
  assert.equal(cleanOrigin('https://dev.azure.com/team/project/_git/%2e%2e'), undefined)
  assert.equal(cleanOrigin('https://user:fixture@github.com/example/demo'), origin)
  for (const bad of [
    'file:///tmp/fake',
    'git@127.0.0.1:fake/repo',
    'https://github.com/example/demo?token=fixture',
    'https://github.com/../outside',
    'https://github.com.evil.test/a/b'
  ])
    assert.equal(cleanOrigin(bad), undefined)
  const local = join(temp, 'local-project')
  const hosted = join(temp, 'legacy-project')
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.org', ...args],
      { cwd, encoding: 'utf8' }
    ).trim()
  for (const dir of [local, hosted]) {
    await fs.mkdir(dir)
    git(dir, 'init', '-q', '-b', 'main')
    await fs.writeFile(join(dir, 'brief.md'), 'base\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-qm', dir === local ? 'original' : 'Imported project snapshot')
  }
  git(local, 'remote', 'add', 'origin', 'git@github.com:example/demo.git')
  git(local, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  const base = await sourceBase(local)
  assert.equal(base?.origin, origin)
  assert.equal(base?.branch, 'main')
  // Git's test-only insteadOf routes the HTTPS origin to this isolated repo.
  // No credentials or live network are required to exercise fetch + import.
  const testConfig = join(temp, 'fixture.gitconfig')
  git(temp, 'config', '--file', testConfig, `url.${pathToFileURL(local).href}.insteadOf`, origin)
  git(
    temp,
    'config',
    '--file',
    testConfig,
    `url.${pathToFileURL(join(temp, 'missing')).href}.insteadOf`,
    'https://github.com/example/private.git'
  )
  const previous = process.env.GIT_CONFIG_GLOBAL
  process.env.GIT_CONFIG_GLOBAL = testConfig
  try {
    for (const project of ['linked', 'private', 'omitted']) {
      const linked = project === 'linked'
      const { ticket } = await call({ op: 'beginUpload', project })
      const files = [
        {
          path: project === 'omitted' ? 'other.md' : 'brief.md',
          data: Buffer.from('local edits\n').toString('base64'),
          executable: false
        }
      ]
      await call({ op: 'uploadBatch', ticket, files })
      const { session } = await call({
        op: 'finishUpload',
        ticket,
        base: {
          ...base,
          branch: 'feature/brief',
          origin: project !== 'private' ? origin : 'https://github.com/example/private.git'
        }
      })
      const dir = join(temp, 'projects', project)
      const info = await call({ op: 'gitInfo', session })
      assert.equal(info.git?.branch, 'feature/brief')
      assert.equal(info.git?.hasOrigin, linked)
      if (linked) {
        assert.equal(git(dir, 'rev-parse', 'HEAD^'), base?.head)
        assert.equal(git(dir, 'config', '--local', 'remote.origin.url'), origin)
      }
      assert.equal(git(dir, 'show', 'HEAD:' + files[0].path), 'local edits')
      assert.equal(git(dir, 'status', '--porcelain'), '')
      await assert.rejects(call({ op: 'exportCommits', session }), /noCommits/)
      await fs.writeFile(join(dir, 'added.txt'), 'hosted work')
      git(dir, 'add', 'added.txt')
      git(dir, 'commit', '-qm', 'hosted change')
      const exported = await call({ op: 'exportCommits', session })
      assert.ok(exported.commitExport)
      if (linked) {
        const prepared = await preparePublication(local, exported.commitExport)
        assert.equal(git(local, 'show', prepared.tree + ':added.txt'), 'hosted work')
        assert.equal(git(local, 'show', prepared.tree + ':brief.md'), 'base')
      }
      await call({ op: 'deleteSessions', project, ids: [session] })
      repo.pruneProjectIfEmpty(dir)
      await fs.rename(dir, join(temp, project))
    }
  } finally {
    if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = previous
  }
  await assert.rejects(exportCommits(hosted), /noCommits/)
  await fs.writeFile(join(hosted, 'brief.md'), 'revised\n')
  git(hosted, 'commit', '-qam', 'revise')
  await fs.writeFile(join(local, 'brief.md'), 'local work\n')
  git(local, 'add', 'brief.md')
  const index = git(local, 'write-tree')
  const changes = await exportCommits(hosted)
  const result = await preparePublication(local, changes)
  assert.equal(result.slug, 'example/demo')
  assert.equal(git(local, 'show', result.tree + ':brief.md'), 'revised')
  assert.equal(git(local, 'write-tree'), index)
  assert.equal(git(local, 'branch', '--show-current'), 'main')
  assert.equal(await fs.readFile(join(local, 'brief.md'), 'utf8'), 'local work\n')
  git(local, 'remote', 'set-url', '--push', 'origin', 'git@github.com:example/unrelated.git')
  await assert.rejects(preparePublication(local, changes), /gitMismatch/)
  git(local, 'remote', 'set-url', '--push', 'origin', origin)
  git(local, 'commit', '-qm', 'conflicting local content')
  git(local, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await assert.rejects(preparePublication(local, changes), /gitConflict/)
  await assert.rejects(
    preparePublication(local, {
      ...changes,
      base: { ...base, origin: 'https://github.com/example/other.git' }
    }),
    /gitMismatch/
  )
}

async function testUploads(): Promise<void> {
  await testPublication()
  const source = join(temp, 'many repos')
  const repoDir = join(source, 'app')
  const sub = join(repoDir, 'web')
  await fs.mkdir(join(sub, 'out'), { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: repoDir })
  await fs.writeFile(join(repoDir, '.gitignore'), 'out/\nignored.txt\n')
  await fs.writeFile(join(sub, 'out', 'bundle'), 'ignored')
  await fs.truncate(join(sub, 'out', 'bundle'), 34 * 1024 * 1024)
  await fs.writeFile(join(sub, 'ignored.txt'), 'ignored')
  await fs.writeFile(join(sub, 'file.txt'), 'include')
  assert.deepEqual((await snapshot(source)).files.map((f) => f.path).sort(), [
    'app/.gitignore',
    'app/web/file.txt'
  ])
  assert.deepEqual(
    (await snapshot(sub)).files.map((f) => f.path),
    ['file.txt']
  )
  await fs.writeFile(join(sub, 'huge.bin'), '')
  await fs.truncate(join(sub, 'huge.bin'), 33 * 1024 * 1024)
  await assert.rejects(snapshot(source), {
    issue: { reason: 'fileSize', path: 'app/web/huge.bin' }
  })
  await fs.unlink(join(sub, 'huge.bin'))
  const project = 'large + project'
  const { ticket } = await call({ op: 'beginUpload', project })
  assert.ok(ticket)
  for (let i = 0; i < 4; i++) {
    const path = join(source, `data-${i}`)
    await fs.writeFile(path, '')
    await fs.truncate(path, 13 * 1024 * 1024)
  }
  let batches = 0
  await snapshot(source, project, async (files) => {
    await call({ op: 'uploadBatch', ticket, files })
    batches++
  })
  assert.ok(batches >= 4)
  assert.deepEqual((await call({ op: 'list' })).projects, [])
  const { session } = await call({ op: 'finishUpload', ticket })
  assert.ok(session)
  assert.equal((await fs.stat(join(temp, 'projects', project, 'data-3'))).size, 13 * 1024 * 1024)
  assert.equal((await call({ op: 'list' })).projects?.[0], project)
  await assert.rejects(call({ op: 'beginUpload', project }), /EEXIST/)
  await assert.rejects(call({ op: 'beginUpload', project: '../bad' }))
  const canceled = await call({ op: 'beginUpload', project: 'cancelled' })
  await assert.rejects(
    call({
      op: 'uploadBatch',
      ticket: canceled.ticket,
      files: [{ path: '../escape', data: '', executable: false }]
    })
  )
  await call({ op: 'abortUpload', ticket: canceled.ticket })
  await assert.rejects(call({ op: 'finishUpload', ticket: canceled.ticket }))
  assert.deepEqual(await fs.readdir(join(temp, 'projects')), [project])
  await call({ op: 'deleteSessions', project, ids: [session] })
  assert.equal((await call({ op: 'list' })).sessions?.length, 0)
  repo.pruneProjectIfEmpty(join(temp, 'projects', project))
}

async function testDelete(): Promise<void> {
  stopAutomation()
  const project = 'empty'
  const { ticket } = await call({ op: 'beginUpload', project })
  const first = (await call({ op: 'finishUpload', ticket })).session!
  const second = (await call({ op: 'create', project })).session!
  const unrelated = repo.createChat({ workspacePath: join(temp, 'local') })
  const child = repo.createChat({ parentId: first, kind: 'sub' })
  const batch = { op: 'deleteSessions', project, ids: [first, second] }
  await assert.rejects(call({ ...batch, ids: [first, unrelated.id] }), /missing/)
  const release = claimTurn(child.id, new AbortController())!
  await assert.rejects(call(batch), /busy/)
  release()
  const image = {
    mediaType: 'image/png',
    name: 'test.png',
    dataUrl:
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  }
  const send = { op: 'send', text: '', session: second, images: [image], requestId: randomUUID() }
  await assert.rejects(call({ ...send, images: [{ ...image, mediaType: 'image/gif' }] }), /images/)
  await call(send)
  const queued = repo.listQueue(second)[0]
  const next = repo.enqueue(second, 'next')
  await call({ op: 'moveQueued', session: second, id: next.id, direction: 'up' })
  assert.equal(repo.listQueue(second)[0].id, next.id)
  await call({ op: 'editQueued', session: second, id: next.id, text: 'updated' })
  assert.equal(
    replySchema.parse(await call({ op: 'read', session: second })).queued![0].content,
    'updated'
  )
  await call({ op: 'removeQueued', session: second, id: next.id })
  assert.equal(queued.images?.[0]?.dataUrl, image.dataUrl)
  await assert.rejects(call(batch), /busy/)
  assert.ok(repo.getChat(first) && repo.getChat(second) && repo.getChat(child.id))
  await assert.rejects(call({ op: 'removeQueued', session: first, id: queued.id }), /missing/)
  await call({ op: 'removeQueued', session: second, id: queued.id })
  repo.addMessage({
    chatId: first,
    role: 'user',
    content: '',
    parts: [{ type: 'image', ...image }]
  })
  assert.deepEqual((await call({ op: 'read', session: first })).messages?.[0].attachments, [
    'test.png'
  ])
  const tool = {
    type: 'tool' as const,
    tool: 'read',
    state: 'done' as const,
    title: 'test.md',
    input: { privateField: 'not-a-display-field' },
    output: 'contents'
  }
  repo.addMessage({
    chatId: first,
    role: 'assistant',
    content: 'reply',
    parts: [
      { type: 'text', text: 'reply' },
      tool,
      { type: 'tool', state: 'done', tool: 'task', children: [tool] }
    ]
  })
  const rich = replySchema.parse(await call({ op: 'read', session: first }))
  const fork = (await call({ op: 'fork', session: first, title: 'Copy' })).session!
  assert.equal(repo.listMessages(fork).length, 2)
  await call({ op: 'deleteSessions', project, ids: [fork] })
  assert.equal(rich.messages![0].parts![0].type, 'image')
  assert.deepEqual(
    rich.messages![1].parts!.map((p) => p.type),
    ['text', 'tool', 'tool']
  )
  assert.ok(!JSON.stringify(rich).includes('not-a-display-field'))
  assert.equal(
    (await call({ op: 'read', session: first, historyKey: rich.historyKey })).messages,
    undefined
  )
  const running = { ...tool, state: 'running', callId: 'call', cancellable: true }
  assert.equal(displayParts([running], true)[0].state, 'running')
  assert.equal(displayParts([running], false)[0].state, 'error')
  assert.equal(displayParts([{ type: 'image', dataUrl: 'file:///not-an-image' }], true).length, 0)
  let canceled = false
  const run = startToolRun({
    callId: 'call',
    sessionId: first,
    tool: 'read',
    cancel: () => {
      canceled = true
    }
  })
  await call({ op: 'cancelTool', session: second, callId: 'call' })
  assert.equal(canceled, false)
  await call({ op: 'cancelTool', session: first, callId: 'call' })
  assert.equal(canceled, true)
  run.end()
  const checkout = join(temp, 'worktree')
  await fs.mkdir(checkout)
  await fs.writeFile(join(checkout, 'uncommitted'), 'keep')
  repo.setChatWorktree(first, { worktreePath: checkout })
  await call(batch)
  assert.equal(repo.getChat(first), undefined)
  assert.equal(repo.getChat(second), undefined)
  assert.equal(repo.getChat(child.id), undefined)
  assert.ok(repo.getChat(unrelated.id))
  assert.equal(await fs.readFile(join(checkout, 'uncommitted'), 'utf8'), 'keep')
  const create = { op: 'create', project, clientId: randomUUID(), title: 'Instant test' }
  assert.equal((await call(create)).session, create.clientId)
  assert.equal((await call(create)).session, create.clientId)
  assert.equal(repo.getChat(create.clientId)?.title, create.title)
  const generation = (await call({ op: 'list' })).generations![project]
  const del = { op: 'deleteProject', project, ids: [create.clientId], generation, confirm: true }
  await assert.rejects(call({ ...del, ids: [] }), /stale/)
  await assert.rejects(call({ ...del, confirm: false }))
  const unlock = claimTurn(create.clientId, new AbortController())!
  await assert.rejects(call(del), /busy/)
  unlock()
  const path = join(temp, 'projects', project)
  const tree = join(defaultWorktreeRoot(), project, 'dev')
  execFileSync('git', ['worktree', 'add', '-b', 'dev', tree], { cwd: path })
  await fs.writeFile(join(tree, 'draft.txt'), 'draft')
  await fs.writeFile(join(path, 'keep.txt'), 'local')
  const session = create.clientId
  const rootId = replySchema.parse(await call({ op: 'inspect', session })).inspection!.roots[0].id
  const file = { session, rootId, path: 'keep.txt' }
  const read = replySchema.parse(await call({ ...file, op: 'readFile', comparison: false })).file!
  assert.ok(read.ok && read.after === 'local')
  const write = { ...file, op: 'saveFile', content: 'changed', revision: read.revision }
  assert.ok((await call(write)).saved?.ok)
  assert.deepEqual((await call({ ...write, content: 'overwrite' })).saved, {
    ok: false,
    reason: 'changed'
  })
  assert.deepEqual(
    (await call({ ...file, op: 'readFile', comparison: false, path: '../other' })).file,
    { ok: false, reason: 'unsafe' }
  )
  assert.equal((await call({ ...file, op: 'readFile', comparison: true })).file?.after, 'changed')
  await fs.writeFile(join(path, 'preview.png'), Buffer.from(image.dataUrl.split(',')[1], 'base64'))
  assert.equal(
    (await call({ ...file, op: 'previewFile', path: 'preview.png' })).preview?.bytes,
    image.dataUrl.split(',')[1]
  )
  getDb().exec(
    `CREATE TEMP TRIGGER block_delete BEFORE DELETE ON chats BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END`
  )
  await assert.rejects(call(del), /fixture rollback/)
  getDb().exec('DROP TRIGGER block_delete')
  assert.ok(repo.getChat(create.clientId))
  assert.equal(await fs.readFile(join(path, 'keep.txt'), 'utf8'), 'changed')
  assert.equal(await fs.readFile(join(tree, 'draft.txt'), 'utf8'), 'draft')
  await call(del)
  assert.ok(!(await call({ op: 'list' })).projects?.includes(project))
  assert.ok(!repo.getChat(create.clientId))
  const recovery = join(temp, '.roxy-trash')
  const removed = (await fs.readdir(recovery)).find((name) =>
    existsSync(join(recovery, name, 'project'))
  )!
  assert.equal(await fs.readFile(join(recovery, removed, 'project', 'keep.txt'), 'utf8'), 'changed')
  assert.equal(
    await fs.readFile(join(recovery, removed, 'worktrees', 'dev', 'draft.txt'), 'utf8'),
    'draft'
  )
  const another = await call({ op: 'beginUpload', project })
  const replacement = await call({ op: 'finishUpload', ticket: another.ticket })
  await assert.rejects(call({ ...del, ids: [replacement.session] }), /stale/)
  await call({ op: 'deleteSessions', project, ids: [replacement.session] })
  await call({ ...del, ids: [], generation: (await call({ op: 'list' })).generations![project] })
  assert.ok(repo.getChat(unrelated.id))
  assert.equal(await fs.readFile(join(temp, 'projects', 'example', 'example.txt'), 'utf8'), 'test')
}

async function main(): Promise<void> {
  assert.equal(homedir(), temp)
  await transport()
  const source = join(temp, 'example')
  await fs.mkdir(source)
  await fs.mkdir(join(temp, 'projects'))
  await fs.writeFile(join(source, '.env'), 'fixture')
  await fs.writeFile(join(source, 'example.txt'), 'test')
  const project = await snapshot(source)
  assert.deepEqual(
    project.files.map((f) => f.path),
    ['example.txt']
  )
  for (const path of [
    '.git/config',
    '../bad',
    '/bad',
    'a/../../b',
    'C:\\bad',
    'a/.env.local',
    'a/token.pem'
  ])
    assert.equal(allowed(path), false)
  initHostedStorage()
  await testGitLogin()
  assert.equal((await call({ op: 'list' })).configured, false)
  await testUploads()
  const setup = {
    op: 'setup',
    skills: [{ name: 'demo', data: Buffer.from('demo').toString('base64') }],
    servers: [{ id: 'example', url: 'https://example.com/mcp' }]
  }
  assert.equal((await call(setup)).skipped, 0)
  assert.equal((await call(setup)).skipped, 2)
  assert.equal(repo.listMcpServers()[0].enabled, false)
  const extra = {
    op: 'setup',
    skills: [],
    servers: [{ id: 'example', url: 'https://second.example.com/mcp' }],
    profiles: [1, 2].map((n) => ({
      id: String(n).repeat(64),
      name: `Codex ${n}`,
      seedId: 'codex-subscription',
      identity: `test-${n}@example.org`,
      model: `choice${n}`,
      apiKey: 'never-store'
    }))
  }
  assert.equal((await call(extra)).added, 3)
  assert.equal((await call(extra)).skipped, 3)
  const merged = replySchema.parse(await call({ op: 'list' }))
  assert.equal(merged.profiles?.length, 2)
  assert.equal(merged.accounts?.length, 0)
  assert.ok(!JSON.stringify(merged).includes('never-store'))
  assert.deepEqual(
    repo
      .listMcpServers()
      .map((s) => s.id)
      .sort(),
    ['example', 'example-2']
  )
  assert.ok(repo.listMcpServers().every((s) => !s.enabled))
  assert.equal((await call({ op: 'list' })).configured, true)
  const { session } = await call(project)
  assert.ok(session)
  await assert.rejects(call(project), /EEXIST/)
  await assert.rejects(call({ op: 'read', session: repo.createChat().id }), /missing/)
  const input = { op: 'send', session, requestId: randomUUID(), text: 'say hello' }
  await assert.rejects(call(input), /provider/)
  const p = repo.connectProvider({
    id: 'openai',
    apiKey: 'fixture',
    baseURL: 'https://fixture.invalid/v1',
    defaultModel: 'fixture'
  })
  repo.setActiveProvider(p.id, 'fixture')
  const originalFetch = globalThis.fetch
  let requests = 0
  globalThis.fetch = async (url) => {
    if (String(url).includes('models.dev')) return new Response('{}')
    assert.ok(String(url).includes('fixture.invalid'))
    requests++
    return new Response(
      'data: ' +
        JSON.stringify({ choices: [{ delta: { content: 'Fixture answer' } }] }) +
        '\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } }
    )
  }
  startAutomation()
  await call(input)
  await call(input)
  // No desktop, window or subscription is present during execution.
  for (let i = 0; i < 200 && repo.listQueue(session).length; i++)
    await new Promise((r) => setTimeout(r, 25))
  assert.equal(requests, 1)
  const reply = await call({ op: 'read', session })
  assert.equal(reply.messages?.at(-1)?.content, 'Fixture answer')
  assert.equal(reply.busy, false)
  const other = await call({ op: 'create', project: 'example' })
  assert.equal(repo.getChat(other.session!)?.worktreePending?.mode, 'new')
  await call({ op: 'stop', session })
  assert.equal((await call({ op: 'read', session })).paused, true)
  assert.equal((await call({ op: 'list' })).sessions?.length, 2)
  globalThis.fetch = originalFetch
  await testSubscriptions(other.session!)
  globalThis.fetch = async () => new Response('{}')
  if (process.argv.includes('--ui')) await desktop(session)
  await testDelete()
  console.log(
    'HOSTING OK: TLS pin, setup, snapshot, independent queue, deduplication and reconnect'
  )
}
app
  .whenReady()
  .then(main)
  .finally(() => {
    stopAutomation()
    closeDb()
  })
  .then(
    () => app.exit(0),
    (e) => {
      console.error(e)
      app.exit(1)
    }
  )
