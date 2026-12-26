import { createServer } from 'node:http'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { z } from 'zod'
import { action, projectName, provider, type HostReply } from '../../shared/hosting'
import { isValidSkillName } from '../../shared/skills'
import { uniqueSlug } from '../../shared/slugs'
import { partsToContent } from '../../shared/parts'
import { isVisibleQueueItem } from '../../shared/queue'
import { getDb } from '../db/database'
import * as repo from '../db/repo'
import { chatBot } from '../db/bots'
import { disposeSession } from '../services/browser'
import { killSessionBackground } from '../harness/tools'
import { validateForwardedImages } from '../services/attachments'
import {
  enqueuePrompt,
  automationSnapshot,
  notifyAutomation,
  deliveryQueue
} from '../services/automation'
import { sessionBusy, stopTurn, queuePaused, resumeQueue } from '../services/turn-state'
import { cancelSubagentRunsFor, listRunningSubagents } from '../services/subagent-stream'
import { cancelToolCallsFor } from '../services/tool-runs'
import { connectVerifiedProvider } from '../services/provider-connect'
import { refreshSkills } from '../services/skills'
import { upload, installProject, transfer, receive } from './files'
import {
  accounts,
  authorize,
  authorization,
  cancelAuthorization,
  callback,
  complete,
  useAccount
} from './accounts'

const setupInput = z.object({
  op: z.literal('setup'),
  account: provider.optional(),
  skills: z
    .array(z.object({ name: z.string().refine(isValidSkillName), data: z.string().base64() }))
    .max(1000),
  servers: z
    .array(
      z.object({
        id: z.string().min(1).max(120),
        url: z
          .string()
          .url()
          .regex(/^https:\/\/[\w.-]+(?::\d+)?\/(?:mcp|sse)?$/)
      })
    )
    .max(500),
  preferences: z
    .object({
      reasoningEffort: z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']),
      contextLimit: z.number().int().positive().nullable(),
      autoWorkstream: z.boolean(),
      branchPrefix: z.string().max(120),
      activeAgentId: z.enum(['plan', 'build']).nullable()
    })
    .optional()
})
const inputSchema = z.union([action, setupInput, upload, callback, transfer])
const root = () => join(homedir(), 'projects')

async function configure(input: z.infer<typeof setupInput>): Promise<HostReply> {
  if (input.account) {
    const { id, key, model } = input.account
    const result = await connectVerifiedProvider({ id, apiKey: key, defaultModel: model })
    if (!result.ok) throw Error('provider')
    repo.setActiveProvider(result.provider.id, model)
  }
  const db = getDb()
  let skipped = 0
  if (input.preferences) {
    const p = input.preferences
    if (
      db.prepare('INSERT OR IGNORE INTO hosting_state(id) VALUES (?)').run('preferences').changes
    ) {
      repo.setContextLimit(p.contextLimit)
      repo.setReasoningEffort(p.reasoningEffort)
      repo.setAutoWorkstream(p.autoWorkstream)
      repo.setBranchPrefix(p.branchPrefix)
      if (p.activeAgentId) repo.setActiveAgent(p.activeAgentId)
    } else skipped++
  }
  for (const { id, url } of input.servers) {
    if (repo.listMcpServers().some((s) => s.id === id)) {
      skipped++
      continue
    }
    repo.upsertMcpServer({ id, config: { type: 'remote', url }, enabled: false })
  }
  for (const skill of input.skills) {
    const folder = join(homedir(), '.roxy', 'skills', skill.name)
    await fs.mkdir(dirname(folder), { recursive: true })
    try {
      await fs.mkdir(folder)
      await fs.writeFile(join(folder, 'SKILL.md'), skill.data, { flag: 'wx', encoding: 'base64' })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      skipped++
    }
  }
  if (input.skills.length) refreshSkills()
  db.prepare('INSERT OR IGNORE INTO hosting_state(id) VALUES (?)').run('configured')
  return { skipped }
}

export async function handleHostedRequest(value: unknown): Promise<HostReply> {
  const input = inputSchema.parse(value)
  if (input.op === 'setup') return configure(input)
  if (input.op === 'authorize') return authorize(input.profile)
  if (input.op === 'authorization') return { attempt: authorization(input.id) }
  if (input.op === 'cancelAuthorization') {
    cancelAuthorization(input.id)
    return {}
  }
  if (input.op === 'callback') {
    await complete(input)
    return {}
  }
  if (input.op === 'useProvider' && !input.session) {
    await useAccount(input.id)
    return {}
  }
  if (
    input.op === 'beginUpload' ||
    input.op === 'uploadBatch' ||
    input.op === 'finishUpload' ||
    input.op === 'abortUpload'
  ) {
    const result = await receive(root(), input)
    if (!result) return {}
    if ('ticket' in result) return result
    return {
      session: repo.createChat({ workspacePath: result.workspacePath, title: uniqueSlug() }).id
    }
  }
  const all = repo.listChats()
  const chats = all.filter(
    (c) =>
      c.kind === 'main' &&
      c.workspacePath &&
      dirname(c.workspacePath) === root() &&
      projectName.safeParse(basename(c.workspacePath)).success
  )
  const settings = repo.getSettings()
  if (input.op === 'list')
    return {
      configured:
        !!getDb().prepare('SELECT 1 FROM hosting_state WHERE id=?').get('configured') ||
        !!chats.length,
      projects: repo
        .listProjectOrder()
        .filter((path) => dirname(path) === root() && projectName.safeParse(basename(path)).success)
        .map((path) => basename(path)),
      supportsImages: true,
      model: settings.activeModel,
      accounts: accounts(),
      providerId: settings.activeProviderId,
      sessions: chats.map((c) => ({
        id: c.id,
        project: basename(c.workspacePath!),
        title: c.title,
        busy: sessionBusy(c.id)
      }))
    }
  if (input.op === 'upload' || input.op === 'create') {
    const workspacePath =
      input.op === 'upload' ? await installProject(root(), input) : join(root(), input.project)
    const existing = chats.filter((c) => c.workspacePath === workspacePath)
    if (input.op === 'create' && !repo.listProjectOrder().includes(workspacePath))
      throw Error('missing')
    if ((await fs.realpath(workspacePath)) !== workspacePath) throw Error('missing')
    const worktree =
      input.op === 'create' && settings.autoWorkstream ? { mode: 'new' as const } : undefined
    return {
      session: repo.createChat({
        workspacePath,
        title: uniqueSlug(existing.map((c) => c.title)),
        worktree
      }).id
    }
  }
  if (input.op === 'deleteSessions') {
    const workspacePath = join(root(), input.project)
    const ids = new Set(input.ids)
    if (chats.filter((c) => ids.has(c.id) && c.workspacePath === workspacePath).length !== ids.size)
      throw Error('missing')
    const affected = all.filter((c) => ids.has(c.id) || (c.parentId && ids.has(c.parentId)))
    const db = getDb()
    db.transaction(() => {
      const queued = db.prepare("SELECT 1 FROM queue WHERE chat_id=? AND state!='failed' LIMIT 1")
      if (
        listRunningSubagents().some((run) => run.parentChatId && ids.has(run.parentChatId)) ||
        affected.some((c) => sessionBusy(c.id) || chatBot(c.id) || queued.get(c.id))
      )
        throw Error('busy')
      // Removing history must never remove an uncommitted checkout or the project's + button.
      for (const id of ids) repo.removeChat(id)
      repo.ensureProject(workspacePath)
    })()
    for (const c of affected) {
      if (queuePaused(c.id)) resumeQueue(c.id)
      killSessionBackground(c.id)
      disposeSession(c.id)
    }
    return {}
  }
  const id = input.session
  if (!id) throw Error('missing')
  const chat = chats.find((c) => c.id === id)
  if (!chat) throw Error('missing')
  if (input.op === 'rename') {
    repo.renameChat(id, input.title)
    return {}
  }
  if (input.op === 'removeQueued') {
    const item = repo.listQueue(id).find((q) => q.id === input.id && isVisibleQueueItem(q))
    if (!item) throw Error('missing')
    repo.removeQueueItem(item.id)
    notifyAutomation(id)
    return {}
  }
  if (input.op === 'useProvider') {
    await useAccount(input.id, chat.id)
    return {}
  }
  if (input.op === 'stop') {
    stopTurn(id)
    cancelSubagentRunsFor(id)
    cancelToolCallsFor(id)
    notifyAutomation(id)
    return {}
  }
  if (input.op === 'send') {
    if (!settings.activeProviderId) throw Error('provider')
    if (input.images?.length) {
      try {
        validateForwardedImages(input.images)
      } catch {
        throw Error('images')
      }
    }
    if ((await fs.realpath(chat.workspacePath!)) !== chat.workspacePath || !repo.getChat(id))
      throw Error('missing')
    const db = getDb()
    db.transaction(() => {
      if (
        db.prepare('INSERT OR IGNORE INTO hosting_state(id) VALUES (?)').run(input.requestId)
          .changes
      )
        enqueuePrompt(id, input.text, input.images)
    })()
    return {}
  }
  const live = automationSnapshot().find((s) => s.sessionId === id)
  const queue = deliveryQueue(id).filter(isVisibleQueueItem)
  return {
    supportsImages: true,
    session: id,
    accounts: accounts(),
    providerId: chat.providerId ?? settings.activeProviderId,
    model: chat.model ?? settings.activeModel,
    busy: sessionBusy(id),
    paused: queuePaused(id),
    messages: getDb()
      .prepare(
        `SELECT m.id, m.role, m.created_at AS createdAt, substr(m.content,1,32000) AS content,
        CASE WHEN m.role='user' AND json_valid(m.parts) THEN
          (SELECT json_group_array(coalesce(json_extract(value,'$.name'),'image')) FROM json_each(m.parts) WHERE json_extract(value,'$.type')='image')
        END AS names,
        (SELECT substr(q.error,1,500) FROM queue q WHERE q.chat_id=m.chat_id AND q.message_id=m.id AND q.state='failed' LIMIT 1) AS failure
        FROM messages m WHERE m.chat_id=? ORDER BY m.created_at DESC, m.rowid DESC LIMIT 100`
      )
      .all(id)
      .reverse()
      .map((row) => {
        const { names, ...message } = row as {
          names: string | null
          id: string
          role: string
          content: string
        }
        return { ...message, attachments: names ? JSON.parse(names) : undefined }
      }),
    live: live ? partsToContent(live.parts).slice(-32000) : '',
    queueIds: queue.map((q) => q.id),
    queue: queue.map(
      (q) => q.content.slice(0, 500) || q.images?.map((i) => i.name).join(', ') || ''
    )
  }
}

export async function startHostedRuntime(): Promise<void> {
  const socket = '/run/roxy/runtime.sock'
  await fs.mkdir(root(), { recursive: true })
  getDb().exec('CREATE TABLE IF NOT EXISTS hosting_state(id TEXT PRIMARY KEY)')
  await fs.rm(socket, { force: true })
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/call') throw Error('missing')
      const buffers: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 64 * 1024 * 1024) throw Error('size')
        buffers.push(chunk)
      }
      const body = Buffer.concat(buffers)
      const bytes =
        req.headers['content-encoding'] === 'gzip'
          ? await promisify(gunzip)(body, { maxOutputLength: 72 * 1024 * 1024 })
          : body
      const result = await handleHostedRequest(JSON.parse(bytes.toString()))
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      let status = 400
      if (code === 'EEXIST') status = 409
      else if (code === 'ENOSPC') status = 507
      else if (error instanceof Error) {
        if (error.message === 'busy') status = 423
        if (error.message === 'uploadBusy') status = 429
        if (error.message === 'images') status = 415
        if (error.message === 'provider') status = 422
      }
      res.writeHead(status).end('{}')
    }
  })
  await new Promise<void>((resolve, reject) =>
    server.once('error', reject).listen(socket, () => resolve())
  )
  await fs.chmod(socket, 0o660)
}
