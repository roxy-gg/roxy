import { z } from 'zod'
import { CLIPROXY_PROVIDER_IDS } from './cliproxy'
import { MAX_FORWARDED_IMAGES, MAX_IMAGE_BYTES } from './attachments'

export const subscriptionIds = ['github-copilot', ...CLIPROXY_PROVIDER_IDS]
export const subscription = z.object({
  seedId: z.string().refine((id) => subscriptionIds.includes(id)),
  name: z.string().trim().min(1).max(100),
  identity: z.string().max(320).optional(),
  model: z.string().max(256).optional()
})
export type Subscription = z.infer<typeof subscription>
export const serverAccount = z.object({
  id: z.string(),
  seedId: z.string(),
  name: z.string(),
  identity: z.string().optional(),
  model: z.string().optional()
})
export type ServerAccount = z.infer<typeof serverAccount>
export function matchesAccount(a: Subscription, b: ServerAccount): boolean {
  if (a.seedId !== b.seedId || !a.identity || !b.identity) return false
  if (a.seedId === 'github-copilot') return a.identity.split(':')[0] === b.identity.split(':')[0]
  return a.identity.toLowerCase() === b.identity.toLowerCase()
}
export const attempt = z.object({
  id: z.string().uuid(),
  status: z.enum(['waiting', 'connected', 'failed']),
  userCode: z.string().max(128).optional(),
  accountId: z.string().optional()
})
export type Attempt = z.infer<typeof attempt>

export const serverSchema = z.object({ id: z.string(), name: z.string(), address: z.string() })
export type Host = z.infer<typeof serverSchema>
export const projectName = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[^./\\:\x00-\x1f][^/\\:\x00-\x1f]*$/)
  .refine((name) => name.trim() === name && new TextEncoder().encode(name).length <= 255)
export const uploadIssue = z.object({
  reason: z.enum([
    'name',
    'git',
    'read',
    'fileSize',
    'totalSize',
    'fileCount',
    'empty',
    'upgrade',
    'duplicate'
  ]),
  path: z.string()
})
const images = z
  .array(
    z.object({
      dataUrl: z.string().max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64),
      mediaType: z.string().max(32),
      name: z.string().max(512).optional()
    })
  )
  .max(MAX_FORWARDED_IMAGES)
export const provider = z.object({
  id: z.enum(['openai', 'anthropic', 'openrouter']),
  key: z.string().trim().min(1).max(4096),
  model: z.string().trim().min(1).max(180)
})
export const setup = z.object({
  skills: z.boolean(),
  mcp: z.boolean(),
  preferences: z.boolean()
})
export type Setup = z.infer<typeof setup>
const session = z.object({ session: z.string().uuid() })
export const action = z.discriminatedUnion('op', [
  z.object({ op: z.literal('list') }),
  z.object({ op: z.literal('authorize'), profile: subscription }),
  z.object({ op: z.literal('authorization'), id: z.string().uuid() }),
  z.object({ op: z.literal('cancelAuthorization'), id: z.string().uuid() }),
  z.object({
    op: z.literal('useProvider'),
    id: z.string().min(1),
    session: z.string().uuid().optional()
  }),
  z.object({ op: z.literal('create'), project: projectName }),
  z.object({
    op: z.literal('deleteSessions'),
    project: projectName,
    ids: z.array(z.string().uuid()).min(1).max(10000)
  }),
  session.extend({ op: z.literal('rename'), title: z.string().trim().min(1).max(200) }),
  session.extend({ op: z.literal('removeQueued'), id: z.string().uuid() }),
  session.extend({ op: z.literal('read') }),
  session.extend({ op: z.literal('stop') }),
  session.extend({
    op: z.literal('send'),
    text: z.string().trim().max(100000),
    images: images.optional(),
    requestId: z.string().uuid()
  })
])
export const clientAction = z.union([
  action,
  z.object({ op: z.literal('setup'), choices: setup }),
  z.object({ op: z.literal('upload'), project: projectName.optional() })
])
export type HostAction = z.infer<typeof clientAction>
export const replySchema = z.object({
  ticket: z.string().uuid().optional(),
  projects: projectName.array().optional(),
  uploadIssue: uploadIssue.optional(),
  queueIds: z.string().array().optional(),
  supportsImages: z.boolean().optional(),
  accounts: serverAccount.array().optional(),
  providerId: z.string().nullable().optional(),
  attempt: attempt.optional(),
  sessions: z
    .array(
      z.object({
        id: z.string().uuid(),
        project: projectName,
        title: z.string(),
        busy: z.boolean()
      })
    )
    .optional(),
  configured: z.boolean().optional(),
  model: z.string().nullable().optional(),
  session: z.string().uuid().optional(),
  busy: z.boolean().optional(),
  paused: z.boolean().optional(),
  live: z.string().optional(),
  messages: z
    .array(
      z.object({
        id: z.string(),
        role: z.string(),
        content: z.string(),
        createdAt: z.number().optional(),
        attachments: z.string().array().optional(),
        failure: z.string().nullish()
      })
    )
    .optional(),
  queue: z.array(z.string()).optional(),
  skipped: z.number().optional(),
  canceled: z.boolean().optional()
})
export type HostReply = z.infer<typeof replySchema>
export interface HostingApi {
  subscriptions(): Promise<ServerAccount[]>
  list(): Promise<Host[]>
  pair(name: string, address: string, key: string): Promise<Host>
  forget(id: string): Promise<void>
  call(id: string, action: HostAction): Promise<HostReply>
}
