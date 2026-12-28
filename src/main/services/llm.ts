/**
 * Live model calls. Turns a connected provider's credential into a streamed
 * chat completion.
 *
 * Two providers need an extra hop before the request can go out. GitHub Copilot
 * exchanges the stored GitHub OAuth token for a short-lived Copilot token. The
 * Codex subscription provider is served by a locally-managed CLIProxyAPI
 * sidecar, which must be running (and may need to be downloaded first) before
 * its loopback base URL exists at all. Everything else uses its stored API key +
 * base URL directly.
 */
import * as repo from '../db/repo'
import { randomUUID } from 'node:crypto'
import { refreshGitHubCredential } from './copilot'
import { assertModelStreamEvent, ModelHttpError } from './model-http-error'
import { clampReasoningEffort } from '../../shared/session-config'
export { ModelHttpError } from './model-http-error'
import type { ChatMessage } from '../../shared/api'
import type { ReasoningEffort } from '../../shared/types'
import { isCliProxyProvider } from '../../shared/cliproxy'
import { prepareConnection, routeModel, localApiKey as cliProxyKey } from './cliproxy'
import {
  applyResponsesEvent,
  isChatUnsupported,
  isResponsesOnly,
  markResponsesOnly,
  toResponsesInput,
  toResponsesReasoning,
  type ResponsesEvent
} from './responses'

const COPILOT_TOKEN_URL = 'https://api.github.com/copilot_internal/v2/token'
const COPILOT_API_URL = 'https://api.githubcopilot.com'
export const COPILOT_EDITOR_HEADERS = {
  'User-Agent': 'GitHubCopilotChat/0.26.7',
  'Editor-Version': 'vscode/1.99.3',
  'Editor-Plugin-Version': 'copilot-chat/0.26.7',
  'Copilot-Integration-Id': 'vscode-chat'
} as const

interface CopilotToken {
  token: string
  refreshAt: number
  credentialKey: string
  apiUrl: string
}
interface CopilotState {
  cache: CopilotToken | null
  refresh: { credentialKey: string; promise: Promise<CopilotToken> } | null
  rejectedCredential: string | null
}
const copilotAccounts = new Map<string, CopilotState>()
function copilotState(connectionId: string): CopilotState {
  let state = copilotAccounts.get(connectionId)
  if (!state) {
    state = { cache: null, refresh: null, rejectedCredential: null }
    copilotAccounts.set(connectionId, state)
  }
  return state
}

/** Expose only the recovery action, never credentials or provider error bodies. */
export function copilotNeedsReauthentication(connectionId = 'github-copilot'): boolean {
  const state = copilotState(connectionId)
  try {
    return (
      state.rejectedCredential !== null &&
      state.rejectedCredential === JSON.stringify(repo.getCopilotCredential(connectionId))
    )
  } catch {
    // A locked keychain is not fixed by signing in again.
    return false
  }
}

// ---- Vision helpers ----------------------------------------------------------

/** OpenAI-style multimodal content part. */
export type OpenAiContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

/** Strip the `data:<mime>;base64,` prefix, leaving raw base64. */
function base64Of(dataUrl: string): string {
  const comma = dataUrl.indexOf(',')
  return comma === -1 ? dataUrl : dataUrl.slice(comma + 1)
}

/** True if any message carries images (so we can flip on vision headers). */
export function messagesHaveImages(messages: ChatMessage[]): boolean {
  return messages.some((m) => !!m.images && m.images.length > 0)
}

/** OpenAI-compatible content: a plain string, or text + image_url parts. */
export function openAiContent(m: ChatMessage): string | OpenAiContentPart[] {
  if (!m.images || m.images.length === 0) return m.content
  const parts: OpenAiContentPart[] = []
  if (m.content) parts.push({ type: 'text', text: m.content })
  for (const img of m.images) parts.push({ type: 'image_url', image_url: { url: img.dataUrl } })
  return parts
}

/** Anthropic content blocks: a plain string, or text + base64 image blocks. */
function anthropicContent(m: ChatMessage): string | unknown[] {
  if (!m.images || m.images.length === 0) return m.content
  const blocks: unknown[] = []
  if (m.content) blocks.push({ type: 'text', text: m.content })
  for (const img of m.images) {
    blocks.push({
      type: 'image',
      source: { type: 'base64', media_type: img.mediaType, data: base64Of(img.dataUrl) }
    })
  }
  return blocks
}

/** Gemini parts: text plus inline_data image parts. */
function geminiParts(m: ChatMessage): unknown[] {
  const parts: unknown[] = []
  if (m.content) parts.push({ text: m.content })
  for (const img of m.images ?? []) {
    parts.push({ inline_data: { mime_type: img.mediaType, data: base64Of(img.dataUrl) } })
  }
  if (parts.length === 0) parts.push({ text: '' })
  return parts
}

/** Exchange the stored GitHub token for a short-lived Copilot token (cached). */
async function getCopilotToken(connectionId: string): Promise<CopilotToken> {
  const state = copilotState(connectionId)
  const stored = repo.getCopilotCredential(connectionId)
  if (!stored) {
    state.cache = null
    throw new Error('GitHub Copilot is not linked. Connect it in onboarding or Settings.')
  }
  let credential = stored
  const credentialKey = JSON.stringify(credential)
  if (state.cache?.credentialKey === credentialKey && state.cache.refreshAt > Date.now()) {
    return state.cache
  }
  if (state.refresh?.credentialKey === credentialKey) return state.refresh.promise

  // One renewal per credential: refresh tokens rotate and must not be spent twice.
  const pending = { credentialKey, promise: null! as Promise<CopilotToken> }
  pending.promise = (async () => {
    let renewed = false
    const renew = async (): Promise<void> => {
      const next = await refreshGitHubCredential(credential)
      if (!repo.updateCopilotCredential(credential, next, connectionId)) {
        throw new ModelHttpError(
          409,
          'GitHub Copilot authorization changed while refreshing. Try again.'
        )
      }
      credential = next
      pending.credentialKey = JSON.stringify(next)
      renewed = true
    }
    if (
      credential.refreshToken &&
      credential.expiresAt !== undefined &&
      credential.expiresAt - 60_000 <= Date.now()
    ) {
      await renew()
    }
    const exchange = (): Promise<Response> =>
      fetch(COPILOT_TOKEN_URL, {
        headers: {
          Authorization: `token ${credential.accessToken}`,
          Accept: 'application/json',
          ...COPILOT_EDITOR_HEADERS
        },
        signal: AbortSignal.timeout(15_000)
      })
    let startedAt = Date.now()
    let res = await exchange()
    if (res.status === 401 && credential.refreshToken && !renewed) {
      await res.body?.cancel().catch(() => undefined)
      await renew()
      startedAt = Date.now()
      res = await exchange()
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      if (res.status === 401) {
        throw new ModelHttpError(
          401,
          'GitHub rejected the saved authorization and it could not be renewed. Reconnect GitHub Copilot to continue.'
        )
      }
      if (res.status === 403) {
        throw new ModelHttpError(
          403,
          'GitHub denied Copilot access. Check your Copilot subscription and organization access policies.'
        )
      }
      throw new ModelHttpError(
        res.status,
        `Copilot token exchange failed (${res.status}). Try again.`
      )
    }
    const data = (await res.json().catch(() => {
      throw new ModelHttpError(502, 'GitHub returned an invalid Copilot token. Try again.')
    })) as {
      token?: string
      expires_at?: number
      refresh_in?: number
      endpoints?: { api?: string }
    }
    const serverTime = Date.parse(res.headers.get('date') ?? '')
    // Relative lifetime avoids repeatedly sending expired tokens when the local clock is wrong.
    const lifetime =
      (data?.expires_at ?? NaN) * 1000 - (Number.isFinite(serverTime) ? serverTime : startedAt)
    if (
      !data ||
      typeof data.token !== 'string' ||
      !data.token ||
      !Number.isFinite(lifetime) ||
      lifetime <= 0
    ) {
      throw new ModelHttpError(502, 'GitHub returned an invalid Copilot token. Try again.')
    }
    const refreshIn =
      Number.isFinite(data.refresh_in) && data.refresh_in! > 0 ? data.refresh_in! * 1000 : lifetime
    const token = {
      token: data.token,
      refreshAt: startedAt + Math.min(refreshIn, lifetime - Math.min(120_000, lifetime / 10)),
      credentialKey: pending.credentialKey,
      apiUrl: (data.endpoints?.api || COPILOT_API_URL).replace(/\/+$/, '')
    }
    if (
      state.refresh !== pending ||
      JSON.stringify(repo.getCopilotCredential(connectionId)) !== pending.credentialKey
    ) {
      throw new ModelHttpError(
        409,
        'GitHub Copilot authorization changed while refreshing. Try again.'
      )
    }
    state.cache = token
    state.rejectedCredential = null
    return token
  })()
  state.refresh = pending
  try {
    return await pending.promise
  } catch (error) {
    if (error instanceof ModelHttpError && error.status === 401 && state.refresh === pending) {
      state.rejectedCredential = pending.credentialKey
    }
    throw error
  } finally {
    if (state.refresh === pending) state.refresh = null
  }
}

/**
 * The account's GitHub OAuth token, renewed first if it has expired. Going
 * through the Copilot exchange spends the refresh token at most once, shared
 * with any concurrent inference, instead of racing it.
 */
export async function freshGitHubAccessToken(connectionId: string): Promise<string> {
  await getCopilotToken(connectionId)
  const credential = repo.getCopilotCredential(connectionId)
  if (!credential) throw new Error('GitHub Copilot is not linked.')
  return credential.accessToken
}

/** Drop the cached Copilot token so the next call re-exchanges it (used on a 401). */
export function invalidateCopilotToken(
  rejectedAuthorization?: string,
  connectionId = 'github-copilot'
): void {
  const state = copilotState(connectionId)
  if (!rejectedAuthorization || rejectedAuthorization === `Bearer ${state.cache?.token}`) {
    state.cache = null
  }
  if (!rejectedAuthorization) {
    state.refresh = null
    state.rejectedCredential = null
  }
}

/**
 * Run a request, and if GitHub Copilot rejects the short-lived token with a 401
 * ("IDE token expired"), drop the cached token, WAIT a beat, and retry a few
 * times. The rejection is usually a brief expiry / clock-skew race that a fresh
 * token clears once it has propagated. Aborts immediately if the turn is stopped.
 */
export async function withCopilotRetry(
  isCopilot: boolean,
  send: (recordAuthorization: (authorization: string) => void) => Promise<Response>,
  signal?: AbortSignal,
  connectionId = 'github-copilot'
): Promise<Response> {
  const state = copilotState(connectionId)
  const sessionKey = isCopilot ? repo.getCopilotSessionKey(connectionId) : null
  let authorization: string | undefined
  const recordAuthorization = (value: string): void => {
    authorization = value
  }
  let res = await send(recordAuthorization)
  for (let attempt = 0; isCopilot && res.status === 401 && attempt < 3; attempt++) {
    if (signal?.aborted) break
    invalidateCopilotToken(authorization, connectionId)
    await res.body?.cancel().catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt)) // 400ms, 800ms, 1.6s
    if (signal?.aborted) break
    if (repo.getCopilotSessionKey(connectionId) !== sessionKey) {
      throw new ModelHttpError(409, 'GitHub Copilot account changed during the request. Try again.')
    }
    res = await send(recordAuthorization)
  }
  if (
    isCopilot &&
    !signal?.aborted &&
    state.cache &&
    authorization === `Bearer ${state.cache.token}`
  ) {
    if (res.status === 401) state.rejectedCredential = state.cache.credentialKey
    else if (res.ok) state.rejectedCredential = null
  }
  return res
}

function copilotHeaders(token: string, vision = false): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...COPILOT_EDITOR_HEADERS,
    'Openai-Intent': 'conversation-panel',
    'X-GitHub-Api-Version': '2026-01-09',
    'X-Request-Id': randomUUID(),
    ...(vision ? { 'Copilot-Vision-Request': 'true' } : {})
  }
}

/** Discovery and inference must use the API host assigned to this account. */
export async function copilotEndpoint(
  path: '/models' | '/chat/completions' | '/responses',
  vision = false,
  connectionId = 'github-copilot'
): Promise<{ url: string; headers: Record<string, string> }> {
  const auth = await getCopilotToken(connectionId)
  return { url: `${auth.apiUrl}${path}`, headers: copilotHeaders(auth.token, vision) }
}

/**
 * Resolve the base URL for a provider, booting the CLIProxyAPI sidecar first for
 * any subscription-backed provider.
 *
 * The sidecar picks a free port on each start, so its stored base URL is only
 * ever a cache. `ensureCliProxy` is idempotent and returns the LIVE URL, which
 * is then written back - otherwise a restart that lands on a different port
 * would leave every request pointed at nothing. Both subscription providers
 * share the one process, so they resolve to the same live URL.
 */
async function resolveBaseUrl(providerId: string, stored: string | undefined): Promise<string> {
  if (!isCliProxyProvider(repo.getProviderSeedId(providerId))) {
    return (stored || 'https://api.openai.com/v1').replace(/\/+$/, '')
  }
  const connection = await prepareConnection(providerId)
  const live = connection.baseURL!
  if (live !== stored) repo.setProviderBaseUrl(providerId, live)
  return live.replace(/\/+$/, '')
}

/** Add the account routing prefix only at the wire boundary. */
export async function requestModel(providerId: string, model: string): Promise<string> {
  if (!isCliProxyProvider(repo.getProviderSeedId(providerId))) return model
  await prepareConnection(providerId)
  return routeModel(providerId, model)
}

/** TrustedRouter reports usage by app name; no other provider is sent it. */
function appHeaders(seedId: string): Record<string, string> {
  return seedId === 'trustedrouter' ? { 'X-Title': 'Roxy' } : {}
}

/** Resolve account credentials and the live OpenAI-compatible endpoint. */
export async function openaiEndpoint(
  providerId: string,
  opts: { vision?: boolean; responses?: boolean } = {}
): Promise<{ url: string; headers: Record<string, string> }> {
  if (repo.getProviderSeedId(providerId) === 'github-copilot') {
    return copilotEndpoint(
      opts.responses ? '/responses' : '/chat/completions',
      opts.vision,
      providerId
    )
  }
  const provider = repo.listConnectedProviders().find((p) => p.id === providerId)
  if (!provider) throw new Error(`Provider "${providerId}" is not connected.`)
  // The sidecar's own key is generated per install and can be regenerated, so
  // read it from the service rather than trusting a possibly-stale stored copy.
  const key = isCliProxyProvider(provider.seedId)
    ? await cliProxyKey()
    : repo.getProviderToken(providerId)
  const base = await resolveBaseUrl(providerId, provider.baseURL)
  return {
    url: opts.responses ? `${base}/responses` : `${base}/chat/completions`,
    headers: {
      'Content-Type': 'application/json',
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...appHeaders(provider.seedId)
    }
  }
}

/** Anthropic/Gemini thinking budget (tokens) per effort level. */
const THINK_BUDGET: Record<ReasoningEffort, number> = {
  none: 0,
  low: 2048,
  medium: 8192,
  high: 16384,
  xhigh: 32768,
  max: 49152
}

/**
 * Providers that accept the full Low->Max ladder.
 *
 * GitHub Copilot does because it is exactly what VS Code sends for Claude.
 * Roxy's own gateway does because it publishes a PER-MODEL ladder in its
 * catalog (`ModelInfo.reasoningEfforts`) that callers clamp against before we
 * get here - capping it again to `high` would silently discard a level the
 * model genuinely supports and the user explicitly picked.
 *
 * Everything else is a strict OpenAI-compatible endpoint that only knows
 * low/medium/high, where an extra level is a 400 rather than a nuance.
 */
const FULL_EFFORT_LADDER_PROVIDERS = new Set(['github-copilot', 'roxy'])

/**
 * OpenAI-style `reasoning_effort`, only when the model supports reasoning.
 * Clamps the ladder to what the provider accepts (see above).
 */
export function openAiReasoning(
  providerId: string,
  reasoning?: boolean,
  effort?: ReasoningEffort
): { reasoning_effort?: ReasoningEffort } {
  if (!reasoning || !effort) return {}
  if (effort === 'none' && !FULL_EFFORT_LADDER_PROVIDERS.has(repo.getProviderSeedId(providerId)))
    return {}
  if (
    !FULL_EFFORT_LADDER_PROVIDERS.has(repo.getProviderSeedId(providerId)) &&
    (effort === 'xhigh' || effort === 'max')
  ) {
    return { reasoning_effort: 'high' }
  }
  return { reasoning_effort: effort }
}

export interface StreamChatOptions {
  providerId: string
  model: string
  messages: ChatMessage[]
  signal: AbortSignal
  onDelta: (text: string) => void
  /** Whether the model supports reasoning (gates the reasoning params). */
  reasoning?: boolean
  reasoningEffort?: ReasoningEffort
  /** Effective context budget (tokens) — enables large-context headers. */
  contextLimit?: number
}

/** A permissive shape covering the SSE payloads of every wire we support. */
interface SseJson {
  error?: { code?: string; message?: string } | string | null
  choices?: { delta?: { content?: string } }[]
  type?: string
  delta?: { type?: string; text?: string }
  candidates?: { content?: { parts?: { text?: string }[] } }[]
}

/**
 * Stream a chat completion, invoking `onDelta` for each text chunk. Dispatches
 * on the provider's wire protocol: OpenAI-compatible (the default — ~44 of the
 * seed providers, plus GitHub Copilot), Anthropic, Google Gemini, and Azure
 * OpenAI. Bedrock (AWS SigV4) and Google Vertex (GCP ADC) need cloud-credential
 * signing and aren't wired up yet.
 */
export async function streamChat(opts: StreamChatOptions): Promise<void> {
  const { providerId, model, messages, signal, onDelta, reasoning, reasoningEffort, contextLimit } =
    opts

  // GitHub Copilot: exchange the GitHub token, then an OpenAI-compatible endpoint.
  if (repo.getProviderSeedId(providerId) === 'github-copilot') {
    const sessionKey = repo.getCopilotSessionKey(providerId)
    const { listModels } = await import('./models')
    const info = (await listModels(providerId)).find((entry) => entry.id === model)
    if (repo.getCopilotSessionKey(providerId) !== sessionKey) {
      throw new ModelHttpError(409, 'GitHub Copilot account changed during the request. Try again.')
    }
    const effort =
      reasoningEffort && info?.reasoningEfforts?.length
        ? clampReasoningEffort(reasoningEffort, info.reasoningEfforts)
        : undefined
    const outputLimit =
      info?.outputLimit && Number.isSafeInteger(info.outputLimit) && info.outputLimit > 0
        ? info.outputLimit
        : undefined
    const vision = messagesHaveImages(messages)
    const body = JSON.stringify({
      model,
      messages: messages.map((m) => ({ role: m.role, content: openAiContent(m) })),
      ...openAiReasoning('github-copilot', reasoning, effort),
      max_tokens: outputLimit,
      stream: true
    })
    const send = async (
      recordAuthorization: (authorization: string) => void
    ): Promise<Response> => {
      const { url, headers } = await copilotEndpoint('/chat/completions', vision, providerId)
      headers['X-Initiator'] = 'user'
      recordAuthorization(headers.Authorization)
      return fetch(url, {
        method: 'POST',
        headers,
        body,
        signal
      })
    }
    // Responses-only models (GPT-5.x) 400 on /chat/completions. Skip straight to
    // the Responses API once we've learned that for this model; otherwise try
    // chat and fall back on that specific error. Claude stays on chat throughout.
    if (
      !(
        info?.supportedEndpoints?.includes('/responses') &&
        !info.supportedEndpoints.includes('/chat/completions')
      ) &&
      !isResponsesOnly(providerId, model)
    ) {
      const res = await withCopilotRetry(true, send, signal, providerId)
      if (res.ok) {
        let emitted = false
        await readSse(res, (j) =>
          emitOpenAi(j, (text) => {
            emitted = true
            onDelta(text)
          })
        )
        if (!emitted) throw new Error('GitHub Copilot returned an empty response. Try again.')
        return
      }
      const errBody = await res.text().catch(() => '')
      if (!isChatUnsupported(res.status, errBody)) {
        throw new ModelHttpError(
          res.status,
          `Model request failed (${res.status}). ${errBody.slice(0, 300)}`
        )
      }
      if (repo.getCopilotSessionKey(providerId) !== sessionKey) {
        throw new ModelHttpError(
          409,
          'GitHub Copilot account changed during the request. Try again.'
        )
      }
      markResponsesOnly(providerId, model)
    }
    return streamCopilotResponses({
      providerId,
      model,
      messages,
      vision,
      signal,
      onDelta,
      reasoning,
      reasoningEffort: effort,
      outputLimit
    })
  }

  const provider = repo.listConnectedProviders().find((p) => p.id === providerId)
  if (!provider) throw new Error(`Provider "${providerId}" is not connected.`)
  const key = isCliProxyProvider(provider.seedId)
    ? await cliProxyKey()
    : repo.getProviderToken(providerId)

  switch (provider.wire) {
    case 'anthropic':
      return streamAnthropic(
        provider.baseURL,
        key,
        model,
        messages,
        signal,
        onDelta,
        reasoning,
        reasoningEffort,
        contextLimit
      )
    case 'google':
      if (provider.auth === 'gcp-adc') {
        throw new Error(
          'Google Vertex (ADC) auth is not supported yet. Use the Gemini API-key provider.'
        )
      }
      return streamGemini(
        provider.baseURL,
        key,
        model,
        messages,
        signal,
        onDelta,
        reasoning,
        reasoningEffort
      )
    case 'azure':
      return streamAzure(
        provider.baseURL,
        key,
        model,
        messages,
        signal,
        onDelta,
        reasoning,
        reasoningEffort
      )
    case 'bedrock':
      throw new Error('Amazon Bedrock (AWS SigV4) is not supported yet.')
    default: {
      // openai + openai-chat: standard /chat/completions with a Bearer key. For
      // the Codex subscription this also boots the local sidecar and refreshes
      // its (per-start) port.
      const base = await resolveBaseUrl(providerId, provider.baseURL)
      const routedModel = await requestModel(providerId, model)
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
          ...appHeaders(provider.seedId)
        },
        body: JSON.stringify({
          model: routedModel,
          messages: messages.map((m) => ({ role: m.role, content: openAiContent(m) })),
          ...openAiReasoning(providerId, reasoning, reasoningEffort),
          stream: true
        }),
        signal
      })
      return readSse(res, (j) => emitOpenAi(j, onDelta))
    }
  }
}

/**
 * Stream a plain chat turn from Copilot's Responses API.
 *
 * Same job as the chat branch above, different wire: `input` instead of
 * `messages`, nested `reasoning.effort`, and semantic SSE events.
 */
async function streamCopilotResponses(opts: {
  providerId: string
  model: string
  messages: ChatMessage[]
  vision: boolean
  signal: AbortSignal
  onDelta: (t: string) => void
  reasoning?: boolean
  reasoningEffort?: ReasoningEffort
  outputLimit?: number
}): Promise<void> {
  const body = JSON.stringify({
    model: opts.model,
    input: toResponsesInput(
      opts.messages.map((m) => ({ role: m.role, content: openAiContent(m) }))
    ),
    ...toResponsesReasoning(opts.reasoning, opts.reasoningEffort),
    store: false,
    max_output_tokens: opts.outputLimit,
    stream: true
  })
  const send = async (recordAuthorization: (authorization: string) => void): Promise<Response> => {
    const { url, headers } = await copilotEndpoint('/responses', opts.vision, opts.providerId)
    headers['X-Initiator'] = 'user'
    recordAuthorization(headers.Authorization)
    return fetch(url, {
      method: 'POST',
      headers,
      body,
      signal: opts.signal
    })
  }
  const res = await withCopilotRetry(true, send, opts.signal, opts.providerId)
  return readResponsesSse(res, opts.onDelta, { model: opts.model, outputLimit: opts.outputLimit })
}

/** Read a Responses SSE body, forwarding text deltas. */
async function readResponsesSse(
  res: Response,
  onDelta: (t: string) => void,
  context: { model: string; outputLimit?: number }
): Promise<void> {
  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => '')
    throw new ModelHttpError(
      res.status,
      `Model request failed (${res.status}). ${body.slice(0, 300)}`
    )
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let emitted = false
  const finish = (): void => {
    if (!emitted) throw new Error('GitHub Copilot returned an empty response. Try again.')
  }
  const handleLine = (line: string): boolean => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) return false
    const payload = trimmed.slice(5).trim()
    if (payload === '[DONE]') return true
    let event: ResponsesEvent
    try {
      event = JSON.parse(payload) as ResponsesEvent
    } catch {
      return false
    }
    return applyResponsesEvent(
      event,
      {
        onText: (text) => {
          emitted = true
          onDelta(text)
        }
      },
      {
        ...context,
        requestId:
          res.headers.get('x-request-id') ?? res.headers.get('x-github-request-id') ?? undefined
      }
    )
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (handleLine(line)) return finish()
    }
  }
  buffer += decoder.decode()
  for (const line of buffer.split('\n')) {
    if (handleLine(line)) return finish()
  }
  finish()
}

function emitOpenAi(j: SseJson, onDelta: (t: string) => void): void {
  const delta = j.choices?.[0]?.delta?.content
  if (typeof delta === 'string' && delta.length > 0) onDelta(delta)
}

/** Anthropic Messages API (`/v1/messages`, x-api-key, system split out). */
async function streamAnthropic(
  baseURL: string | undefined,
  key: string | null,
  model: string,
  messages: ChatMessage[],
  signal: AbortSignal,
  onDelta: (t: string) => void,
  reasoning?: boolean,
  effort?: ReasoningEffort,
  contextLimit?: number
): Promise<void> {
  const base = (baseURL || 'https://api.anthropic.com').replace(/\/+$/, '')
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')
  const msgs = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role, content: anthropicContent(m) }))
  // Cap the thinking budget so max_tokens (budget + 4096) stays under Claude's
  // per-model output ceiling — xhigh/max would otherwise overshoot 32K models.
  const budget = reasoning && effort ? Math.min(THINK_BUDGET[effort], 24_000) : 0
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-api-key': key ?? '',
    'anthropic-version': '2023-06-01'
  }
  // Opt into Anthropic's 1M-token context beta when a large budget is chosen.
  if (contextLimit && contextLimit > 200_000) headers['anthropic-beta'] = 'context-1m-2025-08-07'
  const res = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      max_tokens: budget ? Math.max(4096, budget + 4096) : 4096,
      ...(system ? { system } : {}),
      ...(budget ? { thinking: { type: 'enabled', budget_tokens: budget } } : {}),
      messages: msgs,
      stream: true
    }),
    signal
  })
  return readSse(res, (j) => {
    if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta' && j.delta.text) {
      onDelta(j.delta.text)
    }
  })
}

/** Google Gemini (`:streamGenerateContent?alt=sse`, role 'model', systemInstruction). */
async function streamGemini(
  baseURL: string | undefined,
  key: string | null,
  model: string,
  messages: ChatMessage[],
  signal: AbortSignal,
  onDelta: (t: string) => void,
  reasoning?: boolean,
  effort?: ReasoningEffort
): Promise<void> {
  const base = (baseURL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '')
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')
  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: geminiParts(m) }))
  const url = `${base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(key ?? '')}`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents,
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      ...(reasoning && effort
        ? {
            generationConfig: {
              thinkingConfig: { thinkingBudget: Math.min(THINK_BUDGET[effort], 24_576) }
            }
          }
        : {})
    }),
    signal
  })
  return readSse(res, (j) => {
    const text = j.candidates?.[0]?.content?.parts?.[0]?.text
    if (typeof text === 'string' && text) onDelta(text)
  })
}

/** Azure OpenAI (deployment URL + api-key header; OpenAI body/stream). */
async function streamAzure(
  baseURL: string | undefined,
  key: string | null,
  model: string,
  messages: ChatMessage[],
  signal: AbortSignal,
  onDelta: (t: string) => void,
  reasoning?: boolean,
  effort?: ReasoningEffort
): Promise<void> {
  if (!baseURL) throw new Error('Azure OpenAI needs your resource endpoint set as the base URL.')
  const base = baseURL.replace(/\/+$/, '')
  // For Azure, `model` is the deployment name.
  const url = `${base}/openai/deployments/${encodeURIComponent(model)}/chat/completions?api-version=2024-06-01`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'api-key': key ?? '' },
    body: JSON.stringify({
      messages: messages.map((m) => ({ role: m.role, content: openAiContent(m) })),
      ...openAiReasoning('azure', reasoning, effort),
      stream: true
    }),
    signal
  })
  return readSse(res, (j) => emitOpenAi(j, onDelta))
}

/** Read an SSE body line-by-line, parsing each `data: {json}` (stops on `[DONE]`). */
async function readSse(res: Response, onJson: (json: SseJson) => void): Promise<void> {
  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => '')
    throw new Error(`Model request failed (${res.status}). ${body.slice(0, 300)}`)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  // Parse one SSE line; returns true on the `[DONE]` sentinel so the caller stops.
  const handleLine = (line: string): boolean => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) return false
    const payload = trimmed.slice(5).trim()
    if (payload === '[DONE]') return true
    let json: SseJson
    try {
      json = JSON.parse(payload) as SseJson
    } catch {
      // keep-alive lines / partial JSON
      return false
    }
    assertModelStreamEvent(json)
    onJson(json)
    return false
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (handleLine(line)) return
    }
  }
  // Drain the trailing buffer. Some providers (notably Copilot's Anthropic proxy)
  // close the socket right after the final `data:` frame with no trailing newline
  // or `[DONE]` sentinel — that last frame was still sitting in `buffer`, so the
  // reply lost its closing token(s) and looked "cut short". Flush the decoder too.
  buffer += decoder.decode()
  for (const line of buffer.split('\n')) {
    if (handleLine(line)) return
  }
}
