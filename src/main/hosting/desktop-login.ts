import { randomUUID } from 'node:crypto'
import { shell } from 'electron'
import { matchesAccount, type Attempt, type HostAction } from '../../shared/hosting'
import * as copilot from '../services/copilot'
import { signInForHost } from '../services/cliproxy'
import { deviceGrant, gitClientId, gitGrant, gitIdentity } from './git-auth'
import { installSubscription } from './grants'
import { openApproval } from './signin'

type Login = Extract<HostAction, { op: 'signInGit' | 'signInProvider' }>
type Entry = { attempt: Attempt; controller: AbortController; transfer?: unknown }
const pending = new Map<string, Entry>()

export function cancelDesktopLogin(host: string): void {
  pending.get(host)?.controller.abort()
  pending.delete(host)
}

async function approve(input: Login, entry: Entry, open: typeof shell.openExternal) {
  const {
    attempt,
    controller: { signal }
  } = entry
  if (input.op === 'signInGit') {
    const { provider, organization, method, revision } = input
    if ((provider === 'azure-devops') !== !!organization) throw Error('provider')
    const grant =
      method.type === 'token'
        ? gitGrant.parse({ provider, organization, accessToken: method.token })
        : await deviceGrant(
            provider,
            organization,
            method.clientId ?? gitClientId(provider) ?? '',
            signal,
            async (code, url) => {
              signal.throwIfAborted()
              attempt.userCode = code
              await open(url)
            }
          )
    await gitIdentity(grant)
    return { op: 'installGit', grant, revision }
  }
  const { profile, reconnect } = input
  if (profile.seedId === 'github-copilot') {
    const flow = await copilot.startDeviceFlow()
    signal.throwIfAborted()
    attempt.userCode = flow.userCode
    await openApproval(profile.seedId, flow.verificationUri, async () => {}, open)
    const token = await copilot.pollForToken(flow.deviceCode, flow.interval, signal)
    const identity = await copilot.accountIdentity(token.accessToken)
    if (profile.identity && !matchesAccount(profile, { ...profile, id: '', identity }))
      throw Error('provider')
    return installSubscription.parse({
      op: 'installSubscription',
      profile,
      reconnect,
      grant: { type: 'github-copilot', ...token }
    })
  }
  const grant = await signInForHost(
    profile.seedId,
    signal,
    (code) => {
      attempt.userCode = code
    },
    open
  )
  if (profile.identity && !matchesAccount(profile, { ...profile, id: '', identity: grant.email }))
    throw Error('provider')
  return installSubscription.parse({ op: 'installSubscription', profile, reconnect, grant })
}

export function beginDesktopLogin(host: string, input: Login, open = shell.openExternal): Attempt {
  cancelDesktopLogin(host)
  const attempt: Attempt = { id: randomUUID(), status: 'waiting' }
  const entry: Entry = { attempt, controller: new AbortController() }
  pending.set(host, entry)
  setTimeout(() => {
    if (pending.get(host) === entry) cancelDesktopLogin(host)
  }, 16 * 60_000).unref()
  void approve(input, entry, open)
    .then((result) => {
      if (pending.get(host) === entry) entry.transfer = result
    })
    .catch(() => {
      attempt.status = 'failed'
    })
  return { ...attempt }
}

// Require the initiating screen to still be polling before handing anything to
// the node. A closed window, forgotten host or cancelled attempt cannot commit.
export async function pollDesktopLogin(
  host: string,
  id: string,
  cancel: boolean,
  send: (value: unknown) => Promise<unknown>
): Promise<Attempt> {
  const entry = pending.get(host)
  if (!entry || entry.attempt.id !== id) return { id, status: 'failed' }
  if (cancel || entry.attempt.status === 'failed') {
    cancelDesktopLogin(host)
    return { id, status: 'failed' }
  }
  if (!entry.transfer) return { ...entry.attempt }
  pending.delete(host)
  const transfer = entry.transfer
  delete entry.transfer
  await send(transfer)
  return { id, status: 'connected' }
}
