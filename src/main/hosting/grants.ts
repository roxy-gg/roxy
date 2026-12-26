import { z } from 'zod'
import { subscription } from '../../shared/hosting'
import { upstreamFor } from '../../shared/cliproxy'

// Main-to-runtime only. Never include URLs, headers, proxy settings, file paths
// or routing metadata in a credential handoff.
const token = z.string().min(1).max(65536)
const field = z.string().max(512).optional()
export const proxyGrant = z
  .object({
    type: z.enum(['codex', 'claude', 'antigravity', 'kimi', 'xai', 'meta', 'devin']),
    access_token: token.optional(),
    refresh_token: z.string().max(65536).optional(),
    id_token: z.string().max(65536).optional(),
    token_type: field,
    auth_kind: field,
    expired: field,
    expires_in: z.number().optional(),
    last_refresh: field,
    timestamp: z.number().optional(),
    email: z.string().max(320).optional(),
    account_id: field,
    account_uuid: field,
    organization_uuid: field,
    project_id: field,
    sub: field,
    plan_type: field,
    user_id: field,
    org_id: field,
    device_id: field,
    scope: field,
    session_token: token.optional(),
    api_key: token.optional(),
    dca_token: token.optional(),
    dca_expired: field,
    dca_expires_at: z.number().optional()
  })
  .refine((g) => (g.type === 'devin' ? !!g.session_token : !!g.access_token))
export type ProxyGrant = z.infer<typeof proxyGrant>

export const installSubscription = z
  .object({
    op: z.literal('installSubscription'),
    profile: subscription,
    reconnect: z.string().min(1).optional(),
    grant: z.union([
      z.object({
        type: z.literal('github-copilot'),
        accessToken: token,
        refreshToken: token.optional(),
        expiresAt: z.number().positive().optional(),
        refreshTokenExpiresAt: z.number().positive().optional()
      }),
      proxyGrant
    ])
  })
  .refine(
    ({ profile, grant }) => grant.type === (upstreamFor(profile.seedId)?.upstream ?? profile.seedId)
  )
