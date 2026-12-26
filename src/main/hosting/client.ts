import { app, safeStorage, dialog } from 'electron'
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { isSeedProviderId } from '../../shared/providers'
import * as repo from '../db/repo'
import { exportGlobalSkills } from '../services/skills'
import {
  serverSchema,
  gitProvider,
  projectName,
  subscriptionIds,
  type ServerAccount,
  clientAction,
  replySchema,
  type Host,
  type HostReply
} from '../../shared/hosting'
import { snapshot, SnapshotError } from './files'
import { post } from './transport'
import { openApproval } from './signin'
import { beginDesktopLogin, cancelDesktopLogin, pollDesktopLogin } from './desktop-login'
import { gitClientId } from './git-auth'
import { publishFromDesktop, sourceBase } from './repository'

const listeners = new Map<string, () => void>()

const stored = serverSchema.extend({
  token: z.string(),
  checkouts: z.record(z.string(), z.object({ dir: z.string(), origin: z.string() })).optional()
})
// Only a local folder selected by this device may be remembered. Never expose
// its path through the public host list or send it to the node.
function remember(id: string, generation: string, dir?: string, origin?: string): void {
  const hosts = read()
  const host = hosts.find((h) => h.id === id)
  if (!host) return
  const checkouts = (host.checkouts ??= {})
  if (dir && origin) checkouts[generation] = { dir, origin }
  else delete checkouts[generation]
  save(hosts)
}
const file = () => join(app.getPath('userData'), 'hosting.json')
function read(): z.infer<typeof stored>[] {
  return existsSync(file()) ? stored.array().parse(JSON.parse(readFileSync(file(), 'utf8'))) : []
}
function save(hosts: z.infer<typeof stored>[]): void {
  const tmp = file() + '.tmp'
  writeFileSync(tmp, JSON.stringify(hosts), { mode: 0o600 })
  renameSync(tmp, file())
}
export function list(): Host[] {
  return read().map((h) => serverSchema.parse(h))
}
export function subscriptions(hostId?: string): ServerAccount[] {
  const settings = repo.getSettings()
  return repo
    .listConnectedProviders()
    .filter(
      (p) =>
        p.enabled &&
        (subscriptionIds.includes(p.seedId) ||
          (hostId && p.auth === 'api-key' && isSeedProviderId(p.seedId)))
    )
    .sort(
      (a, b) =>
        Number(b.id === settings.activeProviderId) - Number(a.id === settings.activeProviderId)
    )
    .map(({ id, seedId, name, identity, defaultModel }) => ({
      id: hostId
        ? createHash('sha256')
            .update(JSON.stringify([hostId, seedId, id]))
            .digest('hex')
        : id,
      seedId,
      name,
      identity: subscriptionIds.includes(seedId) ? identity : undefined,
      model:
        (id === settings.activeProviderId ? settings.activeModel : null) ??
        repo.listRecentModels(id)[0]?.model ??
        defaultModel
    }))
}
export function forget(id: string): void {
  cancelDesktopLogin(id)
  for (const [key, close] of listeners)
    if (key.startsWith(id)) {
      close()
      listeners.delete(key)
    }
  save(read().filter((h) => h.id !== id))
}
export async function pair(name: string, address: string, key: string): Promise<Host> {
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
  )
    throw Error('keychain')
  const match = /^rxhost_pair_([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(key.trim())
  if (!match || !name.trim() || name.length > 48) throw Error('invalid')
  const host = { name: name.trim(), address: address.trim(), id: match[1] }
  const result = await post(host.address, host.id, { key: match[2] })
  const token = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/) }).parse(result).token
  const existing = read()
  cancelDesktopLogin(host.id)
  save([
    ...existing.filter((h) => h.id !== host.id),
    {
      ...existing.find((h) => h.id === host.id),
      ...host,
      token: safeStorage.encryptString(token).toString('base64')
    }
  ])
  return host
}

export async function call(id: string, value: unknown): Promise<HostReply> {
  const host = read().find((h) => h.id === id)
  if (!host) throw Error('missing')
  const parsed = clientAction.safeParse(value)
  if (!parsed.success)
    throw Error(
      parsed.error.issues.some((i) => i.path.includes('images')) ? 'imageLimit' : 'invalid'
    )
  const input = parsed.data
  const token = safeStorage.decryptString(Buffer.from(host.token, 'base64'))
  const send = (operation: unknown) => post(host.address, id, operation, token)
  if (input.op === 'signInGit' || input.op === 'signInProvider') {
    return { attempt: beginDesktopLogin(id, input) }
  }
  if (input.op === 'signInStatus') {
    return { attempt: await pollDesktopLogin(id, input.id, !!input.cancel, send) }
  }
  if (input.op === 'publishPR') {
    const { session, title } = input
    const state = replySchema.parse(await send({ op: 'list' }))
    const row = state.sessions?.find((s) => s.id === session)
    const generation = row && state.generations?.[row.project]
    if (!generation) throw Error('gitMismatch')
    const saved = host.checkouts?.[generation]
    const known =
      saved && (await sourceBase(saved.dir).catch(() => null))?.origin === saved.origin
        ? saved.dir
        : undefined
    return publishFromDesktop(session, title, send, known, (dir, origin) =>
      remember(id, generation, dir, origin)
    )
  }
  let body: unknown = input
  if (input.op === 'upload') {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths.length) return { canceled: true }
    const selected = result.filePaths[0]
    const project = input.project ?? basename(selected)
    if (!projectName.safeParse(project).success)
      return { uploadIssue: { reason: 'name', path: project } }
    let ticket: string | undefined
    try {
      const state = replySchema.parse(await send({ op: 'list' }))
      if ((state.projects ?? state.sessions?.map((s) => s.project))?.includes(project))
        return { uploadIssue: { reason: 'duplicate', path: project } }
      if (!state.projects) {
        if (!/^[a-zA-Z0-9_][a-zA-Z0-9_. -]{0,119}$/.test(project))
          return { uploadIssue: { reason: 'name', path: project } }
        return replySchema.parse(await send(await snapshot(selected, project)))
      }
      const source = () =>
        sourceBase(selected).catch(() => {
          throw new SnapshotError({ reason: 'gitBase', path: project })
        })
      const base = state.gitTransfer ? await source() : undefined
      const started = await send({ op: 'beginUpload', project })
      ticket = z.object({ ticket: z.string().uuid() }).parse(started).ticket
      await snapshot(selected, project, async (files) => {
        await send({ op: 'uploadBatch', ticket, files })
      })
      if (state.gitTransfer && JSON.stringify(base) !== JSON.stringify(await source()))
        throw new SnapshotError({ reason: 'gitBase', path: project })
      // Older nodes reject Azure origins rather than falling back to a snapshot.
      if (!state.gitAccounts && base?.origin?.startsWith('https://dev.azure.com/'))
        delete base.origin
      const reply = replySchema.parse(await send({ op: 'finishUpload', ticket, base }))
      if (reply.generation && base?.origin?.startsWith('https://github.com/')) {
        try {
          remember(id, reply.generation, selected, base.origin)
        } catch {
          /* Upload completed; fall back to the picker. */
        }
      }
      return reply
    } catch (error) {
      if (ticket) await send({ op: 'abortUpload', ticket }).catch(() => {})
      if (error instanceof SnapshotError) return { uploadIssue: error.issue }
      if (error instanceof Error && error.message === 'hosting:409')
        return { uploadIssue: { reason: 'duplicate', path: project } }
      throw error
    }
  }
  if (input.op === 'setup') {
    const { choices } = input
    const { reasoningEffort, contextLimit, autoWorkstream, branchPrefix, activeAgentId } =
      repo.getSettings()
    const skills = choices.skills ? await exportGlobalSkills() : []
    const servers = choices.mcp ? repo.listMcpServers() : []
    body = {
      op: 'setup',
      profiles: choices.profiles ? subscriptions(id) : undefined,
      preferences: choices.preferences
        ? {
            reasoningEffort,
            contextLimit,
            autoWorkstream,
            branchPrefix,
            activeAgentId:
              activeAgentId === 'plan' || activeAgentId === 'build' ? activeAgentId : null
          }
        : undefined,
      skills: skills.flatMap((skill) =>
        skill.files
          .filter((f) => f.path === 'SKILL.md')
          .map((f) => ({ name: skill.name, data: f.dataBase64 }))
      ),
      servers: servers.flatMap(({ id, config }) => {
        if (config.type !== 'remote') return []
        try {
          const u = new URL(config.url)
          if (
            u.protocol !== 'https:' ||
            u.username ||
            u.password ||
            u.search ||
            u.hash ||
            !['/', '/mcp', '/sse'].includes(u.pathname)
          )
            return []
          return [{ id, url: u.href }]
        } catch {
          return []
        }
      })
    }
  }
  if (input.op === 'cancelAuthorization') {
    const key = id + input.id
    listeners.get(key)?.()
    listeners.delete(key)
  }
  const result = await post(host.address, id, body, token)
  const reply = replySchema.parse(result)
  if (input.op === 'list')
    reply.gitOAuth = gitProvider.options.filter((provider) => gitClientId(provider))
  if (input.op === 'deleteProject' && host.checkouts?.[input.generation])
    remember(id, input.generation)
  if (input.op === 'authorize') {
    if (reply.attempt?.status === 'connected') return reply
    const { url } = z.object({ url: z.string().url() }).parse(result)
    const attempt = reply.attempt
    if (!attempt) throw Error('provider')
    const close = await openApproval(input.profile.seedId, url, async (state, code) => {
      await post(host.address, id, { op: 'callback', id: attempt.id, state, code }, token)
    }).catch(async () => {
      await post(host.address, id, { op: 'cancelAuthorization', id: attempt.id }, token).catch(
        () => {}
      )
      throw Error('hosting:422')
    })
    const key = id + attempt.id
    listeners.set(key, close)
    setTimeout(() => listeners.delete(key), 300000).unref()
  } else if (input.op === 'authorization' && reply.attempt?.status !== 'waiting') {
    const key = id + input.id
    listeners.get(key)?.()
    listeners.delete(key)
  }
  return reply
}
