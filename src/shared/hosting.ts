import { z } from 'zod'
import { CLIPROXY_PROVIDER_IDS } from './cliproxy'
import { MAX_FORWARDED_IMAGES, MAX_IMAGE_BYTES } from './attachments'
import type { MessagePart } from './types'

const effort = z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
const inference = z.object({
  agentId: z.enum(['build', 'plan']),
  reasoningEffort: effort,
  contextLimit: z.number().int().positive().nullable()
})
const selection = z.object({ providerId: z.string().min(1), model: z.string().min(1).max(512) })
const config = inference.extend({
  agentId: z.string(),
  providerId: z.string().nullable(),
  model: z.string().nullable()
})
const modelInfo = z.object({
  id: z.string(),
  name: z.string(),
  reasoning: z.boolean(),
  toolCall: z.boolean(),
  imageInput: z.boolean().optional(),
  reasoningEfforts: effort.array().optional(),
  contextLimit: z.number().optional(),
  contextOptions: z.number().array().optional(),
  defaultContextLimit: z.number().optional(),
  outputLimit: z.number().optional(),
  premiumMultiplier: z.number().optional()
})
const imageData = z
  .string()
  .max(4000064)
  .regex(/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/)
function displayPart(depth: number): z.ZodType<MessagePart> {
  return z.discriminatedUnion('type', [
    z.object({ type: z.literal('text'), text: z.string() }),
    z.object({ type: z.literal('reasoning'), text: z.string() }),
    z.object({
      type: z.literal('image'),
      dataUrl: imageData,
      mediaType: z.string(),
      name: z.string().optional()
    }),
    z.object({
      type: z.literal('tool'),
      tool: z.string(),
      title: z.string().optional(),
      state: z.enum(['running', 'done', 'error']),
      output: z.string().optional(),
      image: imageData.optional(),
      callId: z.string().optional(),
      cancellable: z.boolean().optional(),
      subChatId: z.string().optional(),
      resultFor: z.string().optional(),
      input: z.object({ tasks: z.never().array().max(0) }).optional(),
      diff: z.object({ path: z.string(), before: z.string(), after: z.string() }).optional(),
      children: depth
        ? displayPart(depth - 1)
            .array()
            .optional()
        : z.never().optional()
    })
  ])
}
const parts = displayPart(3).array()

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
// A suggestion is never a provider connection. It cannot be used for inference.
export const setupProfile = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  seedId: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(100),
  identity: z.string().max(320).optional(),
  model: z.string().max(256).optional()
})
export function matchesAccount(a: Subscription, b: ServerAccount): boolean {
  const left = a.identity?.trim().toLowerCase()
  const right = b.identity?.trim().toLowerCase()
  if (a.seedId !== b.seedId || !left || !right) return false
  if (a.seedId === 'github-copilot') {
    const id = left.split(':')[0]
    return /^\d+$/.test(id) && id === right.split(':')[0]
  }
  return left === right
}
export const attempt = z.object({
  id: z.string().uuid(),
  status: z.enum(['waiting', 'connected', 'failed']),
  userCode: z.string().max(128).optional(),
  accountId: z.string().optional()
})
export type Attempt = z.infer<typeof attempt>

export const gitProvider = z.enum(['github', 'gitlab', 'azure-devops'])
export type GitProvider = z.infer<typeof gitProvider>
export const gitOrganization = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,49}$/)
export const publicClientId = z.string().regex(/^[a-zA-Z0-9._-]{3,128}$/)
const gitAccount = z.object({
  provider: gitProvider,
  identity: z.string().min(1).max(320),
  organization: gitOrganization.optional(),
  renewable: z.boolean(),
  needsLogin: z.boolean(),
  revision: z.string().uuid()
})
export type GitAccount = z.infer<typeof gitAccount>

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
    'gitBase',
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
  profiles: z.boolean().optional(),
  preferences: z.boolean()
})
export type Setup = z.infer<typeof setup>
const session = z.object({ session: z.string().uuid() })
const file = session.extend({
  rootId: z.string().regex(/^[a-f0-9]{64}$/),
  path: z.string().max(4096)
})
const inspectionFailure = z.object({
  ok: z.literal(false),
  reason: z.enum(['unavailable', 'tooLarge', 'binary', 'unsafe'])
})
const count = z.number().int().nonnegative().nullable()
export const action = z.discriminatedUnion('op', [
  session.extend({ op: z.literal('inspect') }),
  session.extend({ op: z.literal('gitInfo') }),
  file.extend({ op: z.literal('directory') }),
  file.extend({ op: z.literal('readFile'), comparison: z.boolean() }),
  file.extend({ op: z.literal('previewFile') }),
  file.extend({
    op: z.literal('saveFile'),
    content: z.string().max(524288),
    revision: z.string().regex(/^[a-f0-9]{64}$/)
  }),
  z.object({ op: z.literal('list') }),
  z.object({ op: z.literal('disconnectGit'), provider: gitProvider, revision: z.string().uuid() }),
  z.object({ op: z.literal('authorize'), profile: subscription }),
  z.object({ op: z.literal('authorization'), id: z.string().uuid() }),
  z.object({ op: z.literal('cancelAuthorization'), id: z.string().uuid() }),
  z.object({
    op: z.literal('useProvider'),
    id: z.string().min(1),
    session: z.string().uuid().optional()
  }),
  z.object({
    op: z.literal('create'),
    project: projectName,
    clientId: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(200).optional()
  }),
  z.object({
    op: z.literal('deleteProject'),
    project: projectName,
    ids: z.string().uuid().array().max(10000),
    generation: z.string().min(1),
    confirm: z.literal(true)
  }),
  z.object({ op: z.literal('models'), id: z.string().min(1), refresh: z.boolean().optional() }),
  session.extend({
    op: z.literal('setConfig'),
    patch: z.union([selection.strict(), inference.partial().strict()])
  }),
  session.extend({ op: z.literal('cancelTool'), callId: z.string().min(1) }),
  session.extend({ op: z.literal('compact') }),
  session.extend({ op: z.literal('fork'), title: z.string().trim().min(1).max(200) }),
  session.extend({
    op: z.literal('moveQueued'),
    id: z.string().uuid(),
    direction: z.enum(['up', 'down'])
  }),
  session.extend({
    op: z.literal('editQueued'),
    id: z.string().uuid(),
    text: z.string().max(100000),
    images: images.optional()
  }),
  session.extend({ op: z.literal('cancelSubagent'), subChatId: z.string().uuid() }),
  z.object({
    op: z.literal('deleteSessions'),
    project: projectName,
    ids: z.array(z.string().uuid()).min(1).max(10000)
  }),
  session.extend({ op: z.literal('rename'), title: z.string().trim().min(1).max(200) }),
  session.extend({ op: z.literal('removeQueued'), id: z.string().uuid() }),
  session.extend({ op: z.literal('read'), historyKey: z.string().optional() }),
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
  z.object({
    op: z.literal('signInProvider'),
    profile: subscription,
    reconnect: z.string().min(1).optional()
  }),
  z.object({
    op: z.literal('signInGit'),
    provider: gitProvider,
    organization: gitOrganization.optional(),
    revision: z.string().uuid().optional(),
    method: z.discriminatedUnion('type', [
      z.object({ type: z.literal('device'), clientId: publicClientId.optional() }),
      z.object({
        type: z.literal('token'),
        token: z.string().trim().min(1).max(8192).regex(/^\S+$/)
      })
    ])
  }),
  z.object({
    op: z.literal('signInStatus'),
    id: z.string().uuid(),
    cancel: z.boolean().optional()
  }),
  session.extend({ op: z.literal('publishPR'), title: z.string().trim().min(1).max(200) }),
  z.object({ op: z.literal('setup'), choices: setup }),
  z.object({ op: z.literal('upload'), project: projectName.optional() })
])
export type HostAction = z.infer<typeof clientAction>
export const replySchema = z.object({
  desktopSignIn: z.boolean().optional(),
  gitAccounts: gitAccount.array().optional(),
  gitOAuth: gitProvider.array().optional(),
  profiles: setupProfile.array().optional(),
  added: z.number().optional(),
  unlinked: z.number().optional(),
  gitTransfer: z.boolean().optional(),
  generation: z
    .string()
    .regex(/^\d+:\d+:\d+$/)
    .optional(),
  git: z.object({ branch: z.string().nullable(), hasOrigin: z.boolean() }).optional(),
  commitExport: z.unknown().optional(),
  published: z.string().url().optional(),
  pushedBranch: z.string().optional(),
  cwd: z.string().optional(),
  inspection: z
    .object({
      roots: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          branch: z.string().nullable(),
          isRepo: z.boolean(),
          unavailable: z.boolean(),
          partial: z.boolean(),
          changes: z.array(
            z.object({
              path: z.string(),
              status: z.enum(['added', 'modified', 'deleted', 'conflict']),
              additions: count,
              deletions: count
            })
          )
        })
      )
    })
    .optional(),
  directory: z
    .union([
      inspectionFailure,
      z.object({
        ok: z.literal(true),
        entries: z.array(
          z.object({
            name: z.string(),
            path: z.string(),
            kind: z.enum(['directory', 'file', 'link'])
          })
        ),
        partial: z.boolean()
      })
    ])
    .optional(),
  file: z
    .union([
      inspectionFailure,
      z.object({
        ok: z.literal(true),
        before: z.string(),
        after: z.string(),
        revision: z.string().optional()
      })
    ])
    .optional(),
  saved: z
    .union([
      inspectionFailure,
      z.object({ ok: z.literal(false), reason: z.literal('changed') }),
      z.object({ ok: z.literal(true), revision: z.string() })
    ])
    .optional(),
  preview: z
    .union([
      inspectionFailure,
      z.object({
        ok: z.literal(true),
        bytes: z
          .string()
          .max(16 * 1024 * 1024)
          .base64(),
        size: z.number()
      })
    ])
    .optional(),
  generations: z.record(z.string(), z.string()).optional(),
  historyKey: z.string().optional(),
  liveParts: parts.optional(),
  activityAge: z.number().optional(),
  config: config.optional(),
  tokens: z
    .object({
      messagesTokens: z.number(),
      toolTokens: z.number(),
      otherTokens: z.number(),
      systemTokens: z.number(),
      toolDefsTokens: z.number()
    })
    .optional(),
  catalog: z
    .object({
      models: modelInfo.array(),
      error: z.enum(['authentication', 'unavailable']).optional()
    })
    .optional(),
  ticket: z.string().uuid().optional(),
  projects: projectName.array().optional(),
  uploadIssue: uploadIssue.optional(),
  queueIds: z.string().array().optional(),
  queued: z
    .array(
      z.object({
        id: z.string().uuid(),
        content: z.string(),
        createdAt: z.number(),
        images: z
          .array(
            z.object({ dataUrl: imageData, mediaType: z.string(), name: z.string().optional() })
          )
          .optional(),
        waitReason: z.enum(['busy', 'blocked', 'paused', 'delayed']).optional()
      })
    )
    .optional(),
  info: z
    .object({
      description: z.string().nullable(),
      tasks: z.array(
        z.object({ title: z.string(), status: z.enum(['pending', 'in_progress', 'completed']) })
      )
    })
    .optional(),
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
        branch: z.string().nullish(),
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
        parts: parts.optional(),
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
