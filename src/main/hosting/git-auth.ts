import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import {
  gitOrganization,
  gitProvider,
  publicClientId,
  type GitProvider
} from '../../shared/hosting'

// Only public device clients. Neither a paired host nor a renderer supplies endpoints.
const microsoft = 'https://login.microsoftonline.com/organizations/oauth2/v2.0'
const providers = {
  github: {
    device: 'https://github.com/login/device/code',
    browser: 'https://github.com/login/device',
    token: 'https://github.com/login/oauth/access_token',
    scope: 'repo'
  },
  gitlab: {
    device: 'https://gitlab.com/oauth/authorize_device',
    browser: 'https://gitlab.com/oauth/device',
    token: 'https://gitlab.com/oauth/token',
    scope: 'read_user write_repository'
  },
  'azure-devops': {
    device: `${microsoft}/devicecode`,
    browser: 'https://microsoft.com/devicelogin',
    token: `${microsoft}/token`,
    scope: '499b84ac-1321-427f-aa17-267ca6975798/.default offline_access'
  }
}

export function gitClientId(provider: GitProvider): string | undefined {
  const key = `ROXY_${provider.replace('-', '_').toUpperCase()}_CLIENT_ID`
  return publicClientId.safeParse(process.env[key]).data
}

const secret = z
  .string()
  .min(1)
  .max(32768)
  .regex(/^[!-~]+$/)
export const gitGrant = z
  .object({
    provider: gitProvider,
    organization: gitOrganization.optional(),
    clientId: publicClientId.optional(),
    accessToken: secret,
    refreshToken: secret.optional(),
    expiresAt: z.number().positive().optional(),
    refreshTokenExpiresAt: z.number().positive().optional()
  })
  .refine(
    (g) => (g.provider === 'azure-devops') === !!g.organization && (!g.refreshToken || !!g.clientId)
  )
export type GitGrant = z.infer<typeof gitGrant>
export const installGit = z.object({
  op: z.literal('installGit'),
  grant: gitGrant,
  revision: z.string().uuid().optional()
})

export class LoginRequired extends Error {}

async function request(url: string, fields: Record<string, string>, signal?: AbortSignal) {
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { Accept: 'application/json' },
    body: new URLSearchParams(fields),
    signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])])
  })
  if (!response.ok && ![400, 401].includes(response.status)) throw Error('provider')
  const result = z.record(z.string(), z.unknown()).parse(await response.json())
  if (!response.ok && !result.error) throw Error('provider')
  return result
}

function tokens(
  provider: GitProvider,
  clientId: string,
  data: Record<string, unknown>,
  organization?: string,
  previous?: GitGrant
): GitGrant {
  if (
    ['invalid_grant', 'bad_refresh_token', 'expired_token', 'invalid_token'].includes(
      String(data.error)
    )
  )
    throw new LoginRequired()
  if (data.error) throw Error('provider')
  const expires = (seconds: unknown) =>
    typeof seconds === 'number' && seconds > 0 ? Date.now() + seconds * 1000 : undefined
  return gitGrant.parse({
    provider,
    clientId,
    organization,
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? previous?.refreshToken,
    expiresAt: expires(data.expires_in),
    refreshTokenExpiresAt: expires(data.refresh_token_expires_in) ?? previous?.refreshTokenExpiresAt
  })
}

export async function refreshGrant(grant: GitGrant): Promise<GitGrant> {
  const { provider, clientId, refreshToken, refreshTokenExpiresAt } = grant
  if (!clientId || !refreshToken || (refreshTokenExpiresAt && refreshTokenExpiresAt <= Date.now()))
    throw new LoginRequired()
  return tokens(
    provider,
    clientId,
    await request(providers[provider].token, {
      client_id: clientId,
      grant_type: 'refresh_token',
      refresh_token: refreshToken
    }),
    grant.organization,
    grant
  )
}

export async function deviceGrant(
  provider: GitProvider,
  organization: string | undefined,
  clientId: string,
  signal: AbortSignal,
  show: (code: string, url: string) => Promise<void>
): Promise<GitGrant> {
  const spec = providers[provider]
  publicClientId.parse(clientId)
  const data = await request(spec.device, { client_id: clientId, scope: spec.scope }, signal)
  const flow = z
    .object({
      device_code: secret,
      user_code: z.string().regex(/^[a-zA-Z0-9-]{4,32}$/),
      expires_in: z.number().positive(),
      interval: z.number().positive().default(5)
    })
    .parse(data)
  const deadline = Date.now() + flow.expires_in * 1000
  let interval = Math.max(1, flow.interval)
  await show(flow.user_code, spec.browser)
  while (Date.now() < deadline) {
    await delay(interval * 1000, undefined, { signal })
    const result = await request(
      spec.token,
      {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        client_id: clientId,
        device_code: flow.device_code
      },
      signal
    )
    if (result.error === 'slow_down') interval += 5
    else if (result.error !== 'authorization_pending')
      return tokens(provider, clientId, result, organization)
  }
  throw Error('expired')
}

export async function gitIdentity(grant: GitGrant): Promise<{ id: string; identity: string }> {
  const { provider, accessToken, organization } = grant
  const azure = provider === 'azure-devops'
  const url = azure
    ? `https://dev.azure.com/${organization}/_apis/connectionData`
    : provider === 'github'
      ? 'https://api.github.com/user'
      : 'https://gitlab.com/api/v4/user'
  const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'Roxy' }
  if (provider === 'gitlab' && !grant.clientId) headers['PRIVATE-TOKEN'] = accessToken
  else
    headers.Authorization =
      azure && !grant.clientId
        ? `Basic ${Buffer.from(':' + accessToken).toString('base64')}`
        : `Bearer ${accessToken}`
  const response = await fetch(url, {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(12000)
  })
  if (!response.ok) throw Error('provider')
  const user = (await response.json()) as Record<string, unknown>
  const name = z.string().trim().min(1).max(320)
  if (azure) {
    const account = z
      .object({
        id: z.string().uuid(),
        providerDisplayName: name,
        isAuthenticated: z.literal(true).optional()
      })
      .parse(user.authenticatedUser)
    if (
      /^anonymous$/i.test(account.providerDisplayName) ||
      account.id === 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    )
      throw Error('provider')
    return { id: account.id, identity: account.providerDisplayName }
  }
  return {
    id: String(z.number().int().positive().parse(user.id)),
    identity: name.parse(provider === 'github' ? user.login : user.username)
  }
}
