import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, clipboard } from 'electron'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { getDb, closeDb } from '../src/main/db/database'
import * as repo from '../src/main/db/repo'
import * as bots from '../src/main/db/bots'
import { startAutomation, stopAutomation } from '../src/main/services/automation'
import {
  copyTunnelToken,
  restoreTunnel,
  shutdownTunnel,
  startTunnel,
  stopTunnel,
  tunnelStatus
} from '../src/main/services/mcp-tunnel'

const temp = mkdtempSync(path.join(tmpdir(), 'roxy-tunnel-'))
app.setPath('userData', temp)
process.env.ROXY_TRACK_DISABLE = '1'
process.env.ROXY_SKILLS = '0'

async function localRelay() {
  const web = path.resolve(process.env.ROXY_GG_DIR || '../roxy.gg', 'package.json')
  const fromWeb = createRequire(web)
  const { createMcpRelay } = fromWeb('tsx/cjs/api').require('./src/server/mcp-relay.ts', web)
  const http = createMcpRelay()
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const address = http.address()
  assert(address && typeof address !== 'string')
  process.env.ROXY_MCP_RELAY = `http://127.0.0.1:${address.port}`
  return http
}

async function test(): Promise<void> {
  // Never use a configured production relay implicitly. This opt-in exercises
  // both the HTTPS client and the outbound desktop WebSocket through a real edge.
  const external = process.env.ROXY_TEST_MCP_RELAY
  const http = external ? undefined : await localRelay()
  if (external) {
    assert.equal(new URL(external).protocol, 'https:')
    process.env.ROXY_MCP_RELAY = external
  }
  const origin = new URL(process.env.ROXY_MCP_RELAY!).origin
  const health = await fetch(`${origin}/api/mcp/health`, { redirect: 'error' })
  assert.deepEqual(await health.json(), { service: 'roxy-mcp', version: 1 })
  if (!external) assert.equal((await fetch(`${origin}/`)).status, 404)
  let token = ''
  clipboard.writeText = (text) => {
    token = text
  }
  const project = path.join(temp, 'project')
  mkdirSync(path.join(project, 'first', '.git'), { recursive: true })
  mkdirSync(path.join(project, 'second', '.git'), { recursive: true })
  const chat = repo.createChat({ title: 'test', workspacePath: project })
  const child = repo.createChat({ kind: 'sub', parentId: chat.id })
  const bot = bots.createBot('assistant', 'private instructions')
  repo.addMessage({
    chatId: chat.id,
    role: 'assistant',
    content: 'hidden',
    parts: [
      { type: 'reasoning', text: 'hidden' },
      { type: 'text', text: 'public reply' }
    ]
  })
  const online = async () => {
    for (let i = 0; i < 500 && tunnelStatus().phase !== 'online'; i++) await delay(25)
    const state = tunnelStatus()
    assert(state.phase === 'online')
    assert(!('expiresAt' in state))
    return state
  }
  const open = async () => {
    assert.equal(startTunnel().phase, 'starting')
    const state = await online()
    assert.equal(new URL(state.url).origin, origin)
    copyTunnelToken()
    assert(token && !JSON.stringify(state).includes(token))
    const client = new Client({ name: 'test', version: '1' })
    const headers = { Authorization: `Bearer ${token}` }
    await client.connect(
      new StreamableHTTPClientTransport(new URL(state.url), {
        requestInit: { headers, redirect: 'error' }
      })
    )
    return { client, url: state.url, headers }
  }
  async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args })
    assert(!result.isError, JSON.stringify(result))
    return JSON.parse((result.content as { text: string }[])[0].text)
  }
  try {
    assert.equal(tunnelStatus().phase, 'off')
    process.env.ROXY_MCP = '0'
    assert.equal(startTunnel().phase, 'error')
    process.env.ROXY_MCP = '1'
    const first = await open()
    assert.equal((await fetch(first.url)).status, 401)
    assert.equal(
      (await fetch(first.url, { headers: { ...first.headers, Origin: 'https://example.org' } }))
        .status,
      403
    )
    assert.equal((await fetch(first.url, { headers: first.headers })).status, 405)
    for (const [body, expected] of [
      ['{', 400],
      ['[]', 400],
      [' '.repeat(65537), 413]
    ] as const) {
      const reply = await fetch(first.url, {
        method: 'POST',
        headers: { ...first.headers, 'Content-Type': 'application/json' },
        body
      })
      assert.equal(reply.status, expected)
    }
    assert.equal((await first.client.listTools()).tools.length, 15)
    assert.equal(repo.listQueue(chat.id).length, 0)
    assert.equal(
      (await first.client.callTool({ name: 'chat_read', arguments: { chatId: child.id } })).isError,
      true
    )
    assert.equal(
      (await first.client.callTool({ name: 'repo_list', arguments: { project: temp } })).isError,
      true
    )
    assert.deepEqual((await call(first.client, 'project_list')).items, [project])
    assert.deepEqual((await call(first.client, 'repo_search', { query: 'IRS' })).items, [
      { name: 'first', path: path.join(project, 'first'), registered: false }
    ])
    assert.equal((await call(first.client, 'repo_list', { project })).roots.length, 2)
    assert.equal((await call(first.client, 'repo_status', { id: chat.id })).length, 2)
    assert.equal((await call(first.client, 'session_list')).items.length, 1)
    const read = await call(first.client, 'chat_read', { chatId: chat.id })
    assert.equal(read.messages[0].text, 'public reply')
    assert(!JSON.stringify(read).includes('hidden'))
    const results = await Promise.all(
      ['bot_list', 'session_list'].map(async (name) => {
        const result = await fetch(first.url, {
          method: 'POST',
          headers: {
            ...first.headers,
            Accept: 'application/json, text/event-stream',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 7,
            method: 'tools/call',
            params: { name, arguments: {} }
          })
        })
        return JSON.parse((await result.json()).result.content[0].text).items[0]
      })
    )
    assert.equal(results[0].chatId, bot.chatId)
    assert.equal(results[0].instructions, undefined)
    assert.equal(results[1].id, chat.id)
    const saved = path.join(temp, 'mcp-tunnel.enc')
    if (http) {
      const initial = await online()
      if (process.platform === 'win32') assert(initial.persistent)
      if (initial.persistent) {
        assert(!readFileSync(saved).includes(token))
        shutdownTunnel()
        assert.throws(copyTunnelToken)
        process.env.ROXY_MCP_RELAY = 'http://127.0.0.1:1'
        restoreTunnel(() => {})
        assert.equal(tunnelStatus().phase, 'storage-error')
        process.env.ROXY_MCP_RELAY = origin
        restoreTunnel(() => {})
        assert.equal((await online()).url, first.url)
        const originalToken = token
        token = ''
        copyTunnelToken()
        assert(token === originalToken)
        console.log('MCP: encrypted restart and relay origin binding passed')
      }
      // Force a real WebSocket disconnect and reuse the existing MCP client.
      const socket = await new Promise<import('node:net').Socket>((resolve) => {
        http.once('upgrade', (_req: unknown, socket: import('node:net').Socket) => resolve(socket))
        if (initial.persistent) {
          shutdownTunnel()
          restoreTunnel(() => {})
        } else {
          stopTunnel()
          startTunnel()
        }
      })
      const before = await online()
      socket.destroy()
      for (let i = 0; i < 50 && tunnelStatus().phase === 'online'; i++) await delay(10)
      assert.equal(tunnelStatus().phase, 'reconnecting')
      assert.equal((await online()).url, before.url)
      if (initial.persistent) assert.equal((await first.client.listTools()).tools.length, 15)
      console.log('MCP: automatically reconnected with stable URL')
    }
    await first.client.close()
    stopTunnel()
    assert(!existsSync(saved))
    restoreTunnel(() => {})
    assert.equal(tunnelStatus().phase, 'off')
    assert.throws(copyTunnelToken)
    const second = await open()
    assert.equal((await second.client.listTools()).tools.length, 15)
    assert.notEqual(first.url, second.url)
    assert.equal((await fetch(first.url, { headers: first.headers })).status, 401)
    assert.equal((await fetch(second.url, { headers: first.headers })).status, 401)
    const created = await call(second.client, 'session_create', { project, title: 'new' })
    await call(second.client, 'session_rename', { id: created.id, title: 'renamed' })
    assert.equal(repo.getChat(created.id)?.title, 'renamed')
    const createdBot = await call(second.client, 'bot_create', {
      username: 'helper',
      instructions: 'test'
    })
    for (const chatId of [created.id, createdBot.chatId]) {
      const queued = await call(second.client, 'chat_send', { chatId, prompt: 'example' })
      assert.equal(repo.listQueue(chatId)[0].id, queued.queueId)
      await call(second.client, 'chat_stop', { chatId })
      assert.equal((await call(second.client, 'chat_read', { chatId })).paused, true)
    }
    assert.equal((getDb().prepare('SELECT count(*) AS n FROM queue').get() as { n: number }).n, 2)
    const other = path.join(temp, 'other', 'second')
    mkdirSync(other, { recursive: true })
    repo.ensureProject(other)
    assert.equal((await call(second.client, 'repo_search', { query: 'second' })).items.length, 2)
    for (const target of ['second', temp, path.join(project, 'first', '.git')]) {
      const rejected = await second.client.callTool({
        name: 'session_create',
        arguments: { project: target, prompt: 'wrong target' }
      })
      assert.equal(rejected.isError, true)
    }
    assert.equal(repo.listSessionsStatus().length, 2)
    const pausedBatch = await call(second.client, 'chat_queue', {
      chatId: created.id,
      prompts: ['later'],
      notBefore: Date.now() + 3600000
    })
    assert.equal(pausedBatch.paused, true)
    const pausedQueue = await call(second.client, 'queue_list', { chatId: created.id })
    assert.equal(pausedQueue.items[1].waitReason, 'paused')
    assert.equal(pausedQueue.items[1].queueId, pausedBatch.queueIds[0])
    assert.equal(
      (
        await second.client.callTool({
          name: 'queue_manage',
          arguments: { action: 'cancel', chatId: bot.chatId, queueId: pausedBatch.queueIds[0] }
        })
      ).isError,
      true
    )
    await call(second.client, 'queue_manage', {
      chatId: created.id,
      action: 'cancel',
      queueId: pausedQueue.items[0].queueId
    })
    await call(second.client, 'queue_manage', { chatId: created.id, action: 'resume' })
    assert.equal(
      (await call(second.client, 'queue_list', { chatId: created.id })).items[0].waitReason,
      'delayed'
    )

    // Keep the MCP client on the real network. Only the model transport is a
    // fixture; Roxy's scheduler, agent turn, and transcript persistence are real.
    const realFetch = globalThis.fetch
    const model = 'test-model'
    let release!: () => void
    const holdFirst = new Promise<void>((resolve) => {
      release = resolve
    })
    const received: string[] = []
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.origin === origin) return realFetch(input, init)
      if (url.hostname === 'models.dev')
        return Response.json({
          openai: {
            models: {
              [model]: {
                id: model,
                name: 'Test',
                tool_call: true,
                limit: { context: 128000, output: 4096 }
              }
            }
          }
        })
      if (url.hostname !== 'model.invalid') throw new Error('Unexpected provider')
      const prompt = JSON.parse(String(init?.body)).messages.at(-1).content
      const text = JSON.stringify(prompt)
      if (text.includes('first task')) await holdFirst
      received.push(text)
      const frame = {
        choices: [{ delta: { content: 'Local agent answered.' }, finish_reason: null }]
      }
      return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' }
      })
    }
    const provider = repo.connectProvider({
      id: 'openai',
      baseURL: 'https://model.invalid/v1',
      apiKey: 'fixture',
      defaultModel: model
    })
    repo.setChatConfig(bot.chatId, { providerId: provider.id, model })
    repo.setActiveProvider(provider.id, model)
    repo.setAutoWorkstream(false)
    startAutomation()
    const sent = await call(second.client, 'chat_send', {
      chatId: bot.chatId,
      prompt: 'public round trip'
    })
    assert(sent.queueId)
    let reply
    for (let i = 0; i < 15; i++) {
      reply = await call(second.client, 'chat_read', { chatId: bot.chatId })
      if (!reply.running && !reply.queue.length) break
      await delay(150)
    }
    assert.equal(reply.messages.at(-1)?.text, 'Local agent answered.')
    assert.equal(reply.messages.at(-1)?.botUsername, bot.username)
    const session = await call(second.client, 'session_create', {
      project: 'FIRST',
      prompt: 'first task'
    })
    const chatId = session.chatId
    assert.equal(repo.getChatWorkspace(chatId), path.join(project, 'first'))
    assert.equal(
      (await call(second.client, 'session_list', { project: 'first' })).items[0].id,
      chatId
    )
    const batch = await call(second.client, 'chat_queue', {
      chatId,
      prompts: ['draft', 'remove', 'third task']
    })
    const busy = await call(second.client, 'queue_list', { chatId })
    assert.equal(busy.running, true)
    assert.deepEqual(
      busy.items.map((item: { queueId: string }) => item.queueId),
      [session.queueId, ...batch.queueIds]
    )
    assert.equal(busy.items[1].waitReason, 'busy')
    assert.equal(
      (
        await second.client.callTool({
          name: 'queue_manage',
          arguments: { action: 'cancel', chatId, queueId: session.queueId }
        })
      ).isError,
      true
    )
    await call(second.client, 'queue_manage', {
      chatId,
      action: 'edit',
      queueId: batch.queueIds[0],
      prompt: 'second task'
    })
    await call(second.client, 'queue_manage', {
      chatId,
      action: 'cancel',
      queueId: batch.queueIds[1]
    })
    release()
    for (let i = 0; i < 30; i++) {
      reply = await call(second.client, 'chat_read', { chatId })
      if (!reply.running && !reply.queue.length) break
      await delay(150)
    }
    assert.equal(reply.queue.length, 0)
    assert.deepEqual(
      reply.messages
        .filter((m: { role: string }) => m.role === 'user')
        .map((m: { text: string }) => m.text),
      ['first task', 'second task', 'third task']
    )
    assert.equal(received.length, 4)
    assert.match(received[0], /public round trip/)
    assert.match(received[1], /first task/)
    assert.match(received[2], /second task/)
    assert.match(received[3], /third task/)
    console.log(
      'MCP: targeted repository, busy queue, pause, delay, edit, cancel and ordered delivery passed'
    )
    globalThis.fetch = realFetch
    stopAutomation()
    console.log(
      `MCP ${external ? 'HTTPS/WSS' : 'loopback'}: client -> relay -> local agent -> stored reply -> client passed`
    )
    await second.client.close()
    stopTunnel()
    startTunnel()
    stopTunnel()
    await delay(100)
    assert.equal(tunnelStatus().phase, 'off')
    console.log('MCP tunnel: SDK, isolation, grants, transcripts, queue and revocation passed')
  } finally {
    stopAutomation()
    stopTunnel()
    closeDb()
    http?.close()
  }
}

app
  .whenReady()
  .then(test)
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
