import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID, X509Certificate } from 'node:crypto'
import { createServer } from 'node:https'
import { mkdtempSync, readFileSync, realpathSync, promises as fs } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import { registerIpc } from '../src/main/ipc'
import { voiceState } from '../src/main/services/voice'
import { setNarreteWindow } from '../src/main/services/narrete'
import { CHANNELS } from '../src/shared/ipc'
import { closeDb, getDb } from '../src/main/db/database'
import * as repo from '../src/main/db/repo'
import { handleHostedRequest as call } from '../src/main/hosting/runtime'
import { allowed, snapshot } from '../src/main/hosting/files'
import { post } from '../src/main/hosting/transport'
import { openApproval } from '../src/main/hosting/signin'
import { subscriptions } from '../src/main/hosting/client'
import { matchesAccount, replySchema, subscription } from '../src/shared/hosting'
import { startAutomation, stopAutomation } from '../src/main/services/automation'
import { claimTurn } from '../src/main/services/turn-state'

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

async function testSubscriptions(session: string): Promise<void> {
  const original = globalThis.fetch
  const profile = { seedId: 'github-copilot', name: 'Work', identity: '123:demo', model: 'chosen' }
  const auth = { op: 'authorize', profile }
  const oldDefault = repo.getSettings().activeProviderId
  const loginUrl = 'https://github.com/login/device'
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
        data: ['first', 'chosen'].map((id) => ({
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
    assert.ok(matchesAccount({ ...profile, identity: '123:renamed' }, linked))
    assert.equal(matchesAccount({ ...profile, identity: '124:demo' }, linked), false)
    assert.equal(repo.getSettings().activeProviderId, oldDefault)
    await call({ op: 'useProvider', id: linked.id, session })
    assert.equal(repo.getChat(session)?.providerId, linked.id)
    assert.equal(repo.getChat(session)?.model, 'chosen')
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
  let imported = false
  const sends: string[] = []
  let running = false
  let stopped = false
  ipcMain.handle(CHANNELS.hostingCall, async (_, id, action) => {
    assert.equal(id, 'demo')
    if (action.op === 'setup') {
      assert.deepEqual(action.choices, { skills: true, mcp: true, preferences: true })
      imported = true
      return {}
    }
    if (action.op === 'list' && !imported) return { configured: false, sessions: [], accounts: [] }
    if (action.op === 'upload') return { uploadIssue: { reason: 'duplicate', path: 'example' } }
    if (action.op === 'read') {
      const state = await call(action)
      if (action.session !== session)
        return { ...state, accounts: [], providerId: null, model: null }
      return { ...state, busy: running, paused: stopped }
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
   form.requestSubmit()
   const box=await wait(()=>document.querySelector('input[name=skills]'))
   await wait(()=>document.querySelectorAll('input[name=subscription]:checked').length===3)
   if(box.form.querySelector('input[name=key],input[name=model]'))throw Error('Unexpected manual fields')
   for(const input of box.form.querySelectorAll('input[name=subscription]:checked')) input.click()
   box.form.requestSubmit()
   await wait(()=>document.querySelector('#settings-hosting-panel [role=status]'))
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
   const field=()=>document.querySelector('main .composer-panel textarea')
   const enter=value=>{
     const el=field()
     el.focus()
     Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,value)
     el.dispatchEvent(new Event('input',{bubbles:true}))
   }
   const press=key=>field().dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
   if(!field() || !document.querySelector('main input[type=file]')||document.querySelector('main select'))throw Error('Hosted composer controls')
   const dt=new DataTransfer()
   dt.items.add(new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),c=>c.charCodeAt(0))],'fixture.png',{type:'image/png'}))
   field().dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:dt}))
   await wait(()=>document.querySelector('main .composer-panel img[alt="fixture.png"]'))
   document.querySelector('main .composer-panel [aria-haspopup=listbox]').click()
   await wait(()=>document.querySelectorAll('main .composer-panel [role=option]').length>=2)
   document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))
   enter('@roxy hosted draft')
   const other=Array.from(group.querySelectorAll('button')).find(el=>el!==chat&&el.classList.contains('pl-6'))
   other.click()
   await wait(()=>document.querySelector('main .composer-panel')?.textContent.includes('Connect a provider'))
   if(field().value)throw Error('Draft crossed hosted sessions')
   enter('not configured')
   press('Enter')
   if(!document.querySelector('main .composer-panel button[aria-label=Send]').disabled)throw Error('Missing provider allowed a send')
   chat.click()
   await wait(()=>field()?.value==='@roxy hosted draft' && document.querySelector('main .composer-panel [aria-haspopup=listbox]'))
   press('Enter')
   await wait(()=>document.querySelector('main [role=alert]'))
   if(field().value!=='@roxy hosted draft')throw Error('Lost failed draft')
   press('Enter')
   await wait(()=>!field().value && document.querySelector('main .composer-panel button[title="Stop (Esc)"]'))
   enter('next draft')
   press('Escape')
   await wait(()=>document.querySelector('main')?.innerText.includes('Stopped.'))
   if(field().value!=='next draft')throw Error('Stop cleared draft')
   const rows=()=>group.querySelectorAll('button.pl-6')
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
   edit.value='New title'
   edit.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))
   await wait(()=>group.textContent.includes('New title'))
   group.querySelector('button[title="Delete session"]').click()
   await wait(()=>rows().length===1)
   const add=group.querySelector('button[title="New session in this project"]')
   add.click()
   await wait(()=>rows().length===2)
   group.querySelector('button[title="Manage example"]').click()
   const clear=await menuItem('Delete all sessions')
   clear.click()
   await wait(()=>rows().length===0)
   add.click()
   await wait(()=>rows().length===1)
   return badge.textContent
  })()`)
    assert.equal(result, 'Germany')
    assert.equal(sends.length, 2)
    assert.equal(sends[0], sends[1])
    assert.ok(stopped)
    assert.equal((await call({ op: 'list' })).sessions?.length, 1)
    assert.equal(repo.getChat(session), undefined)
  } finally {
    win.destroy()
  }
}

async function testUploads(): Promise<void> {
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
  assert.ok((await call({ op: 'create', project })).session)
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
  getDb().exec('CREATE TABLE hosting_state(id TEXT PRIMARY KEY)')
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
