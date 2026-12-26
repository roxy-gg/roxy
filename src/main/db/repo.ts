import { randomUUID } from 'node:crypto'
import { normalizeVoice, type VoiceSettings } from '../../shared/voice'
import { resolveSeed } from '../../shared/providers'
import { isCliProxyProvider } from '../../shared/cliproxy'
import { providerAccountName } from './migrations'
import { normalizeServerConfig, type McpServerConfig, type McpServerRecord } from '../../shared/mcp'
import { DEFAULT_BRANCH_PREFIX, normalizeBranchPrefix } from '../../shared/branch'
import { DEFAULT_LANGUAGE, normalizeLanguage } from '../../shared/i18n'
import type { Language } from '../../shared/i18n'
import { DEFAULT_MOTION, normalizeMotion, type MotionPreference } from '../../shared/motion'
import { isVisibleQueueItem } from '../../shared/queue'
import { normalizeMessageParts } from '../../shared/parts'
import { sessionBusy } from '../services/turn-state'
import type {
  AddMessageInput,
  AppSettings,
  Chat,
  ConnectedProvider,
  ConnectProviderInput,
  IntegrationConnection,
  Message,
  MessagePart,
  MessageRole,
  ProviderAuth,
  ProviderWire,
  QueueImage,
  QueueItem,
  ReasoningEffort,
  SessionKind,
  SessionStatus,
  SessionTask,
  TokenUsage,
  UsageRecord,
  WorktreeIntent
} from '../../shared/types'
import { parseRepoLinks, serializeRepoLinks, type RepoLink } from '../../shared/repos'
import type { CreateChatInput } from '../../shared/api'
import {
  parseReasoningEffort,
  seedSessionConfig,
  type SessionConfigPatch
} from '../../shared/session-config'
import { localDay } from '../../shared/cost'
import { getDb } from './database'
import { decryptSecret, encryptSecret } from '../services/secure'

// ---- Row shapes --------------------------------------------------------------

interface ProviderRow {
  id: string
  seed_id: string
  account_number: number
  identity: string | null
  proxy_auth_file: string | null
  proxy_prefix: string | null
  name: string
  wire: string
  auth: string
  base_url: string | null
  default_model: string | null
  enabled: number
  sort_order: number
  created_at: number
  has_credential: number
}

interface ChatRow {
  id: string
  title: string
  kind: string
  provider_id: string | null
  model: string | null
  agent_id: string | null
  reasoning_effort: string | null
  context_limit: number | null
  workspace_path: string | null
  worktree_path: string | null
  worktree_pending: string | null
  repos: string | null
  branch: string | null
  dev_port: number | null
  parent_id: string | null
  context_summary: string | null
  context_summary_at: number | null
  description: string | null
  tasks: string | null
  sort_order: number
  created_at: number
  updated_at: number
}

interface MessageRow {
  id: string
  chat_id: string
  role: string
  content: string
  parts: string | null
  created_at: number
  bot_id: string | null
  bot_username: string | null
}

interface IntegrationRow {
  id: string
  enabled: number
  config: string
  created_at: number
}

// ---- Settings ----------------------------------------------------------------

export function getSettings(): AppSettings {
  const rows = getDb().prepare('SELECT key, value FROM settings').all() as {
    key: string
    value: string
  }[]
  const map = new Map(rows.map((r) => [r.key, r.value]))
  return {
    onboardingCompleted: map.get('onboarding_completed') === '1',
    activeProviderId: map.get('active_provider_id') ?? null,
    activeModel: map.get('active_model') ?? null,
    activeAgentId: map.get('active_agent_id') ?? null,
    reasoningEffort: parseReasoningEffort(map.get('reasoning_effort')) ?? 'high',
    contextLimit: map.get('context_limit') ? Number(map.get('context_limit')) : null,
    // Defaults ON, so the absence of a row means enabled. Written only when
    // someone turns it OFF ('0'), which keeps existing installs opted in
    // without a migration.
    autoWorkstream: map.get('auto_workstream') !== '0',
    freshWorkstream: map.get('fresh_workstream') === '1',
    worktreeSetupCommand: map.get('worktree_setup_command') ?? '',
    // `?? DEFAULT` and not `|| DEFAULT`: an EMPTY string is a deliberate
    // "no prefix", and must survive a round trip through settings.
    branchPrefix: map.get('branch_prefix') ?? DEFAULT_BRANCH_PREFIX,
    worktreeRoot: map.get('worktree_root') ?? null,
    // Normalised on the way OUT as well as in: a row written by an older build
    // (or a language later dropped from the app) must degrade to English rather
    // than leave the UI rendering raw keys.
    language: normalizeLanguage(map.get('language')),
    motion: normalizeMotion(map.get('motion')),
    activeThemeId: map.get('active_theme_id') ?? null,
    // Both categories default on; explicit opt-outs remain independent.
    notifyOnComplete: map.get('notify_on_complete') !== '0',
    notifyBotsOnComplete: map.get('notify_bots_on_complete') !== '0',
    botNotificationIcon: map.get('bot_notification_icon') !== '0',
    narreteEnabled: map.get('narrete_enabled') === '1'
  }
}

function setSetting(key: string, value: string | null): void {
  const db = getDb()
  if (value === null) {
    db.prepare('DELETE FROM settings WHERE key = ?').run(key)
    return
  }
  db.prepare(
    `INSERT INTO settings(key, value) VALUES(?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value)
}

export function getVoiceSettings(): VoiceSettings {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get('voice') as
    | { value: string }
    | undefined
  try {
    return normalizeVoice(row ? JSON.parse(row.value) : null)
  } catch {
    return normalizeVoice(null)
  }
}

export function setVoiceSettings(settings: VoiceSettings): void {
  setSetting('voice', JSON.stringify(normalizeVoice(settings)))
}

// ---- Forge host overrides ----------------------------------------------
// Which software an UNRECOGNISED git host runs (`git.mycorp.com` -> gitlab).
// Only consulted when auto-detection fails, so a stale or mistaken answer can
// never mis-route a well-known host.
//
// Stored as one JSON blob in `settings` rather than its own table: it's a
// handful of string pairs, it has no relations, and it therefore needs no
// migration - which matters because migrations here are append-only forever.
// A dedicated table would be the right call the moment this grows per-host
// settings beyond `kind`.

const FORGE_HOSTS_KEY = 'forge_host_kinds'

export function getForgeHostKinds(): Record<string, string> {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(FORGE_HOSTS_KEY) as
    | { value: string }
    | undefined
  if (!row?.value) return {}
  try {
    const parsed: unknown = JSON.parse(row.value)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') out[k.toLowerCase()] = v
    }
    return out
  } catch {
    // Corrupt JSON degrades to "nothing is overridden", which just means the
    // user is asked again - never a crash on startup.
    return {}
  }
}

/** Record (or clear, with null) which software a host runs. */
export function setForgeHostKind(host: string, kind: string | null): void {
  const map = getForgeHostKinds()
  const key = host.toLowerCase()
  if (kind === null) delete map[key]
  else map[key] = kind
  setSetting(FORGE_HOSTS_KEY, Object.keys(map).length ? JSON.stringify(map) : null)
}
export function setActiveProvider(providerId: string, model: string | null): AppSettings {
  setSetting('active_provider_id', providerId)
  setSetting('active_model', model)
  return getSettings()
}

/**
 * Remember the last-used primary agent (mode), so the NEXT new session opens in
 * it. The open session keeps its own `agent_id`; this is only the template.
 */
export function setActiveAgent(agentId: string): AppSettings {
  setSetting('active_agent_id', agentId)
  return getSettings()
}

export function setReasoningEffort(level: ReasoningEffort): AppSettings {
  setSetting('reasoning_effort', level)
  return getSettings()
}

export function setContextLimit(limit: number | null): AppSettings {
  setSetting('context_limit', limit === null ? null : String(limit))
  return getSettings()
}

export function setBranchPrefix(prefix: string): AppSettings {
  // Store even the empty string, so "no prefix" is distinguishable from unset.
  setSetting('branch_prefix', normalizeBranchPrefix(prefix))
  return getSettings()
}

export function setWorktreeSetupCommand(command: string): AppSettings {
  if (typeof command !== 'string') throw new Error('Expected a worktree setup command string.')
  setSetting('worktree_setup_command', command.trim() || null)
  return getSettings()
}

/** The caller validates and canonicalizes custom paths before persisting them. */
export function setWorktreeRoot(dir: string | null): AppSettings {
  setSetting('worktree_root', dir)
  return getSettings()
}

export function setLanguage(language: Language): AppSettings {
  const lang = normalizeLanguage(language)
  // English is the default, so it clears the row instead of writing one - the
  // absence of a row and an explicit 'en' must not drift apart.
  setSetting('language', lang === DEFAULT_LANGUAGE ? null : lang)
  return getSettings()
}

export function setActiveThemeId(id: string | null): AppSettings {
  setSetting('active_theme_id', id)
  return getSettings()
}

export function setMotion(value: MotionPreference): AppSettings {
  const motion = normalizeMotion(value)
  setSetting('motion', motion === DEFAULT_MOTION ? null : motion)
  return getSettings()
}

export function setAutoWorkstream(enabled: boolean): AppSettings {
  // Store only the OFF state; see getSettings for why.
  setSetting('auto_workstream', enabled ? null : '0')
  return getSettings()
}

export function setFreshWorkstream(enabled: boolean): AppSettings {
  setSetting('fresh_workstream', enabled ? '1' : null)
  return getSettings()
}

export function setNotifyOnComplete(enabled: boolean): AppSettings {
  setSetting('notify_on_complete', enabled === true ? '1' : '0')
  return getSettings()
}

export function setNotifyBotsOnComplete(enabled: boolean): AppSettings {
  setSetting('notify_bots_on_complete', enabled === true ? '1' : '0')
  return getSettings()
}

export function setBotNotificationIcon(enabled: boolean): AppSettings {
  setSetting('bot_notification_icon', enabled === true ? '1' : '0')
  return getSettings()
}

export function setNarreteEnabled(enabled: boolean): AppSettings {
  setSetting('narrete_enabled', enabled === true ? '1' : null)
  return getSettings()
}

export function completeOnboarding(): AppSettings {
  setSetting('onboarding_completed', '1')
  return getSettings()
}

/** Factory reset — wipe all user data (providers, sessions, loops, settings). */
export function resetAll(): void {
  const db = getDb()
  const tx = db.transaction(() => {
    db.exec(
      `DELETE FROM loops;
       DELETE FROM messages;
       DELETE FROM chats;
       DELETE FROM recent_models;
       DELETE FROM pinned_models;
       DELETE FROM hidden_models;
       DELETE FROM credentials;
       DELETE FROM providers;
       DELETE FROM provider_account_counters;
       DELETE FROM integrations;
       DELETE FROM mcp_servers;
       DELETE FROM activity;
       DELETE FROM settings;`
    )
  })
  tx()
}

// ---- Providers ---------------------------------------------------------------

function rowToProvider(row: ProviderRow): ConnectedProvider {
  return {
    id: row.id,
    seedId: row.seed_id,
    accountNumber: row.account_number,
    identity: row.identity ?? undefined,
    proxyAuthFile: row.proxy_auth_file ?? undefined,
    proxyPrefix: row.proxy_prefix ?? undefined,
    name: row.name,
    wire: row.wire as ProviderWire,
    auth: row.auth as ProviderAuth,
    baseURL: row.base_url ?? undefined,
    defaultModel: row.default_model ?? undefined,
    hasCredential: row.has_credential > 0,
    enabled: row.enabled > 0,
    sortOrder: row.sort_order,
    createdAt: row.created_at
  }
}

const PROVIDER_SELECT = `
  SELECT p.*,
    (SELECT COUNT(*) FROM credentials c WHERE c.provider_id = p.id) AS has_credential
  FROM providers p
`

export function listConnectedProviders(): ConnectedProvider[] {
  const rows = getDb()
    .prepare(`${PROVIDER_SELECT} ORDER BY p.sort_order DESC, p.created_at ASC`)
    .all() as ProviderRow[]
  return rows.map(rowToProvider)
}

/** Reorder connected providers to match `orderedIds` (front = top of Settings/model picker). */
export function reorderProviders(orderedIds: string[]): void {
  const db = getDb()
  const rows = db.prepare('SELECT id FROM providers').all() as { id: string }[]
  if (rows.length < 2) return
  const valid = new Set(rows.map((r) => r.id))
  const ids = orderedIds.filter((id) => valid.has(id))
  if (ids.length !== rows.length) return
  const base = Date.now()
  const update = db.prepare('UPDATE providers SET sort_order = ? WHERE id = ?')
  db.transaction(() => ids.forEach((id, i) => update.run(base - i, id)))()
}

function getProvider(id: string): ConnectedProvider | undefined {
  const row = getDb().prepare(`${PROVIDER_SELECT} WHERE p.id = ?`).get(id) as
    | ProviderRow
    | undefined
  return row ? rowToProvider(row) : undefined
}

export function connectProvider(input: ConnectProviderInput): ConnectedProvider {
  const db = getDb()
  const id = db
    .transaction(() => {
      const id = saveProviderConnection(input)
      const key = input.apiKey?.trim()
      if (key) {
        saveProviderSecret(id, 'key', key)
      }
      return id
    })
    .immediate()
  db.pragma('wal_checkpoint(TRUNCATE)')
  return getProvider(id)!
}

/** Catalog/test callers can still pass seed ids; never resolve to another account. */
export function getProviderSeedId(id: string): string {
  const row = getDb().prepare('SELECT seed_id FROM providers WHERE id = ?').get(id) as
    | { seed_id: string }
    | undefined
  return row?.seed_id ?? id
}

export function renameProvider(id: string, name: string): ConnectedProvider {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) {
    throw new Error('Provider name must contain between 1 and 100 characters.')
  }
  const result = getDb().prepare('UPDATE providers SET name = ? WHERE id = ?').run(name.trim(), id)
  if (!result.changes) throw new Error('Provider connection not found.')
  return getProvider(id)!
}

/** Must run inside the caller's transaction so allocation and insertion are atomic. */
function saveProviderConnection(input: ConnectProviderInput): string {
  const db = getDb()
  const seed = resolveSeed(input.id)
  const existing = input.connectionId === undefined ? undefined : getProvider(input.connectionId)
  if (input.connectionId !== undefined && (!existing || existing.seedId !== seed.id)) {
    throw new Error('Provider connection not found or belongs to a different provider.')
  }
  const baseURL =
    input.baseURL === undefined && existing
      ? (existing.baseURL ?? null)
      : input.baseURL?.trim() || seed.baseURL || null
  const defaultModel =
    input.defaultModel === undefined && existing
      ? (existing.defaultModel ?? null)
      : input.defaultModel?.trim() || null
  if (existing) {
    db.prepare(
      'UPDATE providers SET base_url = ?, default_model = ?, enabled = 1 WHERE id = ?'
    ).run(baseURL, defaultModel, existing.id)
    return existing.id
  }
  const counter = db
    .prepare(
      `
    INSERT INTO provider_account_counters(seed_id, last_number) VALUES(?, 1)
    ON CONFLICT(seed_id) DO UPDATE SET last_number = last_number + 1
    RETURNING last_number
  `
    )
    .get(seed.id) as { last_number: number }
  const id = randomUUID()
  const now = Date.now()
  db.prepare(
    `
    INSERT INTO providers(id, seed_id, account_number, name, wire, auth, base_url,
      default_model, enabled, sort_order, created_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `
  ).run(
    id,
    seed.id,
    counter.last_number,
    providerAccountName(seed.id, counter.last_number),
    seed.wire,
    seed.auth,
    baseURL,
    defaultModel,
    -now,
    now
  )
  return id
}

function saveProviderSecret(id: string, type: 'key' | 'oauth', secret: string): void {
  const { data, encrypted } = encryptSecret(secret)
  getDb()
    .prepare(
      `
    INSERT INTO credentials(provider_id, type, data, encrypted, created_at) VALUES(?, ?, ?, ?, ?)
    ON CONFLICT(provider_id) DO UPDATE SET
      type = excluded.type, data = excluded.data, encrypted = excluded.encrypted
  `
    )
    .run(id, type, data, encrypted ? 1 : 0, Date.now())
}

export function disconnectProvider(id: string): void {
  getDb().prepare('DELETE FROM providers WHERE id = ?').run(id)
}

/** Track a model pick so it shows in the Latest section (per provider, last 5 distinct). */
export function recordRecentModel(providerId: string, model: string): void {
  const db = getDb()
  const now = Date.now()
  const existing = db
    .prepare('SELECT id FROM recent_models WHERE provider_id = ? AND model = ?')
    .get(providerId, model) as { id: number } | undefined
  if (existing) {
    db.prepare('UPDATE recent_models SET used_at = ? WHERE id = ?').run(now, existing.id)
  } else {
    db.prepare('INSERT INTO recent_models(provider_id, model, used_at) VALUES(?, ?, ?)').run(
      providerId,
      model,
      now
    )
  }
  db.prepare(
    `DELETE FROM recent_models WHERE id NOT IN (
       SELECT id FROM recent_models WHERE provider_id = ? ORDER BY used_at DESC LIMIT 5
     ) AND provider_id = ?`
  ).run(providerId, providerId)
}

export function listRecentModels(providerId: string): { model: string; usedAt: number }[] {
  const rows = getDb()
    .prepare(
      'SELECT model, used_at FROM recent_models WHERE provider_id = ? ORDER BY used_at DESC LIMIT 5'
    )
    .all(providerId) as { model: string; used_at: number }[]
  return rows.map((r) => ({ model: r.model, usedAt: r.used_at }))
}

/**
 * Hide/unhide a model in the picker. Display-only: a session already on the
 * model keeps running it, since removing it from a menu must not reroute work.
 */
export function setModelHidden(providerId: string, model: string, hidden: boolean): void {
  const db = getDb()
  if (hidden) {
    db.prepare(
      'INSERT OR IGNORE INTO hidden_models(provider_id, model, hidden_at) VALUES(?, ?, ?)'
    ).run(providerId, model, Date.now())
  } else {
    db.prepare('DELETE FROM hidden_models WHERE provider_id = ? AND model = ?').run(
      providerId,
      model
    )
  }
}

/** Replace one provider's hidden set in a single transaction (bulk hide/show). */
export function setProviderHiddenModels(providerId: string, models: string[]): void {
  const db = getDb()
  const now = Date.now()
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM hidden_models WHERE provider_id = ?').run(providerId)
    const insert = db.prepare(
      'INSERT OR IGNORE INTO hidden_models(provider_id, model, hidden_at) VALUES(?, ?, ?)'
    )
    for (const model of models) {
      insert.run(providerId, model, now)
    }
  })
  tx()
}

/** Every hidden model across every provider. */
export function listHiddenModels(): { providerId: string; model: string }[] {
  const rows = getDb().prepare('SELECT provider_id, model FROM hidden_models').all() as {
    provider_id: string
    model: string
  }[]
  return rows.map((r) => ({ providerId: r.provider_id, model: r.model }))
}

/** Read + decrypt a provider's stored credential payload. */
function getProviderSecret(providerId: string): string | null {
  const row = getDb()
    .prepare('SELECT data, encrypted FROM credentials WHERE provider_id = ?')
    .get(providerId) as { data: string; encrypted: number } | undefined
  if (!row) return null
  try {
    return decryptSecret({ data: row.data, encrypted: row.encrypted > 0 })
  } catch {
    if (getProviderSeedId(providerId) === 'github-copilot') {
      throw new Error(
        'Cannot unlock the saved GitHub Copilot credential. Check your OS keychain and restart Roxy.'
      )
    }
    return null
  }
}

export interface CopilotCredential {
  /** Identifies a login across token rotations; a reconnect gets a new id. */
  sessionId?: string
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  refreshTokenExpiresAt?: number
}

/** Older installs stored only the GitHub access token, not a JSON credential. */
export function getCopilotCredential(connectionId = 'github-copilot'): CopilotCredential | null {
  if (getProviderSeedId(connectionId) !== 'github-copilot') return null
  const raw = getProviderSecret(connectionId)
  if (!raw) return null
  if (!raw.startsWith('{')) return { accessToken: raw }
  try {
    const credential = JSON.parse(raw) as CopilotCredential
    if (
      typeof credential.accessToken === 'string' &&
      credential.accessToken &&
      (credential.sessionId === undefined || typeof credential.sessionId === 'string') &&
      (credential.refreshToken === undefined || typeof credential.refreshToken === 'string') &&
      (credential.expiresAt === undefined || Number.isFinite(credential.expiresAt)) &&
      (credential.refreshTokenExpiresAt === undefined ||
        Number.isFinite(credential.refreshTokenExpiresAt))
    ) {
      return credential
    }
  } catch {
    // JSON syntax errors can quote the input, which contains secrets.
  }
  throw new Error('The saved GitHub Copilot credential is invalid. Reconnect it in Settings.')
}

/** Model catalogs belong to a login, not to its rotating access token. */
export function getCopilotSessionKey(connectionId = 'github-copilot'): string | null {
  const credential = getCopilotCredential(connectionId)
  return credential ? (credential.sessionId ?? credential.accessToken) : null
}

/** Read a provider's access token, keeping OAuth refresh secrets in the main process. */
export function getProviderToken(providerId: string): string | null {
  return getProviderSeedId(providerId) === 'github-copilot'
    ? (getCopilotCredential(providerId)?.accessToken ?? null)
    : getProviderSecret(providerId)
}

/** Rotate without reconnecting a removed account or overwriting a newer login. */
export function updateCopilotCredential(
  previous: CopilotCredential,
  credential: CopilotCredential,
  connectionId = 'github-copilot'
): boolean {
  const db = getDb()
  return db
    .transaction(() => {
      if (JSON.stringify(getCopilotCredential(connectionId)) !== JSON.stringify(previous))
        return false
      const { data, encrypted } = encryptSecret(JSON.stringify(credential))
      return (
        db
          .prepare('UPDATE credentials SET data = ?, encrypted = ? WHERE provider_id = ?')
          .run(data, encrypted ? 1 : 0, connectionId).changes === 1
      )
    })
    .immediate()
}

/** Persist the complete GitHub OAuth credential using the OS secret storage. */
export function storeCopilotCredential(
  credential: CopilotCredential,
  connectionId?: string,
  identity?: string
): ConnectedProvider {
  const db = getDb()
  const id = db
    .transaction(() => {
      const login = identity?.trim() || undefined
      if (login) {
        // GitHub's numeric user id is stable even when its display login changes.
        const accountId = login.split(':')[0].toLowerCase()
        const existing = connectionId ? getProvider(connectionId) : undefined
        if (existing?.identity && existing.identity.split(':')[0].toLowerCase() !== accountId) {
          throw new Error('This is a different GitHub account. Use Add account instead.')
        }
        const duplicate = listConnectedProviders().find(
          (p) =>
            p.seedId === 'github-copilot' &&
            p.id !== connectionId &&
            p.identity?.split(':')[0].toLowerCase() === accountId
        )
        if (duplicate) throw new Error('This GitHub account is already connected.')
      }
      const id = saveProviderConnection({ id: 'github-copilot', connectionId })
      if (login) db.prepare('UPDATE providers SET identity = ? WHERE id = ?').run(login, id)
      saveProviderSecret(id, 'oauth', JSON.stringify({ ...credential, sessionId: randomUUID() }))
      return id
    })
    .immediate()
  db.pragma('wal_checkpoint(TRUNCATE)')
  return getProvider(id)!
}

/**
 * Register the Codex-subscription provider, pointed at the local CLIProxyAPI
 * sidecar.
 *
 * Two things make this different from `connectProvider`. First, the base URL is
 * a loopback address whose port is chosen at start time, so it is written on
 * every start rather than once at connect time. Second, the stored credential is
 * only the LOCAL key Roxy generated for its own sidecar - the actual ChatGPT
 * OAuth tokens live in the sidecar's auth-dir and never enter this table.
 */
export function storeCliProxyProvider(
  seedId: string,
  baseURL: string,
  localKey: string,
  account?: { connectionId?: string } & (
    | { file: string; email?: string; prefix: string }
    | { proxyAuthFile: string; identity?: string; proxyPrefix: string }
  )
): ConnectedProvider {
  if (!isCliProxyProvider(seedId)) throw new Error('Not a subscription provider.')
  const db = getDb()
  const id = db
    .transaction(() => {
      const file = account && ('file' in account ? account.file : account.proxyAuthFile)
      const prefix = account && ('prefix' in account ? account.prefix : account.proxyPrefix)
      const identity = account && ('file' in account ? account.email : account.identity)
      if (account && (!file?.trim() || !prefix?.trim())) {
        throw new Error('Subscription account requires a credential file and routing prefix.')
      }
      const bound = file
        ? (db.prepare('SELECT id, seed_id FROM providers WHERE proxy_auth_file = ?').get(file) as
            | { id: string; seed_id: string }
            | undefined)
        : undefined
      if (
        bound &&
        (bound.seed_id !== seedId || (account?.connectionId && bound.id !== account.connectionId))
      ) {
        throw new Error('This subscription account is already connected.')
      }
      const id = saveProviderConnection({
        id: seedId,
        baseURL,
        connectionId: account?.connectionId ?? bound?.id
      })
      if (account)
        db.prepare(
          `UPDATE providers SET proxy_auth_file = ?, proxy_prefix = ?,
      identity = ? WHERE id = ?`
        ).run(file, prefix, identity?.trim() || null, id)
      saveProviderSecret(id, 'key', localKey)
      return id
    })
    .immediate()
  db.pragma('wal_checkpoint(TRUNCATE)')
  return getProvider(id)!
}

/**
 * Repoint a connected provider at a new base URL. The sidecar picks a fresh port
 * on every start, so the stored URL would otherwise go stale the moment the app
 * restarts and something else holds the old port.
 */
export function setProviderBaseUrl(providerId: string, baseURL: string): void {
  getDb().prepare('UPDATE providers SET base_url = ? WHERE id = ?').run(baseURL, providerId)
}

// ---- Chats -------------------------------------------------------------------

/** Parse the tasks JSON column into a checklist, tolerating malformed data. */
function parseTasks(raw: string | null): SessionTask[] {
  if (!raw) return []
  try {
    const arr: unknown = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr
      .filter((t): t is SessionTask => !!t && typeof (t as SessionTask).title === 'string')
      .map((t) => ({
        title: t.title,
        status: t.status === 'in_progress' || t.status === 'completed' ? t.status : 'pending'
      }))
  } catch {
    return []
  }
}

function rowToChat(row: ChatRow): Chat {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind as SessionKind,
    providerId: row.provider_id,
    model: row.model,
    agentId: row.agent_id,
    reasoningEffort: parseReasoningEffort(row.reasoning_effort),
    contextLimit: row.context_limit,
    workspacePath: row.workspace_path,
    worktreePath: row.worktree_path,
    repos: repoLinksOrNull(row.repos),
    worktreePending: parseWorktreeIntent(row.worktree_pending),
    branch: row.branch,
    devPort: row.dev_port,
    parentId: row.parent_id,
    contextSummary: row.context_summary,
    contextSummaryAt: row.context_summary_at,
    description: row.description,
    tasks: parseTasks(row.tasks),
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function listChats(): Chat[] {
  const rows = getDb()
    .prepare('SELECT * FROM chats ORDER BY sort_order DESC, updated_at DESC')
    .all() as ChatRow[]
  return rows.map(rowToChat)
}

export function getChat(id: string): Chat | undefined {
  const row = getDb().prepare('SELECT * FROM chats WHERE id = ?').get(id) as ChatRow | undefined
  return row ? rowToChat(row) : undefined
}

/**
 * The PROJECT folder a chat belongs to (null for loops / unset sessions).
 *
 * This is the folder the user opened — it is NOT necessarily where the agent
 * runs. A session with a worktree runs somewhere else entirely. Use this for
 * project grouping/pruning; use `services/workspace.ts` `sessionCwd()` for
 * anything that touches the filesystem.
 */
export function getChatWorkspace(chatId: string): string | null {
  const row = getDb().prepare('SELECT workspace_path FROM chats WHERE id = ?').get(chatId) as
    | { workspace_path: string | null }
    | undefined
  return row?.workspace_path ?? null
}

/**
 * Decode `chats.repos` to the shape `Chat` wants.
 *
 * Empty collapses to null rather than `[]`, so "single-repo" has exactly ONE
 * spelling on the way out. Two spellings would mean every `isMultiRepo` check
 * has a second thing to get wrong.
 */
function repoLinksOrNull(json: string | null): RepoLink[] | null {
  const links = parseRepoLinks(json)
  return links.length ? links : null
}

/** Decode the parked worktree intent, tolerating anything malformed. */
function parseWorktreeIntent(json: string | null): WorktreeIntent | null {
  if (!json) return null
  try {
    const v = JSON.parse(json) as WorktreeIntent
    if (!v || (v.mode !== 'new' && v.mode !== 'fromBranch' && v.mode !== 'attach')) return null
    // Rebuilt field by field rather than returned as-is, so a hand-edited or
    // future-version row can't smuggle an unexpected shape onto the turn path.
    // Every field the intent carries must therefore be listed HERE - one that
    // isn't is silently dropped on the round trip through this column.
    return {
      mode: v.mode,
      branch: typeof v.branch === 'string' ? v.branch : undefined,
      baseRef: typeof v.baseRef === 'string' ? v.baseRef : undefined
    }
  } catch {
    return null
  }
}

/**
 * Park (or clear) a session's requested worktree, to be materialized on its
 * first turn. Pass null to clear — done both on success and on failure, so a
 * broken intent is never retried forever.
 */
export function setChatWorktreePending(chatId: string, intent: WorktreeIntent | null): void {
  getDb()
    .prepare('UPDATE chats SET worktree_pending = ? WHERE id = ?')
    .run(intent ? JSON.stringify(intent) : null, chatId)
}

/**
 * Dev ports already claimed by a session. Includes sessions whose server isn't
 * running right now — the port stays reserved so a restart gets the same URL.
 */
export function listDevPorts(): number[] {
  const rows = getDb()
    .prepare('SELECT DISTINCT dev_port FROM chats WHERE dev_port IS NOT NULL')
    .all() as { dev_port: number }[]
  return rows.map((r) => r.dev_port)
}

/**
 * Every worktree path a session currently claims, for prune bookkeeping.
 *
 * CRITICAL: this returns composite CHILDREN as well as the paths stored in
 * `worktree_path`. `git worktree list` reports the real per-repo checkouts
 * (`<composite>/backend`), never the composite root — so a version of this that
 * returned only the roots would make every live multi-repo worktree look
 * unclaimed, and prune would delete a running session's code.
 *
 * The composite root is included too: it is what `chatsUsingWorktree` matches
 * on, and a caller comparing against either spelling must find it.
 */
export function listWorktreePaths(): string[] {
  const rows = getDb()
    .prepare('SELECT worktree_path, repos FROM chats WHERE worktree_path IS NOT NULL')
    .all() as { worktree_path: string; repos: string | null }[]
  const out = new Set<string>()
  for (const r of rows) {
    out.add(r.worktree_path)
    for (const link of parseRepoLinks(r.repos)) out.add(link.worktreePath)
  }
  return [...out]
}

/** Sessions pointing at a given worktree path (used before removing one). */
export function chatsUsingWorktree(worktreePath: string): Chat[] {
  const rows = getDb()
    .prepare('SELECT * FROM chats WHERE worktree_path = ?')
    .all(worktreePath) as ChatRow[]
  return rows.map(rowToChat)
}

/**
 * Point a session at a git worktree (or clear it by passing nulls).
 *
 * Only fields present in `input` are written, so callers can set the branch
 * after an LLM rename without touching the path. Never call this for a sub
 * chat: subagents always run in their parent's tree (see `sessionCwd`).
 */
export function setChatWorktree(
  chatId: string,
  input: {
    worktreePath?: string | null
    branch?: string | null
    devPort?: number | null
    repos?: RepoLink[] | null
  }
): void {
  const sets: string[] = []
  const values: (string | number | null)[] = []
  if ('worktreePath' in input) {
    sets.push('worktree_path = ?')
    values.push(input.worktreePath ?? null)
  }
  if ('repos' in input) {
    sets.push('repos = ?')
    values.push(serializeRepoLinks(input.repos))
  }
  if ('branch' in input) {
    sets.push('branch = ?')
    values.push(input.branch ?? null)
  }
  if ('devPort' in input) {
    sets.push('dev_port = ?')
    values.push(input.devPort ?? null)
  }
  if (!sets.length) return
  getDb()
    .prepare(`UPDATE chats SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...values, Date.now(), chatId)
}

export function createChat(input: CreateChatInput = {}, id: string = randomUUID()): Chat {
  const now = Date.now()
  // Parked, not acted on: the worktree is created on the first turn so an
  // abandoned session never leaves a directory behind.
  const pending = input.worktree ?? null
  // Stamp the session with the config the user last chose, so a new session
  // picks up where the previous one left off - and then owns that config
  // independently, because it is a COPY: changing the model here later must
  // never reach back into sessions already running on something else. An
  // explicit input (the remote/test callers) wins over the inherited default.
  const seed = seedSessionConfig(getSettings())
  const providerId = input.providerId ?? seed.providerId
  // Model follows its provider: pairing an explicit provider with the seeded
  // model would cross e.g. anthropic with a `gpt-4o` id, which 404s the turn.
  const model = input.model ?? (input.providerId ? null : seed.model)
  getDb()
    .prepare(
      `INSERT INTO chats(id, title, kind, provider_id, model, agent_id, reasoning_effort, context_limit, workspace_path, worktree_pending, parent_id, sort_order, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      input.title?.trim() || 'New chat',
      input.kind ?? 'main',
      providerId,
      model,
      input.kind === 'bot' ? 'build' : seed.agentId,
      seed.reasoningEffort,
      seed.contextLimit,
      input.workspacePath ?? null,
      pending ? JSON.stringify(pending) : null,
      input.parentId ?? null,
      now, // sort_order: seed new sessions at the top of their project
      now,
      now
    )
  // A new main session or loop in a workspace registers that project (appended
  // to the bottom of the project list) the first time we see that folder. Sub-
  // agent sessions group under their parent, so they never register a project.
  if (input.workspacePath && (input.kind ?? 'main') === 'main') ensureProject(input.workspacePath)
  const chat = getChat(id)
  if (!chat) throw new Error('Failed to create chat')
  return chat
}

/**
 * Copy a session — its transcript and everything that shapes the next turn —
 * into a brand-new session, leaving the original untouched.
 *
 * This is for carrying context sideways: you've spent an hour teaching a
 * session about a codebase and now want to take that understanding somewhere
 * else without re-explaining it, and without derailing the work already in
 * flight. So the fork inherits the things the model reads (messages, the
 * compaction summary and its watermark, the inference config) and inherits
 * NOTHING that identifies the original as a running piece of work: no worktree,
 * no branch, no dev port, no queued prompts, no subagent children. Those are
 * resources, not context, and sharing them would make two sessions fight over
 * one checkout.
 *
 * Message rows keep their ORIGINAL `created_at`, and that is what makes the
 * copy faithful rather than merely similar. `messages` is ordered by that
 * column, and `context_summary_at` is a timestamp watermark INTO it (see
 * shared/context.ts): a compacted session's early turns are left out of the
 * window on the promise that the summary covers them. Restamp the messages to
 * now() and every one of them lands on the wrong side of that watermark - the
 * fork would open looking complete and silently reason from nothing. Ids are
 * fresh, of course; two chats must never share one.
 *
 * `tasks` is deliberately NOT copied - it's a live checklist owned by the run
 * in flight, and a fork opening with someone else's half-ticked plan states
 * something untrue about itself. The one-line `description` does travel: it
 * describes the subject matter, which is exactly what the fork inherits.
 *
 * A `sub` session forks into a normal `main` one: its transcript is the useful
 * part, its subordinate status is not.
 */
export function forkChat(sourceId: string, input: { title?: string } = {}): Chat {
  const db = getDb()
  const source = getChat(sourceId)
  if (!source) throw new Error('Chat not found')

  // A subagent's `workspace_path` is its runtime cwd, which for a session with a
  // worktree is the WORKTREE - not a project folder. Registering that as a
  // project would put a checkout dir in the sidebar, so resolve the owning
  // session's project instead.
  const workspacePath =
    source.kind === 'sub'
      ? (getChatWorkspace(rootSessionId(sourceId)) ?? source.workspacePath)
      : source.workspacePath

  const id = randomUUID()
  const now = Date.now()
  const title = input.title?.trim() || `${source.title} (fork)`
  const messages = db
    .prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at, rowid')
    .all(sourceId) as MessageRow[]

  const insertMessage = db.prepare(
    'INSERT INTO messages(id, chat_id, role, content, parts, created_at, bot_id, bot_username) VALUES(?, ?, ?, ?, ?, ?, ?, ?)'
  )
  db.transaction(() => {
    db.prepare(
      `INSERT INTO chats(id, title, kind, provider_id, model, agent_id, reasoning_effort, context_limit, workspace_path, parent_id, context_summary, context_summary_at, description, sort_order, created_at, updated_at)
       VALUES(?, ?, 'main', ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      title,
      source.providerId,
      source.model,
      source.agentId,
      source.reasoningEffort,
      source.contextLimit,
      workspacePath,
      source.contextSummary,
      source.contextSummaryAt,
      source.description,
      now, // sort_order: the fork lands at the top of its project, like any new session
      now,
      now
    )
    for (const m of messages) {
      insertMessage.run(
        randomUUID(),
        id,
        m.role,
        m.content,
        m.parts,
        m.created_at,
        m.bot_id,
        m.bot_username
      )
    }
  })()

  if (workspacePath) ensureProject(workspacePath)
  const chat = getChat(id)
  if (!chat) throw new Error('Failed to fork chat')
  return chat
}

export function renameChat(id: string, title: string): void {
  getDb()
    .prepare('UPDATE chats SET title = ?, updated_at = ? WHERE id = ?')
    .run(title.trim() || 'New chat', Date.now(), id)
}

export function removeChat(id: string): void {
  const db = getDb()
  // The PROJECT folder (not sessionCwd): we're deciding whether the project row
  // still has sessions, which is about the folder the user opened.
  const workspace = getChatWorkspace(id)
  // Cascade to any subagent sessions this chat spawned.
  db.prepare('DELETE FROM chats WHERE parent_id = ?').run(id)
  db.prepare('DELETE FROM chats WHERE id = ?').run(id)
  // Drop the project row once its last session/loop is gone so it no longer
  // holds a slot in the order (a folder re-opened later appends at the bottom).
  if (workspace) pruneProjectIfEmpty(workspace)
}

/**
 * Walk `parent_id` up to the top-level session that owns this chat.
 *
 * Subagent chats (kind='sub') are children of a real session, so any
 * resource they create — a background dev server, for one — must be owned by the
 * parent session, not by a child with a separate resource lifecycle.
 * Returns `chatId` unchanged when it has no parent or isn't in the DB (a
 * keyless/test caller), and bails out on a cycle rather than looping forever.
 */
export function rootSessionId(chatId: string): string {
  if (!chatId) return chatId
  const stmt = getDb().prepare('SELECT parent_id FROM chats WHERE id = ?')
  const seen = new Set<string>([chatId])
  let cur = chatId
  for (;;) {
    const row = stmt.get(cur) as { parent_id: string | null } | undefined
    const parent = row?.parent_id
    if (!parent || seen.has(parent)) return cur
    seen.add(parent)
    cur = parent
  }
}

/** Subagent sessions spawned by a given chat, newest first. */
export function listSubchats(parentId: string): Chat[] {
  const rows = getDb()
    .prepare('SELECT * FROM chats WHERE parent_id = ? ORDER BY created_at ASC')
    .all(parentId) as ChatRow[]
  return rows.map(rowToChat)
}

/** Store a compaction summary for a chat; messages up to `throughAt` are folded in. */
export function setChatSummary(chatId: string, summary: string, throughAt: number): Chat {
  getDb()
    .prepare(
      'UPDATE chats SET context_summary = ?, context_summary_at = ?, updated_at = ? WHERE id = ?'
    )
    .run(summary, throughAt, Date.now(), chatId)
  const chat = getChat(chatId)
  if (!chat) throw new Error('Chat not found')
  return chat
}

/**
 * Pin part of a session's inference config (any subset). This is what the
 * composer pickers write, alongside the matching global setting that seeds the
 * next new session.
 *
 * `providerId` and `model` are written TOGETHER whenever either is present, so
 * a session can never end up holding one provider with another's model id.
 * Passing null for a field clears the override, returning that field to the
 * global default.
 */
export function setChatConfig(chatId: string, patch: SessionConfigPatch): Chat {
  const sets: string[] = []
  const vals: (string | number | null)[] = []
  if ('providerId' in patch || 'model' in patch) {
    sets.push('provider_id = ?', 'model = ?')
    vals.push(patch.providerId ?? null, patch.model ?? null)
  }
  if ('agentId' in patch) {
    sets.push('agent_id = ?')
    vals.push(patch.agentId ?? null)
  }
  if ('reasoningEffort' in patch) {
    sets.push('reasoning_effort = ?')
    vals.push(patch.reasoningEffort ?? null)
  }
  if ('contextLimit' in patch) {
    sets.push('context_limit = ?')
    vals.push(patch.contextLimit ?? null)
  }
  if (('providerId' in patch || 'model' in patch) && patch.providerId && patch.model) {
    recordRecentModel(patch.providerId, patch.model)
  }
  if (sets.length) {
    // Deliberately does NOT touch updated_at: choosing a model is not activity,
    // and bumping it would reshuffle the sidebar every time a picker is opened.
    getDb()
      .prepare(`UPDATE chats SET ${sets.join(', ')} WHERE id = ?`)
      .run(...vals, chatId)
  }
  const chat = getChat(chatId)
  if (!chat) throw new Error('Chat not found')
  return chat
}

/** Update agent-settable session metadata (any subset of name / description / tasks). */
export function setChatMetadata(
  chatId: string,
  patch: { title?: string; description?: string; tasks?: SessionTask[] }
): Chat {
  const sets: string[] = []
  const vals: unknown[] = []
  if (patch.title !== undefined) {
    sets.push('title = ?')
    vals.push(patch.title.trim() || 'New chat')
  }
  if (patch.description !== undefined) {
    sets.push('description = ?')
    vals.push(patch.description.trim() || null)
  }
  if (patch.tasks !== undefined) {
    sets.push('tasks = ?')
    vals.push(JSON.stringify(patch.tasks))
  }
  if (sets.length === 0) {
    const chat = getChat(chatId)
    if (!chat) throw new Error('Chat not found')
    return chat
  }
  sets.push('updated_at = ?')
  vals.push(Date.now(), chatId)
  getDb()
    .prepare(`UPDATE chats SET ${sets.join(', ')} WHERE id = ?`)
    .run(...vals)
  const chat = getChat(chatId)
  if (!chat) throw new Error('Chat not found')
  return chat
}

/**
 * Reorder a project's main sessions to match `orderedIds` (front = top of the
 * list). Assigns large strictly-descending sort keys anchored at now() so the
 * chosen order beats the created_at seed AND a freshly-created session (keyed at
 * now()) still lands above an old hand-ordered set. Only main sessions sharing
 * the workspace are touched; a no-op unless every id in that set is provided.
 */
export function reorderSessions(workspacePath: string | null, orderedIds: string[]): void {
  const db = getDb()
  const rows = db
    .prepare("SELECT id FROM chats WHERE kind = 'main' AND workspace_path IS ?")
    .all(workspacePath) as { id: string }[]
  if (rows.length < 2) return
  const valid = new Set(rows.map((r) => r.id))
  const ids = orderedIds.filter((id) => valid.has(id))
  if (ids.length !== rows.length) return
  const base = Date.now()
  const update = db.prepare('UPDATE chats SET sort_order = ? WHERE id = ?')
  db.transaction(() => ids.forEach((id, i) => update.run(base - i, id)))()
}

// ---- Projects (workspace order) ----------------------------------------------
//
// A "project" is a workspace folder that groups sessions in the sidebar. Its
// order is explicit and persistent here (rendered ASC, top→bottom) so that,
// unlike before, creating or reordering a *session* never floats the project
// to the top. New projects append at the bottom; the user drags to reorder.

/** Register a workspace as a project at the bottom of the order (no-op if known). */
export function ensureProject(path: string): void {
  const db = getDb()
  if (db.prepare('SELECT 1 FROM projects WHERE path = ?').get(path)) return
  const { max } = db.prepare('SELECT MAX(sort_order) AS max FROM projects').get() as {
    max: number | null
  }
  db.prepare('INSERT INTO projects(path, sort_order, created_at) VALUES(?, ?, ?)').run(
    path,
    (max ?? -1) + 1,
    Date.now()
  )
}

/** Forget a project once it has no more main sessions or loops. */
export function pruneProjectIfEmpty(path: string): void {
  const db = getDb()
  const { n } = db
    .prepare("SELECT COUNT(*) AS n FROM chats WHERE workspace_path IS ? AND kind = 'main'")
    .get(path) as { n: number }
  if (n === 0) db.prepare('DELETE FROM projects WHERE path = ?').run(path)
}

/** Project (workspace) paths in display order, top → bottom. */
export function listProjectOrder(): string[] {
  const rows = getDb()
    .prepare('SELECT path FROM projects ORDER BY sort_order ASC, created_at ASC')
    .all() as { path: string }[]
  return rows.map((r) => r.path)
}

/**
 * Persist the project order to match `orderedPaths` (front = top). Unknown
 * paths are registered as they land; any existing project rows not named are
 * kept, appended after in their previous order, so the result is a total order.
 */
export function reorderProjects(orderedPaths: string[]): void {
  const db = getDb()
  const existing = db
    .prepare('SELECT path FROM projects ORDER BY sort_order ASC, created_at ASC')
    .all() as { path: string }[]
  const seen = new Set(orderedPaths)
  const rest = existing.map((r) => r.path).filter((p) => !seen.has(p))
  const now = Date.now()
  const upsert = db.prepare(
    `INSERT INTO projects(path, sort_order, created_at) VALUES(?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET sort_order = excluded.sort_order`
  )
  const final = [...orderedPaths, ...rest]
  db.transaction(() => final.forEach((path, i) => upsert.run(path, i, now)))()
}

// ---- Messages ----------------------------------------------------------------

/** Parse the JSON parts column, falling back to a single text part. */
function parseParts(raw: string | null, content: string): MessagePart[] {
  if (raw) {
    try {
      return normalizeMessageParts(JSON.parse(raw), content)
    } catch {
      // corrupt JSON — fall through to the text fallback
    }
  }
  return [{ type: 'text', text: content }]
}

function rowToMessage(row: MessageRow): Message {
  return {
    id: row.id,
    chatId: row.chat_id,
    role: row.role as MessageRole,
    content: row.content,
    parts: parseParts(row.parts, row.content),
    createdAt: row.created_at,
    ...(row.bot_id ? { botId: row.bot_id } : {}),
    ...(row.bot_username ? { botUsername: row.bot_username } : {})
  }
}

export function listMessages(chatId: string): Message[] {
  const rows = getDb()
    .prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(chatId) as MessageRow[]
  return rows.map(rowToMessage)
}

export function addMessage(input: AddMessageInput): Message {
  const id = input.id ?? randomUUID()
  const now = Date.now()
  const parts = normalizeMessageParts(input.parts, input.content)
  const partsJson = JSON.stringify(parts)
  const db = getDb()
  const tx = db.transaction(() => {
    db.prepare(
      'INSERT INTO messages(id, chat_id, role, content, parts, created_at, bot_id, bot_username) VALUES(?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      id,
      input.chatId,
      input.role,
      input.content,
      partsJson,
      now,
      input.botId ?? null,
      input.botUsername ?? null
    )
    db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(now, input.chatId)
    // One assistant message = one agent turn. Credited to the durable ledger in
    // the SAME transaction as the message, so the graph can never disagree with
    // what was actually persisted - and, unlike the message, the credit stays
    // when the session is later deleted. Counts sub and loop sessions too, which
    // is what the previous message-counting query did.
    if (input.role === 'assistant') recordActivityTurn(localDay(now))
  })
  tx()
  return {
    id,
    chatId: input.chatId,
    role: input.role,
    content: input.content,
    parts,
    createdAt: now,
    ...(input.botId ? { botId: input.botId } : {}),
    ...(input.botUsername ? { botUsername: input.botUsername } : {})
  }
}

// ---- Sessions status (list_sessions / check_session tools) -------------------

export function listSessionsStatus(): SessionStatus[] {
  const rows = getDb()
    .prepare(
      `SELECT c.id, c.title, c.workspace_path,
        (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id) AS message_count,
        (SELECT MAX(created_at) FROM messages m WHERE m.chat_id = c.id) AS last_msg
       FROM chats c WHERE c.kind = 'main' ORDER BY c.updated_at DESC`
    )
    .all() as {
    id: string
    title: string
    workspace_path: string | null
    message_count: number
    last_msg: number | null
  }[]
  const now = Date.now()
  return rows.map((r) => {
    const lastActivityAt = r.last_msg ?? 0
    return {
      id: r.id,
      title: r.title,
      workspacePath: r.workspace_path,
      messageCount: r.message_count,
      lastActivityAt,
      idle: lastActivityAt === 0 || now - lastActivityAt > 10 * 60_000
    }
  })
}

export function checkSession(id: string): SessionStatus | null {
  return listSessionsStatus().find((s) => s.id === id) ?? null
}

// ---- Queue (generic per-chat prompt queue) -----------------------------------

interface QueueRow {
  id: string
  chat_id: string
  message_id: string | null
  response_message_id: string | null
  content: string
  images: string | null
  created_at: number
  source_chat_id: string | null
  reply_to_chat_id: string | null
  hops: number
  not_before: number
  state: 'pending' | 'starting' | 'running' | 'failed'
  error: string | null
  bot_id: string | null
  bot_username: string | null
  as_bot_id: string | null
  schedule_id: string | null
  from_user: number
}

export function listQueue(chatId: string): QueueItem[] {
  const rows = getDb()
    .prepare('SELECT * FROM queue WHERE chat_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(chatId) as QueueRow[]
  return rows.map((r) => ({
    id: r.id,
    chatId: r.chat_id,
    messageId: r.message_id ?? undefined,
    responseMessageId: r.response_message_id ?? undefined,
    content: r.content,
    ...(r.images ? { images: JSON.parse(r.images) as QueueImage[] } : {}),
    createdAt: r.created_at,
    sourceChatId: r.source_chat_id ?? undefined,
    replyToChatId: r.reply_to_chat_id ?? undefined,
    hops: r.hops,
    notBefore: r.not_before,
    state: r.state,
    error: r.error ?? undefined,
    botId: r.bot_id ?? undefined,
    botUsername: r.bot_username ?? undefined,
    asBotId: r.source_chat_id ? (r.as_bot_id ?? undefined) : undefined,
    fromUser: !!r.from_user,
    scheduleId: r.schedule_id ?? undefined
  }))
}

export function enqueue(chatId: string, content: string, images?: QueueImage[]): QueueItem {
  const id = randomUUID()
  const now = Date.now()
  const imagesJson = images && images.length ? JSON.stringify(images) : null
  getDb()
    .prepare('INSERT INTO queue(id, chat_id, content, images, created_at) VALUES(?, ?, ?, ?, ?)')
    .run(id, chatId, content, imagesJson, now)
  return { id, chatId, content, ...(images && images.length ? { images } : {}), createdAt: now }
}

export function removeQueueItem(id: string): void {
  const db = getDb()
  db.transaction(() => {
    const row = db.prepare('SELECT * FROM queue WHERE id = ?').get(id) as
      | (QueueRow & { continue_reply: number })
      | undefined
    if (row?.state === 'running' || row?.state === 'starting')
      throw new Error('Stop the session before removing its running message')
    if (row?.state === 'failed' && sessionBusy(row.chat_id))
      throw new Error('Stop the session before deleting a failed prompt')
    // Send to @bot persists its user bubble before delivery. Cancelling that
    // pending request must remove it from history too, not just stop delivery.
    if (row?.state === 'pending' && row.source_chat_id === row.chat_id && row.message_id)
      db.prepare("DELETE FROM messages WHERE id = ? AND chat_id = ? AND role = 'user'").run(
        row.message_id,
        row.chat_id
      )
    if (row?.state === 'failed') {
      const prompt = db
        .prepare('SELECT parts FROM messages WHERE id = ? AND chat_id = ?')
        .get(row.message_id, row.chat_id) as { parts: string | null } | undefined
      const reportAnchor =
        prompt?.parts &&
        (JSON.parse(prompt.parts) as MessagePart[]).some(
          (part) => part.type === 'tool' && part.resultFor
        )
      // Continuations may point at an existing reply or a saved task report.
      if (row.message_id && !row.continue_reply && !reportAnchor)
        db.prepare('DELETE FROM messages WHERE id = ? AND chat_id = ?').run(
          row.message_id,
          row.chat_id
        )
      if (row.response_message_id)
        db.prepare("DELETE FROM messages WHERE id = ? AND chat_id = ? AND role = 'assistant'").run(
          row.response_message_id,
          row.chat_id
        )
      db.prepare(
        'UPDATE chats SET context_summary = NULL, context_summary_at = NULL WHERE id = ?'
      ).run(row.chat_id)
    }
    db.prepare(`DELETE FROM queue WHERE id = ? AND state NOT IN ('starting', 'running')`).run(id)
  })()
}

/** Even setup/claim failures need a transcript prompt to own their error. */
export function failQueueItem(id: string, error: string, responseMessageId?: string): void {
  const db = getDb()
  db.transaction(() => {
    const row = db.prepare('SELECT * FROM queue WHERE id = ?').get(id) as QueueRow | undefined
    if (!row) return
    let messageId = row.message_id
    if (!messageId) {
      const images = row.images ? (JSON.parse(row.images) as QueueImage[]) : []
      messageId = addMessage({
        chatId: row.chat_id,
        role: !row.from_user && row.source_chat_id === row.chat_id ? 'assistant' : 'user',
        content: row.content,
        parts: [
          { type: 'text', text: row.content },
          ...images.map((image) => ({ type: 'image' as const, ...image }))
        ],
        botId: row.bot_id ?? undefined,
        botUsername: row.bot_username ?? undefined
      }).id
    }
    db.prepare(
      "UPDATE queue SET state = 'failed', error = ?, message_id = ?, response_message_id = COALESCE(?, response_message_id) WHERE id = ?"
    ).run(error, messageId, responseMessageId ?? null, id)
  })()
}

/** Edit a queued item's text + images in place, keeping its `created_at` (so its
 *  FIFO position never moves). No-op on an unknown id; returns the fresh item. */
export function updateQueueItem(
  id: string,
  content: string,
  images?: QueueImage[]
): QueueItem | undefined {
  if (!content.trim() && !images?.length) throw new Error('A prompt is required')
  const imagesJson = images && images.length ? JSON.stringify(images) : null
  const db = getDb()
  const previous = db
    .prepare(
      `SELECT content, images, message_id, response_message_id, continue_reply, chat_id, state,
      (SELECT role FROM messages WHERE id = queue.message_id) AS message_role,
      (SELECT parts FROM messages WHERE id = queue.message_id) AS message_parts
      FROM queue WHERE id = ?`
    )
    .get(id) as
    | {
        content: string
        images: string | null
        message_id: string | null
        response_message_id: string | null
        continue_reply: number
        chat_id: string
        message_role: string | null
        message_parts: string | null
        state: string
      }
    | undefined
  if (previous?.state === 'running' || previous?.state === 'starting')
    throw new Error('This message is already running')
  if (previous?.state === 'failed' && sessionBusy(previous.chat_id))
    throw new Error('Stop the session before retrying a failed prompt')
  const reportAnchor =
    previous?.message_parts &&
    (JSON.parse(previous.message_parts) as MessagePart[]).some(
      (part) => part.type === 'tool' && part.resultFor
    )
  if (
    previous?.state === 'failed' &&
    reportAnchor &&
    (previous.content !== content || previous.images !== imagesJson)
  )
    throw new Error(
      'A background-task continuation can be resent, but its saved task report cannot be edited'
    )
  // Pending collaborator prompts already have a user bubble. Edit that bubble
  // in place; detaching it leaves stale history and loses the user's authorship.
  // A retry keeps the original prompt and replaces only its linked response.
  const changed = previous && (previous.content !== content || previous.images !== imagesJson)
  const editMessage =
    changed &&
    !previous.continue_reply &&
    !reportAnchor &&
    (previous.state === 'failed' || previous.message_role === 'user') &&
    previous.message_id
  db.transaction(() => {
    if (previous?.state === 'failed') {
      if (previous.response_message_id)
        db.prepare("DELETE FROM messages WHERE id = ? AND chat_id = ? AND role = 'assistant'").run(
          previous.response_message_id,
          previous.chat_id
        )
      // A summary can contain the replaced response or the edited request.
      db.prepare(
        'UPDATE chats SET context_summary = NULL, context_summary_at = NULL WHERE id = ?'
      ).run(previous.chat_id)
    }
    if (editMessage)
      db.prepare('UPDATE messages SET content = ?, parts = ? WHERE id = ?').run(
        content,
        JSON.stringify([
          { type: 'text', text: content },
          ...(images ?? []).map((image) => ({ type: 'image', ...image }))
        ]),
        editMessage
      )
    db.prepare(
      `UPDATE queue SET content = ?, images = ?, state = 'pending', error = NULL, response_message_id = NULL,
    message_id = CASE WHEN ? THEN NULL ELSE message_id END WHERE id = ? AND state NOT IN ('starting', 'running')`
    ).run(content, imagesJson, Number(!!changed && !editMessage), id)
  })()
  const row = getDb().prepare('SELECT * FROM queue WHERE id = ?').get(id) as QueueRow | undefined
  if (!row) return undefined
  return listQueue(row.chat_id).find((item) => item.id === id)
}

/** Reorder a chat's queue to match `orderedIds` (front = runs next). Assigns
 *  small strictly-increasing sort keys (1,2,3…) — far below any real `Date.now()`
 *  so newly-enqueued items still append after. No-op unless the full set of the
 *  chat's queue ids is passed, or if a running/automated row would change slots. */
export function reorderQueue(chatId: string, orderedIds: string[]): void {
  const db = getDb()
  const existing = listQueue(chatId)
  if (existing.length < 2) return
  const valid = new Set(existing.map((r) => r.id))
  const ids = orderedIds.filter((id) => valid.has(id))
  if (ids.length !== existing.length || new Set(ids).size !== ids.length) return
  if (existing.some((row, index) => !isVisibleQueueItem(row) && ids[index] !== row.id)) return
  const update = db.prepare('UPDATE queue SET created_at = ? WHERE id = ?')
  db.transaction(() => ids.forEach((id, i) => update.run(i + 1, id)))()
}

// ---- Integrations ------------------------------------------------------------

export function listIntegrations(): IntegrationConnection[] {
  const rows = getDb().prepare('SELECT * FROM integrations').all() as IntegrationRow[]
  return rows.map((row) => ({
    id: row.id,
    enabled: row.enabled > 0,
    config: safeParse(row.config),
    createdAt: row.created_at
  }))
}

export function setIntegrationEnabled(id: string, enabled: boolean): void {
  getDb()
    .prepare(
      `INSERT INTO integrations(id, enabled, config, created_at)
       VALUES(?, ?, '{}', ?)
       ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled`
    )
    .run(id, enabled ? 1 : 0, Date.now())
}

function safeParse(json: string): Record<string, unknown> {
  try {
    return JSON.parse(json) as Record<string, unknown>
  } catch {
    return {}
  }
}

// ---- MCP servers -------------------------------------------------------------

interface McpServerRow {
  id: string
  config: string
  enabled: number
  created_at: number
}

/** Every configured MCP server (a bad/legacy config row is skipped, not thrown). */
export function listMcpServers(): McpServerRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC')
    .all() as McpServerRow[]
  const out: McpServerRecord[] = []
  for (const row of rows) {
    const config = normalizeServerConfig(safeParse(row.config))
    if (!config) continue
    out.push({ id: row.id, config, enabled: row.enabled > 0 })
  }
  return out
}

/** Create or replace a server by id (name). Returns the stored record. */
export function upsertMcpServer(input: {
  id: string
  config: McpServerConfig
  enabled?: boolean
}): McpServerRecord {
  const id = input.id.trim()
  if (!id) throw new Error('MCP server id is required')
  const config = normalizeServerConfig(input.config)
  if (!config) throw new Error('Invalid MCP server config')
  const enabled = input.enabled === false ? 0 : 1
  getDb()
    .prepare(
      `INSERT INTO mcp_servers(id, config, enabled, created_at)
       VALUES(?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET config = excluded.config, enabled = excluded.enabled`
    )
    .run(id, JSON.stringify(config), enabled, Date.now())
  return { id, config, enabled: enabled > 0 }
}

export function deleteMcpServer(id: string): void {
  getDb().prepare('DELETE FROM mcp_servers WHERE id = ?').run(id)
}

export function setMcpServerEnabled(id: string, enabled: boolean): void {
  getDb()
    .prepare('UPDATE mcp_servers SET enabled = ? WHERE id = ?')
    .run(enabled ? 1 : 0, id)
}

// ---- Usage / cost ------------------------------------------------------------

interface UsageRow {
  id: string
  chat_id: string | null
  provider_id: string
  model: string
  input: number
  output: number
  cache_read: number
  cache_write: number
  reasoning: number
  cost: number
  estimated: number
  created_at: number
}

function toUsageRecord(r: UsageRow): UsageRecord {
  return {
    id: r.id,
    chatId: r.chat_id,
    providerId: r.provider_id,
    model: r.model,
    input: r.input,
    output: r.output,
    cacheRead: r.cache_read,
    cacheWrite: r.cache_write,
    reasoning: r.reasoning,
    cost: r.cost,
    estimated: r.estimated === 1,
    createdAt: r.created_at
  }
}

/** Persist one model call's token usage + priced cost. Best-effort caller-side. */
export function recordUsage(input: {
  chatId: string | null
  providerId: string
  model: string
  usage: TokenUsage
  cost: number
}): UsageRecord {
  const id = randomUUID()
  const now = Date.now()
  const u = input.usage
  getDb()
    .prepare(
      `INSERT INTO usage
         (id, chat_id, provider_id, model, input, output, cache_read, cache_write, reasoning, cost, estimated, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      input.chatId,
      input.providerId,
      input.model,
      Math.max(0, Math.round(u.input)),
      Math.max(0, Math.round(u.output)),
      Math.max(0, Math.round(u.cacheRead)),
      Math.max(0, Math.round(u.cacheWrite)),
      Math.max(0, Math.round(u.reasoning)),
      input.cost,
      u.estimated ? 1 : 0,
      now
    )
  return toUsageRecord({
    id,
    chat_id: input.chatId,
    provider_id: input.providerId,
    model: input.model,
    input: Math.round(u.input),
    output: Math.round(u.output),
    cache_read: Math.round(u.cacheRead),
    cache_write: Math.round(u.cacheWrite),
    reasoning: Math.round(u.reasoning),
    cost: input.cost,
    estimated: u.estimated ? 1 : 0,
    created_at: now
  })
}

/** All usage records at/after `since` (epoch ms), newest first. */
export function listUsageSince(since: number): UsageRecord[] {
  return (
    getDb()
      .prepare('SELECT * FROM usage WHERE created_at >= ? ORDER BY created_at DESC')
      .all(since) as UsageRow[]
  ).map(toUsageRecord)
}

/** Whether the usage table has any rows yet (drives one-time history backfill). */
export function hasAnyUsage(): boolean {
  return (getDb().prepare('SELECT 1 FROM usage LIMIT 1').get() as unknown) !== undefined
}

/**
 * All chats with their provider/model, for the one-time backfill that seeds the
 * usage table from pre-existing message history (so the dashboard isn't empty on
 * first launch after upgrading).
 */
export function listChatsForBackfill(): {
  id: string
  providerId: string | null
  model: string | null
}[] {
  return (
    getDb().prepare('SELECT id, provider_id, model FROM chats').all() as {
      id: string
      provider_id: string | null
      model: string | null
    }[]
  ).map((r) => ({ id: r.id, providerId: r.provider_id, model: r.model }))
}

/** Insert a backfilled usage row with an explicit timestamp (bypasses now()). */
export function insertBackfilledUsage(input: {
  chatId: string | null
  providerId: string
  model: string
  usage: TokenUsage
  cost: number
  createdAt: number
}): void {
  const u = input.usage
  getDb()
    .prepare(
      `INSERT INTO usage
         (id, chat_id, provider_id, model, input, output, cache_read, cache_write, reasoning, cost, estimated, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      randomUUID(),
      input.chatId,
      input.providerId,
      input.model,
      Math.max(0, Math.round(u.input)),
      Math.max(0, Math.round(u.output)),
      Math.max(0, Math.round(u.cacheRead)),
      Math.max(0, Math.round(u.cacheWrite)),
      Math.max(0, Math.round(u.reasoning)),
      input.cost,
      1,
      input.createdAt
    )
}

// ---- Activity (contribution graph) -------------------------------------------

/**
 * Credit one agent turn to a local calendar day.
 *
 * The graph is deliberately NOT a query over `messages`: those cascade away with
 * their chat, so deleting a session (or a whole project folder) used to erase the
 * history of having worked. This ledger is append-only, keyed by day, and owned
 * by nothing - the only table whose rows outlive everything they describe.
 *
 * `day` must be the LOCAL calendar day (`localDay`), matching how the renderer
 * lays the grid out, so a turn lands in the square the user watched it happen in.
 */
export function recordActivityTurn(day: string, turns = 1): void {
  if (!day || turns <= 0) return
  getDb()
    .prepare(
      `INSERT INTO activity(day, turns) VALUES(?, ?)
       ON CONFLICT(day) DO UPDATE SET turns = turns + excluded.turns`
    )
    .run(day, Math.floor(turns))
}

/** Per-day turn counts from `fromDay` (inclusive, local YYYY-MM-DD) onward. */
export function listActivityDays(fromDay: string): Map<string, number> {
  const rows = getDb()
    .prepare('SELECT day, turns FROM activity WHERE day >= ? ORDER BY day ASC')
    .all(fromDay) as { day: string; turns: number }[]
  return new Map(rows.map((r) => [r.day, r.turns]))
}
