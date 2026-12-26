import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  matchesAccount,
  type Subscription,
  type Attempt,
  type ServerAccount
} from '../../shared/hosting'
import { pickDefaultModel } from '../../shared/models'
import * as repo from '../db/repo'
import * as copilot from '../services/copilot'
import * as proxy from '../services/cliproxy'
import { listModels, invalidateCopilotModels } from '../services/models'
import { invalidateCopilotToken } from '../services/llm'
import { sessionBusy } from '../services/turn-state'
import { isVisibleQueueItem } from '../../shared/queue'
import type { installSubscription } from './grants'

export const callback = z.object({
  op: z.literal('callback'),
  id: z.string().uuid(),
  state: z.string().min(1).max(512),
  code: z.string().min(1).max(8192)
})
type Pending = { attempt: Attempt; state?: string; cancel?: () => void }
const pending = new Map<string, Pending>()

export function accounts(): ServerAccount[] {
  const settings = repo.getSettings()
  return repo
    .listConnectedProviders()
    .filter((p) => p.enabled && p.hasCredential)
    .map(({ id, seedId, name, identity, defaultModel }) => ({
      id,
      seedId,
      name,
      identity,
      model:
        (id === settings.activeProviderId ? settings.activeModel : null) ??
        defaultModel ??
        repo.listRecentModels(id)[0]?.model
    }))
}

export async function useAccount(id: string, session?: string): Promise<void> {
  const p = accounts().find((p) => p.id === id)
  if (!p) throw Error('provider')
  const model = p.model ?? pickDefaultModel(await listModels(id))
  if (!model) throw Error('provider')
  if (session) {
    if (sessionBusy(session) || repo.listQueue(session).some(isVisibleQueueItem))
      throw Error('busy')
    repo.setChatConfig(session, { providerId: id, model })
  } else repo.setActiveProvider(id, model)
}

export function authorization(id: string): Attempt {
  return pending.get(id)?.attempt ?? { id, status: 'failed' }
}

export function cancelAuthorization(id: string): void {
  const entry = pending.get(id)
  if (entry?.attempt.status !== 'waiting') return
  pending.delete(id)
  entry.cancel?.()
}

export async function complete(input: z.infer<typeof callback>): Promise<void> {
  const login = pending.get(input.id)
  if (!login || login.attempt.status !== 'waiting' || login.state !== input.state)
    throw Error('provider')
  login.state = undefined
  await proxy.completeHostedLogin(input.state, input.code)
}

export async function acceptSubscription({
  profile,
  grant,
  reconnect
}: z.infer<typeof installSubscription>): Promise<void> {
  const identity =
    grant.type === 'github-copilot' ? await copilot.accountIdentity(grant.accessToken) : grant.email
  const approved = { ...profile, id: '', identity }
  if (profile.identity && !matchesAccount(profile, approved)) throw Error('provider')
  const existing = accounts().find((p) =>
    reconnect ? p.id === reconnect : matchesAccount(approved, p)
  )
  if (
    reconnect &&
    (!existing ||
      existing.seedId !== profile.seedId ||
      (existing.identity && !matchesAccount(approved, existing)))
  )
    throw Error('provider')
  if (existing && !reconnect) throw Error('provider')
  let id: string
  if (grant.type === 'github-copilot') {
    id = repo.storeCopilotCredential(grant, existing?.id, identity).id
    invalidateCopilotModels(id)
    invalidateCopilotToken(undefined, id)
  } else {
    id = (await proxy.installHostedGrant(profile.seedId, grant, existing?.id)).id
  }
  if (!existing) repo.renameProvider(id, profile.name)
  const models = await listModels(id)
  const model = models.find((m) => m.id === profile.model)?.id ?? pickDefaultModel(models)
  if (!model) throw Error('provider')
  repo.recordRecentModel(id, model)
  if (!repo.getSettings().activeProviderId) repo.setActiveProvider(id, model)
}

export async function authorize(profile: Subscription) {
  const { seedId, identity } = profile
  const attempt: Attempt = { id: randomUUID(), status: 'waiting' }
  const entry: Pending = { attempt }
  const before = accounts()
  const linked = before.find((account) => matchesAccount(profile, account))
  if (linked) return { attempt: { ...attempt, status: 'connected' as const, accountId: linked.id } }
  let url: string
  let finish: () => Promise<string>
  if (seedId === 'github-copilot') {
    const flow = await copilot.startDeviceFlow()
    url = flow.verificationUri
    attempt.userCode = flow.userCode
    finish = async () => {
      const token = await copilot.pollForToken(flow.deviceCode, flow.interval)
      const login = await copilot.accountIdentity(token.accessToken)
      if (!pending.has(attempt.id)) throw Error('cancelled')
      if (identity && login.split(':')[0] !== identity.split(':')[0]) throw Error('provider')
      const existing = accounts().find((p) => matchesAccount({ ...profile, identity: login }, p))
      const saved = repo.storeCopilotCredential(token, existing?.id, login)
      invalidateCopilotModels(saved.id)
      invalidateCopilotToken(undefined, saved.id)
      return saved.id
    }
  } else {
    const login = await proxy.startLogin(seedId, true)
    entry.cancel = () => proxy.finishLogin(login.state)
    url = login.url
    attempt.userCode = (await proxy.status()).deviceCodes?.[seedId]
    if (new URL(url).searchParams.has('redirect_uri')) {
      if (new URL(url).searchParams.get('state') !== login.state) {
        proxy.finishLogin(login.state)
        throw Error('provider')
      }
      entry.state = login.state
    }
    finish = async () => {
      const result = await proxy.pollLogin(login.state)
      if (!pending.has(attempt.id) || !result.ok || !result.accountFile) throw Error('provider')
      const approved = result.accounts.find((a) => a.file === result.accountFile)
      if (!approved || (identity && approved.email?.toLowerCase() !== identity.toLowerCase()))
        throw Error('provider')
      const account = await proxy.bindHostedAccount(seedId, approved)
      return account.id
    }
  }
  // Provider approvals outlive individual HTTPS requests. Only the short-lived
  // user code and an opaque handle are needed by the renderer.
  pending.set(attempt.id, entry)
  setTimeout(() => pending.delete(attempt.id), 16 * 60_000).unref()
  void finish()
    .then(async (id) => {
      const models = await listModels(id)
      if (!pending.has(attempt.id)) return
      const model = models.find((m) => m.id === profile.model)?.id ?? pickDefaultModel(models)
      if (!model) throw Error('provider')
      if (!before.some((p) => p.id === id)) repo.renameProvider(id, profile.name)
      repo.recordRecentModel(id, model)
      if (!repo.getSettings().activeProviderId) repo.setActiveProvider(id, model)
      attempt.accountId = id
      attempt.status = 'connected'
    })
    .catch(() => {
      attempt.status = 'failed'
    })
    .finally(() => {
      entry.state = undefined
      entry.cancel = undefined
      delete attempt.userCode
    })
  return { attempt, url }
}
