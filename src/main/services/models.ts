/**
 * Model discovery: account-specific catalogs for subscription providers and
 * models.dev for the rest. Public metadata is never an entitlement allow-list.
 */
import type { ModelInfo, ModelCost, ModelCatalogResult } from '../../shared/api'
import type { ReasoningEffort } from '../../shared/types'
import { REASONING_EFFORTS } from '../../shared/session-config'
import { isSeedProviderId, resolveSeed } from '../../shared/providers'
import {
  getCopilotSessionKey,
  getProviderToken,
  getProviderSeedId,
  listConnectedProviders
} from '../db/repo'
import { isCliProxyProvider } from '../../shared/cliproxy'
import { copilotTokenCost } from '../../shared/quota'
import { listConnectionModels } from './cliproxy'
import { copilotEndpoint, withCopilotRetry } from './llm'

const CATALOG_URL = 'https://models.dev/api.json'
const TTL_MS = 60 * 60 * 1000

interface ModelsDevModel {
  id: string
  name?: string
  reasoning?: boolean
  tool_call?: boolean
  modalities?: { input?: string[] }
  release_date?: string
  limit?: { context?: number; output?: number }
  /** USD per 1M tokens — models.dev already returns this; we no longer drop it. */
  cost?: { input?: number; output?: number; cache_read?: number; cache_write?: number }
}
interface ModelsDevProvider {
  name?: string
  models?: Record<string, ModelsDevModel>
}

let cache: { at: number; data: Record<string, ModelsDevProvider> } | null = null

interface CopilotModel {
  id: string
  name?: string
  model_picker_enabled?: boolean
  model_picker_category?: string
  is_chat_default?: boolean
  policy?: { state?: string }
  supported_endpoints?: string[]
  billing?: {
    is_premium?: boolean
    multiplier?: number
    token_prices?: {
      default?: { max_prompt_tokens?: number; context_max?: number }
      long_context?: { max_prompt_tokens?: number; context_max?: number }
    }
  }
  capabilities?: {
    type?: string
    limits?: {
      max_context_window_tokens?: number
      max_prompt_tokens?: number
      max_output_tokens?: number
    }
    supports?: {
      tool_calls?: boolean
      thinking?: boolean
      reasoning_effort?: string[]
      vision?: boolean
    }
  }
}

const COPILOT_TTL_MS = 60_000
const copilotCaches = new Map<
  string,
  {
    credential: string
    at: number
    data: ModelInfo[]
    pending?: Promise<ModelInfo[]>
  }
>()

export function invalidateCopilotModels(connectionId = 'github-copilot'): void {
  copilotCaches.delete(connectionId)
}

/** The public catalog cannot know the signed-in account's model policies. */
async function listCopilotModels(connectionId: string): Promise<ModelInfo[]> {
  const credential = getCopilotSessionKey(connectionId)
  if (!credential) {
    copilotCaches.delete(connectionId)
    return []
  }
  if (copilotCaches.get(connectionId)?.credential !== credential) {
    copilotCaches.set(connectionId, { credential, at: 0, data: [] })
  }
  const entry = copilotCaches.get(connectionId)!
  if (entry.pending) return entry.pending
  if (entry.data.length && Date.now() - entry.at < COPILOT_TTL_MS) return entry.data

  entry.pending = (async () => {
    try {
      const signal = AbortSignal.timeout(20_000)
      const res = await withCopilotRetry(
        true,
        async (recordAuthorization) => {
          if (getCopilotSessionKey(connectionId) !== credential) {
            throw new Error('GitHub Copilot account changed.')
          }
          const { url, headers } = await copilotEndpoint('/models', false, connectionId)
          headers['Openai-Intent'] = 'model-access'
          recordAuthorization(headers.Authorization)
          return fetch(url, { headers: { ...headers, Accept: 'application/json' }, signal })
        },
        signal,
        connectionId
      )
      if (!res.ok) throw new Error(`GitHub Copilot models returned ${res.status}`)
      const body = (await res.json()) as { data?: CopilotModel[] }
      if (!Array.isArray(body.data)) throw new Error('Invalid GitHub Copilot model list.')

      // Individual plans can advertise access while disabling the old picker flag.
      // Keep policy checks and exclude uncategorized internal/utility models.
      const models = body.data
        .filter(
          (m) =>
            typeof m?.id === 'string' &&
            m.id.length > 0 &&
            m.capabilities?.type === 'chat' &&
            (m.model_picker_enabled === true ||
              Boolean(m.model_picker_category?.trim()) ||
              m.policy?.state === 'enabled') &&
            (!m.policy || m.policy.state === 'enabled') &&
            (!m.supported_endpoints ||
              m.supported_endpoints.some((p) => p === '/chat/completions' || p === '/responses'))
        )
        .sort((a, b) => Number(Boolean(b.is_chat_default)) - Number(Boolean(a.is_chat_default)))
        .map((m): ModelInfo => {
          const supports = m.capabilities?.supports
          const efforts = REASONING_EFFORTS.filter((e) => supports?.reasoning_effort?.includes(e))
          const multiplier = m.billing?.multiplier
          // Usage-based plans price every token; this is what the account is billed.
          const cost = copilotTokenCost(m.billing)
          // VS Code builds its tier picker from billing prompt limits, not the
          // shared input+output context window.
          const prices = m.billing?.token_prices
          const positive = (n: number | undefined): number | undefined =>
            n && Number.isSafeInteger(n) && n > 0 ? n : undefined
          const standard = positive(
            prices?.default?.max_prompt_tokens ?? prices?.default?.context_max
          )
          const long = positive(
            prices?.long_context?.max_prompt_tokens ?? prices?.long_context?.context_max
          )
          const inputMax =
            Math.max(positive(m.capabilities?.limits?.max_prompt_tokens) ?? 0, long ?? 0) ||
            positive(m.capabilities?.limits?.max_context_window_tokens)
          const tiers =
            standard && inputMax && standard < inputMax ? [standard, inputMax] : undefined
          return {
            ...(typeof multiplier === 'number' && Number.isFinite(multiplier) && multiplier >= 0
              ? { premiumMultiplier: multiplier }
              : {}),
            ...(cost ? { cost } : {}),
            id: m.id,
            name: m.name || m.id,
            reasoning: supports?.thinking === true || Boolean(supports?.reasoning_effort?.length),
            toolCall: supports?.tool_calls === true,
            imageInput: typeof supports?.vision === 'boolean' ? supports.vision : undefined,
            reasoningEfforts: efforts,
            contextLimit: inputMax,
            ...(tiers
              ? {
                  contextOptions: tiers
                }
              : {}),
            ...(standard && inputMax
              ? { defaultContextLimit: prices?.long_context ? standard : inputMax }
              : {}),
            supportedEndpoints: m.supported_endpoints,
            outputLimit: m.capabilities?.limits?.max_output_tokens
          }
        })
      if (
        copilotCaches.get(connectionId) !== entry ||
        getCopilotSessionKey(connectionId) !== credential
      )
        return []
      entry.data = models
    } catch {
      // Fail closed: a stale or public list can advertise models the tenant revoked.
      entry.data = []
    } finally {
      entry.at = Date.now()
      entry.pending = undefined
    }
    return entry.data
  })()
  return entry.pending
}

/**
 * Roxy's own inference gateway isn't in the models.dev catalog — it exposes its
 * marked-up model list at /api/models (no key required). When the user has a
 * Roxy key connected we instead hit the authenticated /v1/models, so a team on
 * "Managed" mode sees only its curated roxy/managed aliases + allow-list. The
 * server enforces the policy either way; this just keeps the picker honest.
 */
const ROXY_PUBLIC_CATALOG_URL = 'https://roxy.gg/api/models'
const ROXY_DEFAULT_BASE = 'https://roxy.gg/v1'
// Shorter than the models.dev TTL: this list is team/policy-sensitive now, so an
// owner toggling Managed mode should reflect on the desktop within minutes.
const ROXY_TTL_MS = 5 * 60 * 1000
const roxyCaches = new Map<string, { source: string; at: number; data: ModelInfo[] }>()

/**
 * A model as roxy.gg's gateway reports it (an OpenRouter-shaped record).
 *
 * Two fields matter beyond the name: `supported_parameters` says whether
 * the model can take tools and a reasoning effort at all, and `reasoning`
 * gives the PER-MODEL effort ladder. `pricing` is USD per SINGLE token
 * here, not per 1M like models.dev.
 */
interface RoxyModel {
  id: string
  name?: string
  context_length?: number
  supported_parameters?: string[]
  architecture?: { input_modalities?: string[] }
  reasoning?: {
    mandatory?: boolean
    default_enabled?: boolean
    supported_efforts?: string[]
    default_effort?: string
  }
  pricing?: {
    prompt?: string
    completion?: string
    input_cache_read?: string
    input_cache_write?: string
  }
  top_provider?: { context_length?: number; max_completion_tokens?: number }
}

/** Parse a roxy.gg per-token price string into USD per 1M tokens. */
function perMillion(v: string | undefined): number | undefined {
  if (typeof v !== 'string' || v === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n * 1_000_000 : undefined
}

/** roxy.gg `pricing` (USD per token) -> our ModelCost (USD per 1M tokens). */
function roxyCost(p: RoxyModel['pricing']): ModelCost | undefined {
  if (!p) return undefined
  const cost: ModelCost = {}
  const input = perMillion(p.prompt)
  const output = perMillion(p.completion)
  const cacheRead = perMillion(p.input_cache_read)
  const cacheWrite = perMillion(p.input_cache_write)
  if (input !== undefined) cost.input = input
  if (output !== undefined) cost.output = output
  if (cacheRead !== undefined) cost.cacheRead = cacheRead
  if (cacheWrite !== undefined) cost.cacheWrite = cacheWrite
  return Object.keys(cost).length ? cost : undefined
}

/**
 * The model's effort ladder, narrowed to the levels Roxy's picker has.
 *
 * The gateway also reports `minimal`, which has no UI and is dropped rather than
 * folded into `low`, since
 * silently spending more thinking than the model was told to is worse than
 * offering one fewer level. An empty result means "no usable ladder", which
 * reads as unknown so the full range stays available.
 */
function roxyEfforts(m: RoxyModel): ReasoningEffort[] | undefined {
  const raw = m.reasoning?.supported_efforts
  if (!Array.isArray(raw)) return undefined
  const efforts = REASONING_EFFORTS.filter((e) => raw.includes(e))
  return efforts.length ? efforts : undefined
}

/**
 * Whether the gateway will accept a thinking effort for this model.
 *
 * `supported_parameters` is the authority (it is what the request
 * validator reads); the `reasoning` block alone is enough for models that think
 * unconditionally, where effort is implicit rather than a parameter.
 */
function roxyReasoning(m: RoxyModel): boolean {
  const params = m.supported_parameters ?? []
  return (
    params.includes('reasoning_effort') ||
    params.includes('reasoning') ||
    Boolean(m.reasoning?.mandatory) ||
    Boolean(m.reasoning?.default_enabled)
  )
}

/** Where to fetch the Roxy catalog from + how to authenticate, if at all. */
function roxyCatalogSource(connectionId: string): { url: string; token: string | null } {
  const token = getProviderToken(connectionId)
  if (!token) return { url: ROXY_PUBLIC_CATALOG_URL, token: null }
  const base = (
    listConnectedProviders().find((p) => p.id === connectionId)?.baseURL || ROXY_DEFAULT_BASE
  ).replace(/\/+$/, '')
  return { url: `${base}/models`, token }
}

/**
 * Map the gateway's catalog into ModelInfo, KEEPING the capability flags.
 *
 * These used to be hardcoded to false, which quietly disabled three features
 * for every roxy.gg model at once: the thinking-effort picker hides itself
 * when `reasoning` is false, `pickDefaultModel` skips models that
 * are not tool-capable, and unpriced models make the usage meter report zero
 * spend. The gateway reports all three, so read them rather than assume.
 */
function toModelInfo(body: { data?: RoxyModel[] }): ModelInfo[] {
  return (body.data ?? [])
    .map((m) => {
      const reasoning = roxyReasoning(m)
      const cost = roxyCost(m.pricing)
      return {
        id: m.id,
        name: m.name || m.id,
        reasoning,
        toolCall: (m.supported_parameters ?? []).includes('tools'),
        imageInput: m.architecture?.input_modalities?.includes('image'),
        ...(reasoning ? { reasoningEfforts: roxyEfforts(m) } : {}),
        contextLimit: m.context_length ?? m.top_provider?.context_length,
        outputLimit: m.top_provider?.max_completion_tokens,
        ...(cost ? { cost } : {})
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

class CatalogAuthenticationError extends Error {}

async function listRoxyModels(connectionId: string): Promise<ModelInfo[]> {
  const { url, token } = roxyCatalogSource(connectionId)
  const source = JSON.stringify([url, token])
  const cached = roxyCaches.get(connectionId)
  if (cached?.source === source && Date.now() - cached.at < ROXY_TTL_MS) return cached.data
  roxyCaches.delete(connectionId)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) })
  if (res.status === 401 || res.status === 403) throw new CatalogAuthenticationError()
  if (!res.ok) throw new Error('Roxy catalog unavailable')
  const body = (await res.json()) as { data?: RoxyModel[] }
  if (!Array.isArray(body.data)) throw new Error('Invalid Roxy catalog')
  const list = toModelInfo(body)
  const current = roxyCatalogSource(connectionId)
  if (JSON.stringify([current.url, current.token]) !== source) return []
  roxyCaches.set(connectionId, { source, at: Date.now(), data: list })
  return list
}

/**
 * TrustedRouter publishes its full text catalog without a key, in the same
 * record shape as roxy.gg. models.dev lists only part of it, so read it live.
 */
const TRUSTEDROUTER_CATALOG_URL =
  'https://api.trustedrouter.com/v1/models?output_modalities=text&view=compact'
let trustedRouterCache: { at: number; data: ModelInfo[] } | null = null

/** Keep a row usable when one of its fields is missing or has an unknown shape. */
function trustedRouterRecord(m: RoxyModel & { pricing?: { prompt_max?: string } }): RoxyModel {
  const size = (n: unknown): number | undefined =>
    typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined
  const context = size(m.context_length)
  const output = size(m.top_provider?.max_completion_tokens)
  // The router's own models cost whatever they route to: a negative price or a
  // price range is not a rate the usage meter can multiply by.
  const priced = Number(m.pricing?.prompt) >= 0 && m.pricing?.prompt_max === undefined
  return {
    id: m.id,
    name: typeof m.name === 'string' ? m.name : m.id,
    context_length: context,
    supported_parameters: Array.isArray(m.supported_parameters) ? m.supported_parameters : [],
    architecture: Array.isArray(m.architecture?.input_modalities) ? m.architecture : undefined,
    reasoning: m.reasoning ?? undefined,
    pricing: priced ? m.pricing : undefined,
    // Exactly 90% of the context is the catalog's estimate, not a published limit.
    top_provider: {
      max_completion_tokens: context && output === Math.floor(context * 0.9) ? undefined : output
    }
  }
}

/** The catalog is public, so the user's key is never sent with this request. */
async function listTrustedRouterModels(): Promise<ModelInfo[]> {
  if (trustedRouterCache && Date.now() - trustedRouterCache.at < TTL_MS)
    return trustedRouterCache.data
  const res = await fetch(TRUSTEDROUTER_CATALOG_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(20_000)
  })
  if (!res.ok) throw new Error('TrustedRouter catalog unavailable')
  const body = (await res.json()) as { data?: RoxyModel[] }
  if (!Array.isArray(body.data)) throw new Error('Invalid TrustedRouter catalog')
  const data = toModelInfo({
    data: body.data
      .filter((m) => typeof m?.id === 'string' && m.id.length > 0)
      .map(trustedRouterRecord)
  })
  trustedRouterCache = { at: Date.now(), data }
  return data
}

/**
 * Models for a subscription provider: whatever the local CLIProxyAPI sidecar
 * currently exposes for THAT subscription.
 *
 * This deliberately does NOT come from models.dev. The available models are a
 * function of the signed-in plan (Plus and Pro see different lists), and the
 * sidecar already resolves that from the live credential - so it is the only
 * source that can be right. An empty list means the proxy isn't up or nobody
 * has signed in yet, which the picker renders as "no models" rather than as a
 * wrong list.
 *
 * The connection id selects one auth file's catalog, never the shared pool.
 *
 * Every model here is a frontier reasoning model with tool calling, so both
 * capability flags are asserted rather than guessed per id.
 */
async function listSubscriptionModels(providerId: string): Promise<ModelInfo[]> {
  const models = await listConnectionModels(providerId)
  return models
    .map((m) => ({
      id: m.id,
      name: m.name || m.id,
      reasoning: true,
      toolCall: true,
      // Priced at $0: the user already paid for the plan, so per-token cost
      // accounting would invent spend that never happens.
      contextLimit: undefined,
      outputLimit: undefined
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

async function getCatalog(): Promise<Record<string, ModelsDevProvider>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.data
  const res = await fetch(CATALOG_URL)
  if (!res.ok) throw new Error(`models.dev returned ${res.status}`)
  const data = (await res.json()) as Record<string, ModelsDevProvider>
  cache = { at: Date.now(), data }
  return data
}

/** Map a models.dev `cost` block (per 1M tokens) to our ModelCost, dropping empties. */
function toModelCost(c: ModelsDevModel['cost']): ModelCost | undefined {
  if (!c) return undefined
  const cost: ModelCost = {}
  if (typeof c.input === 'number') cost.input = c.input
  if (typeof c.output === 'number') cost.output = c.output
  if (typeof c.cache_read === 'number') cost.cacheRead = c.cache_read
  if (typeof c.cache_write === 'number') cost.cacheWrite = c.cache_write
  return Object.keys(cost).length ? cost : undefined
}

/** Best-effort catalog for main-process callers that only need models. */
export async function listModels(providerId: string): Promise<ModelInfo[]> {
  return (await listModelCatalog(providerId)).models
}

/** Return only fixed error codes across IPC; provider exceptions may contain secrets. */
export async function listModelCatalog(
  providerId: string,
  refresh = false
): Promise<ModelCatalogResult> {
  try {
    if (refresh) {
      const seed = getProviderSeedId(providerId)
      if (seed === 'github-copilot' && !copilotCaches.get(providerId)?.pending)
        invalidateCopilotModels(providerId)
      else if (seed === 'roxy') roxyCaches.delete(providerId)
      else if (seed === 'trustedrouter') trustedRouterCache = null
      else if (!isCliProxyProvider(seed) && seed !== 'github-copilot') cache = null
    }
    return { models: await discoverModels(providerId) }
  } catch (error) {
    return {
      models: [],
      error: error instanceof CatalogAuthenticationError ? 'authentication' : 'unavailable'
    }
  }
}

/** List a provider's available models, preferring its account-aware API. */
async function discoverModels(providerId: string): Promise<ModelInfo[]> {
  const provider = listConnectedProviders().find((p) => p.id === providerId)
  if (!provider && !isSeedProviderId(providerId)) return []
  const seedId = getProviderSeedId(providerId)
  if (seedId === 'github-copilot') return listCopilotModels(providerId)
  if (seedId === 'roxy') return listRoxyModels(providerId)
  if (seedId === 'trustedrouter') return listTrustedRouterModels()
  if (isCliProxyProvider(seedId)) return listSubscriptionModels(providerId)
  if (
    provider?.baseURL &&
    (resolveSeed(seedId).group === 'local' || seedId === 'openai-compatible')
  ) {
    const token = getProviderToken(providerId)
    const response = await fetch(`${provider.baseURL.replace(/\/+$/, '')}/models`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(10_000)
    })
    if (!response.ok) throw new Error('Provider catalog unavailable')
    const body = (await response.json()) as { data?: RoxyModel[] }
    return (Array.isArray(body.data) ? body.data : [])
      .filter((m) => typeof m?.id === 'string' && m.id.length > 0)
      .map((m) => ({
        id: m.id,
        name: m.name || m.id,
        reasoning: false,
        toolCall: true,
        imageInput: m.architecture?.input_modalities?.includes('image')
      }))
  }
  const data = await getCatalog()
  const models = data[seedId]?.models
  if (!models) return []
  return Object.values(models)
    .map((m) => ({
      id: m.id,
      name: m.name || m.id,
      reasoning: Boolean(m.reasoning),
      toolCall: Boolean(m.tool_call),
      imageInput: m.modalities?.input?.includes('image'),
      contextLimit: m.limit?.context,
      outputLimit: m.limit?.output,
      cost: toModelCost(m.cost),
      release: m.release_date ?? ''
    }))
    .sort((a, b) =>
      a.release < b.release ? 1 : a.release > b.release ? -1 : a.name.localeCompare(b.name)
    )
    .map(({ id, name, reasoning, toolCall, imageInput, contextLimit, outputLimit, cost }) => ({
      id,
      name,
      reasoning,
      toolCall,
      imageInput,
      contextLimit,
      outputLimit,
      ...(cost ? { cost } : {})
    }))
}

/**
 * Look up a model's USD-per-1M-tokens pricing from the (already cached) catalog,
 * for the cost layer. Synchronous + best-effort: returns undefined if the catalog
 * hasn't been fetched yet or the model isn't priced. A turn always fetches the
 * catalog before running, so by record-pricing time the cache is warm.
 */
export function modelCost(providerId: string, modelId: string): ModelCost | undefined {
  // Roxy's gateway isn't in models.dev and prices its own (marked-up) catalog,
  // so read the price the user is actually charged from the roxy cache. Without
  // this every roxy turn records $0 and the usage meter reports no spend at all.
  const seedId = getProviderSeedId(providerId)
  if (seedId === 'roxy') {
    return roxyCaches.get(providerId)?.data.find((m) => m.id === modelId)?.cost
  }
  if (seedId === 'trustedrouter') {
    return trustedRouterCache?.data.find((m) => m.id === modelId)?.cost
  }
  // Copilot's own per-token rates for this account, not models.dev's list price.
  if (seedId === 'github-copilot') {
    const own = copilotCaches.get(providerId)?.data.find((m) => m.id === modelId)?.cost
    if (own) return own
  }
  if (!cache) return undefined
  const models = cache.data[seedId]?.models
  if (!models) return undefined
  // models.dev keys by id; fall back to a scan for aliased/proxied ids.
  const m = models[modelId] ?? Object.values(models).find((x) => x.id === modelId)
  return toModelCost(m?.cost)
}
