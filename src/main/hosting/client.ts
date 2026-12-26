import { app, safeStorage, dialog } from 'electron'
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import * as repo from '../db/repo'
import { exportGlobalSkills } from '../services/skills'
import {
  serverSchema,
  subscriptionIds,
  type ServerAccount,
  clientAction,
  replySchema,
  type Host,
  type HostReply
} from '../../shared/hosting'
import { snapshot } from './files'
import { post } from './transport'
import { openApproval } from './signin'

const listeners = new Map<string, () => void>()

const stored = serverSchema.extend({ token: z.string() })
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
export function subscriptions(): ServerAccount[] {
  const settings = repo.getSettings()
  return repo
    .listConnectedProviders()
    .filter((p) => p.enabled && subscriptionIds.includes(p.seedId))
    .map(({ id, seedId, name, identity, defaultModel }) => ({
      id,
      seedId,
      name,
      identity,
      model:
        (id === settings.activeProviderId ? settings.activeModel : null) ??
        repo.listRecentModels(id)[0]?.model ??
        defaultModel
    }))
    .sort(
      (a, b) =>
        Number(b.id === settings.activeProviderId) - Number(a.id === settings.activeProviderId)
    )
}
export function forget(id: string): void {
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
  save([
    ...read().filter((h) => h.id !== host.id),
    { ...host, token: safeStorage.encryptString(token).toString('base64') }
  ])
  return host
}

export async function call(id: string, value: unknown): Promise<HostReply> {
  const host = read().find((h) => h.id === id)
  if (!host) throw Error('missing')
  const parsed = clientAction.safeParse(value)
  if (!parsed.success) throw Error('invalid')
  const input = parsed.data
  let body: unknown = input
  if (input.op === 'upload') {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths.length) return { canceled: true }
    try {
      body = await snapshot(result.filePaths[0])
    } catch {
      throw Error('snapshot')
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
  const token = safeStorage.decryptString(Buffer.from(host.token, 'base64'))
  if (input.op === 'cancelAuthorization') {
    const key = id + input.id
    listeners.get(key)?.()
    listeners.delete(key)
  }
  const result = await post(host.address, id, body, token)
  const reply = replySchema.parse(result)
  if (input.op === 'authorize') {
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
