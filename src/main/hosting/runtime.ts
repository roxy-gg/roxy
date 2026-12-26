import { createServer } from 'node:http'
import {
  promises as fs,
  lstatSync,
  realpathSync,
  renameSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { z } from 'zod'
import {
  action,
  projectName,
  provider,
  setupProfile,
  matchesAccount,
  type ServerAccount,
  type HostReply
} from '../../shared/hosting'
import { isSeedProviderId } from '../../shared/providers'
import { isValidSkillName } from '../../shared/skills'
import { uniqueSlug } from '../../shared/slugs'
import { partsToContent } from '../../shared/parts'
import { displayParts, history } from './transcript'
import { resolveSessionConfig } from '../../shared/session-config'
import { listModelCatalog } from '../services/models'
import { defaultWorktreeRoot, resolveCommit, currentBranch, hasOrigin } from '../services/git'
import {
  inspectWorkspace,
  listWorkspace,
  readWorkspace,
  writeWorkspace,
  previewWorkspace,
  serveWorkspaceMedia
} from '../services/workspace-inspector'
import { sessionCwd } from '../services/workspace'
import { isVisibleQueueItem, moveVisibleQueueItem } from '../../shared/queue'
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
import { claimTurn, sessionBusy, stopTurn, queuePaused, resumeQueue } from '../services/turn-state'
import { compactChat } from '../services/compaction'
import {
  cancelSubagentRun,
  cancelSubagentRunsFor,
  listRunningSubagents
} from '../services/subagent-stream'
import { cancelToolCall, cancelToolCallsFor } from '../services/tool-runs'
import { connectVerifiedProvider } from '../services/provider-connect'
import { refreshSkills } from '../services/skills'
import { upload, installProject, transfer, receive } from './files'
import { exportCommits } from './repository'
import { installGit } from './git-auth'
import { connectGit, disconnectGit, gitAccounts, startGitHelper } from './git-store'
import { installSubscription } from './grants'
import {
  accounts,
  acceptSubscription,
  authorize,
  authorization,
  cancelAuthorization,
  callback,
  complete,
  useAccount
} from './accounts'

const setupInput = z.object({
  op: z.literal('setup'),
  profiles: setupProfile.array().max(500).optional(),
  account: provider.optional(),
  skills: z
    .array(z.object({ name: z.string().refine(isValidSkillName), data: z.string().base64() }))
    .max(1000),
  servers: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(120),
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
const inputSchema = z.union([
  action,
  installGit,
  installSubscription,
  setupInput,
  upload,
  callback,
  transfer,
  z.object({ op: z.literal('exportCommits'), session: z.string().uuid() })
])
const root = () => join(homedir(), 'projects')
const saving = new Set<string>()

function generation(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true })
  if (!stat?.isDirectory() || realpathSync(path) !== path) return
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
}

// Only move direct, node-owned checkout roots. Keep the original Git metadata
// and a manifest together for recovery; never recursively remove user files.
function retireProject(path: string, worktrees: string[], removeHistory: () => void): void {
  const worktreeDir = join(defaultWorktreeRoot(), basename(path))
  if (worktrees.some((w) => dirname(w) !== worktreeDir)) throw Error('ownership')
  const hasTrees = lstatSync(worktreeDir, { throwIfNoEntry: false })
  if (hasTrees) {
    if (!generation(worktreeDir)) throw Error('ownership')
    for (const name of readdirSync(worktreeDir)) {
      const tree = join(worktreeDir, name)
      const git = join(tree, '.git')
      if (!generation(tree) || !lstatSync(git, { throwIfNoEntry: false })?.isFile())
        throw Error('ownership')
      const pointer = readFileSync(git, 'utf8').trim()
      if (
        !pointer.startsWith('gitdir: ') ||
        dirname(realpathSync(pointer.slice(8))) !== join(path, '.git', 'worktrees')
      )
        throw Error('ownership')
    }
  }
  const trash = join(homedir(), '.roxy-trash')
  mkdirSync(trash, { recursive: true, mode: 0o700 })
  if (!generation(trash)) throw Error('ownership')
  const dest = join(trash, randomUUID())
  mkdirSync(dest, { mode: 0o700 })
  writeFileSync(
    join(dest, 'paths.json'),
    JSON.stringify({ path, worktreeDir: hasTrees ? worktreeDir : null }),
    { mode: 0o600 }
  )
  renameSync(path, join(dest, 'project'))
  let moved = false
  try {
    if (hasTrees) {
      renameSync(worktreeDir, join(dest, 'worktrees'))
      moved = true
    }
    removeHistory()
  } catch (e) {
    if (moved) renameSync(join(dest, 'worktrees'), worktreeDir)
    renameSync(join(dest, 'project'), path)
    throw e
  }
}

function unlinkedProfiles(connected: ServerAccount[]): ServerAccount[] {
  const db = getDb()
  const rows = db.prepare('SELECT profile FROM hosting_profiles ORDER BY rowid').all() as {
    profile: string
  }[]
  return rows
    .map((row) => setupProfile.parse(JSON.parse(row.profile)))
    .filter((p) => !connected.some((a) => matchesAccount(p, a)))
}

async function configure(input: z.infer<typeof setupInput>): Promise<HostReply> {
  if (input.account) {
    const { id, key, model } = input.account
    const result = await connectVerifiedProvider({ id, apiKey: key, defaultModel: model })
    if (!result.ok) throw Error('provider')
    repo.setActiveProvider(result.provider.id, model)
  }
  const db = getDb()
  let skipped = 0
  const connected = accounts()
  const suggestions = unlinkedProfiles(connected)
  const insert = db.prepare('INSERT OR IGNORE INTO hosting_profiles (id,profile) VALUES (?,?)')
  for (const profile of input.profiles ?? []) {
    if (
      !isSeedProviderId(profile.seedId) ||
      [...connected, ...suggestions].some((a) => matchesAccount(profile, a)) ||
      !insert.run(profile.id, JSON.stringify(profile)).changes
    ) {
      skipped++
      continue
    }
    suggestions.push(profile)
  }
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
  const servers = new Map(repo.listMcpServers().map((s) => [s.id, s.config]))
  for (const { id, url } of input.servers) {
    // Keep any existing connection, including its authentication and enabled state.
    let name = id
    let suffix = 2
    while (servers.has(name)) {
      const existing = servers.get(name)!
      if (existing.type === 'remote' && existing.url === url) break
      name = `${id.slice(0, 110)}-${suffix++}`
    }
    if (servers.has(name)) {
      skipped++
      continue
    }
    const saved = repo.upsertMcpServer({
      id: name,
      config: { type: 'remote', url },
      enabled: false
    })
    servers.set(saved.id, saved.config)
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
  const added =
    input.skills.length +
    input.servers.length +
    (input.profiles?.length ?? 0) +
    Number(!!input.preferences) -
    skipped
  return { skipped, added, unlinked: suggestions.length }
}

export async function handleHostedRequest(value: unknown): Promise<HostReply> {
  const input = inputSchema.parse(value)
  if (input.op === 'installGit') {
    await connectGit(input.grant, input.revision).catch((error) => {
      if (error instanceof Error && error.message === 'stale') throw error
      throw Error('provider')
    })
    return { gitAccounts: gitAccounts() }
  }
  if (input.op === 'disconnectGit') {
    disconnectGit(input.provider, input.revision)
    return { gitAccounts: gitAccounts() }
  }
  if (input.op === 'installSubscription') {
    await acceptSubscription(input).catch(() => {
      throw Error('provider')
    })
    return {}
  }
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
      generation: generation(result.workspacePath),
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
  if (input.op === 'models') {
    if (!accounts().some((a) => a.id === input.id)) throw Error('provider')
    return { catalog: await listModelCatalog(input.id, input.refresh) }
  }
  if (input.op === 'list') {
    const connected = accounts()
    const projects = repo
      .listProjectOrder()
      .filter((path) => dirname(path) === root() && projectName.safeParse(basename(path)).success)
    return {
      gitTransfer: true,
      desktopSignIn: true,
      gitAccounts: gitAccounts(),
      configured:
        !!getDb().prepare('SELECT 1 FROM hosting_state WHERE id=?').get('configured') ||
        !!chats.length,
      projects: projects.map((path) => basename(path)),
      generations: Object.fromEntries(
        projects.map((path) => [basename(path), generation(path)]).filter(([, id]) => !!id)
      ),
      supportsImages: true,
      model: settings.activeModel,
      accounts: connected,
      profiles: unlinkedProfiles(connected),
      providerId: settings.activeProviderId,
      sessions: chats.map((c) => ({
        id: c.id,
        project: basename(c.workspacePath!),
        title: c.title,
        branch: c.branch,
        busy: sessionBusy(c.id)
      }))
    }
  }
  if (input.op === 'upload' || input.op === 'create') {
    const workspacePath =
      input.op === 'upload' ? await installProject(root(), input) : join(root(), input.project)
    const existing = chats.filter((c) => c.workspacePath === workspacePath)
    if (input.op === 'create' && !repo.listProjectOrder().includes(workspacePath))
      throw Error('missing')
    if (!generation(workspacePath)) throw Error('missing')
    const clientId = input.op === 'create' ? input.clientId : undefined
    if (clientId && repo.getChat(clientId)) {
      if (existing.some((c) => c.id === clientId)) return { session: clientId }
      throw Error('stale')
    }
    const worktree =
      input.op === 'create' && settings.autoWorkstream
        ? { mode: 'new' as const, baseRef: 'HEAD' }
        : undefined
    return {
      session: repo.createChat(
        {
          workspacePath,
          title: (input.op === 'create' && input.title) || uniqueSlug(existing.map((c) => c.title)),
          worktree
        },
        clientId
      ).id
    }
  }
  if (input.op === 'deleteSessions' || input.op === 'deleteProject') {
    const workspacePath = join(root(), input.project)
    const ids = new Set(input.ids)
    const members = chats.filter((c) => c.workspacePath === workspacePath)
    if (
      input.op === 'deleteProject' &&
      (!repo.listProjectOrder().includes(workspacePath) ||
        generation(workspacePath) !== input.generation ||
        members.length !== ids.size ||
        members.some((c) => !ids.has(c.id)))
    )
      throw Error('stale')
    if (members.filter((c) => ids.has(c.id)).length !== ids.size) throw Error('missing')
    const affected = members.filter((c) => ids.has(c.id))
    for (const parent of affected) {
      for (const child of all)
        if (child.parentId === parent.id && !ids.has(child.id)) {
          ids.add(child.id)
          affected.push(child)
        }
    }
    const db = getDb()
    // No awaits from the final guard through the move and SQLite commit.
    const queued = db.prepare(
      "SELECT 1 FROM queue WHERE (chat_id=@id OR reply_to_chat_id=@id OR source_chat_id=@id) AND state!='failed' LIMIT 1"
    )
    if (
      listRunningSubagents().some(
        (run) => ids.has(run.subChatId) || (run.parentChatId && ids.has(run.parentChatId))
      ) ||
      affected.some(
        (c) => saving.has(c.id) || sessionBusy(c.id) || chatBot(c.id) || queued.get({ id: c.id })
      )
    )
      throw Error('busy')
    const remove = db.transaction(() => {
      for (const c of [...affected].reverse()) repo.removeChat(c.id)
      if (input.op === 'deleteProject') repo.pruneProjectIfEmpty(workspacePath)
      else repo.ensureProject(workspacePath)
    })
    if (input.op === 'deleteProject')
      retireProject(
        workspacePath,
        members.flatMap((c) => (c.worktreePath ? [c.worktreePath] : [])),
        remove
      )
    else remove()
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
  if (input.op === 'exportCommits') {
    if (
      sessionBusy(id) ||
      !generation(chat.workspacePath!) ||
      (chat.worktreePath && !generation(chat.worktreePath))
    )
      throw Error('busy')
    return { commitExport: await exportCommits(sessionCwd(id)) }
  }
  if (input.op === 'inspect' || 'rootId' in input) {
    if (!generation(chat.workspacePath!) || (chat.worktreePath && !generation(chat.worktreePath)))
      throw Error('missing')
    if (input.op === 'inspect') return { inspection: await inspectWorkspace(id) }
    if (input.op === 'directory')
      return { directory: await listWorkspace(id, input.rootId, input.path) }
    if (input.op === 'readFile')
      return { file: await readWorkspace(id, input.rootId, input.path, input.comparison) }
    if (input.op === 'previewFile') {
      const preview = await previewWorkspace(id, input.rootId, input.path)
      if (!preview.ok) return { preview }
      if (preview.size > 12 * 1024 * 1024) return { preview: { ok: false, reason: 'tooLarge' } }
      const response = await serveWorkspaceMedia(new Request(preview.url))
      if (!response.ok || Number(response.headers.get('Content-Length')) !== preview.size) {
        await response.body?.cancel()
        return { preview: { ok: false, reason: 'unavailable' } }
      }
      return {
        preview: {
          ok: true,
          size: preview.size,
          bytes: Buffer.from(await response.arrayBuffer()).toString('base64')
        }
      }
    }
    if (saving.has(id)) return { saved: { ok: false, reason: 'changed' } }
    saving.add(id)
    try {
      return {
        saved: await writeWorkspace(id, input.rootId, input.path, input.content, input.revision)
      }
    } finally {
      saving.delete(id)
    }
  }
  const config = resolveSessionConfig(chat, settings)
  if (input.op === 'gitInfo') {
    const cwd = sessionCwd(id)
    if (!cwd || !generation(cwd)) throw Error('missing')
    return { git: { branch: await currentBranch(cwd), hasOrigin: await hasOrigin(cwd) } }
  }
  if (input.op === 'fork') {
    const baseRef = chat.worktreePath ? await resolveCommit(chat.worktreePath) : null
    if (chat.worktreePath && !baseRef) throw Error('missing')
    const fork = repo.forkChat(id, { title: input.title })
    if (chat.worktreePath || chat.worktreePending)
      repo.setChatWorktreePending(fork.id, { mode: 'new', ...(baseRef ? { baseRef } : {}) })
    return { session: fork.id }
  }
  if (input.op === 'compact') {
    if (!config.providerId || !config.model) throw Error('provider')
    if (repo.listQueue(id).some(isVisibleQueueItem)) throw Error('busy')
    const controller = new AbortController()
    const release = claimTurn(id, controller)
    if (!release) throw Error('busy')
    try {
      await compactChat(id, config.providerId, config.model, controller.signal)
    } finally {
      release()
    }
    return {}
  }
  if (input.op === 'setConfig') {
    const patch = input.patch
    if ('providerId' in patch) {
      if (!accounts().some((a) => a.id === patch.providerId)) throw Error('provider')
      const catalog = await listModelCatalog(patch.providerId)
      if (!catalog.models.some((m) => m.id === patch.model) || !repo.getChat(id))
        throw Error('provider')
    }
    if (sessionBusy(id) || repo.listQueue(id).some(isVisibleQueueItem)) throw Error('busy')
    const updated = repo.setChatConfig(id, patch)
    return { config: resolveSessionConfig(updated, settings) }
  }
  if (input.op === 'cancelTool') {
    cancelToolCall(input.callId, id)
    return {}
  }
  if (input.op === 'cancelSubagent') {
    if (
      !listRunningSubagents().some((r) => r.parentChatId === id && r.subChatId === input.subChatId)
    )
      throw Error('missing')
    cancelSubagentRun(input.subChatId)
    return {}
  }
  if (input.op === 'rename') {
    repo.renameChat(id, input.title)
    return {}
  }
  if (input.op === 'removeQueued' || input.op === 'moveQueued' || input.op === 'editQueued') {
    const items = repo.listQueue(id)
    const item = items.find((q) => q.id === input.id && isVisibleQueueItem(q))
    if (!item) throw Error('missing')
    if (input.op === 'removeQueued') repo.removeQueueItem(item.id)
    else if (input.op === 'moveQueued') {
      const order = moveVisibleQueueItem(items, item.id, input.direction)
      if (order)
        repo.reorderQueue(
          id,
          order.map((q) => q.id)
        )
    } else {
      if (input.images) validateForwardedImages(input.images)
      repo.updateQueueItem(item.id, input.text, input.images)
      resumeQueue(id)
    }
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
    if (!config.providerId) throw Error('provider')
    if (input.images?.length) {
      try {
        validateForwardedImages(input.images)
      } catch {
        throw Error('images')
      }
    }
    if (!generation(chat.workspacePath!)) throw Error('missing')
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
  // Never let editing a truncated preview overwrite a full prompt or attachments.
  const queueBytes = queue.reduce(
    (n, q) =>
      n +
      Buffer.byteLength(JSON.stringify(q.content)) +
      (q.images ?? []).reduce((sum, i) => sum + i.dataUrl.length, 0),
    0
  )
  return {
    cwd: sessionCwd(id),
    gitTransfer: true,
    info: { description: chat.description, tasks: chat.tasks },
    queued:
      queueBytes <= 4_500_000
        ? queue.map(({ id, content, createdAt, images, waitReason }) => ({
            id,
            content,
            createdAt,
            images,
            waitReason
          }))
        : undefined,
    supportsImages: true,
    session: id,
    accounts: accounts(),
    config,
    providerId: config.providerId,
    model: config.model,
    busy: sessionBusy(id),
    paused: queuePaused(id),
    ...history(id, input.historyKey, chat.contextSummaryAt ?? 0, chat.contextSummary?.length ?? 0),
    liveParts: live ? displayParts(live.parts, true) : undefined,
    activityAge: live ? Math.max(0, Date.now() - live.activityStartedAt) : undefined,
    live: live ? partsToContent(live.parts).slice(-32000) : '',
    queueIds: queue.map((q) => q.id),
    queue: queue.map(
      (q) => q.content.slice(0, 500) || q.images?.map((i) => i.name).join(', ') || ''
    )
  }
}

export function initHostedStorage(): void {
  getDb().exec(`CREATE TABLE IF NOT EXISTS hosting_state(id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS hosting_git(provider TEXT PRIMARY KEY,revision TEXT NOT NULL,data TEXT NOT NULL,invalid INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS hosting_profiles(id TEXT PRIMARY KEY,profile TEXT NOT NULL)`)
}

export async function startHostedRuntime(): Promise<void> {
  const socket = '/run/roxy/runtime.sock'
  await fs.mkdir(root(), { recursive: true })
  initHostedStorage()
  await startGitHelper()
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
        if (error.message === 'stale') status = 412
        if (error.message === 'noCommits') status = 428
        if (error.message === 'history') status = 416
        if (error.message === 'ownership') status = 424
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
