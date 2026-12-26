import { app, BrowserWindow, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { ANIMATION_SCHEMAS } from '../../shared/animation'
import type { EngineeringSchema } from '../../shared/engineering-tools'
import { CHANNELS } from '../../shared/ipc'
import type { ToolResult } from '../../shared/types'
import {
  resolveVideoRequest,
  VIDEO_SCHEMAS,
  videoBody,
  videoFileStem,
  videoGuidance,
  videoModels,
  videoPreferences,
  type VideoConfirmation,
  type VideoModel,
  type VideoPreferences,
  type VideoRequest,
  type VideoResult,
  type VideoState
} from '../../shared/video'
import { getProviderToken, listConnectedProviders } from '../db/repo'
import {
  animationState,
  cancelAnimationInstall,
  installAnimationEngine,
  onAnimationChange,
  runAnimationTool,
  scanAnimationEngine,
  shutdownAnimation
} from './animation'
import { placeVideo } from './video-files'

const ORIGINS = ['https://openrouter.ai', 'https://eu.openrouter.ai', 'https://us.openrouter.ai']
const CATALOG_TTL = 60 * 60_000
const CONFIRM_TIMEOUT = 15 * 60_000
const JOB_TIMEOUT = 30 * 60_000
const POLL_INTERVAL = 10_000

const root = (): string => join(app.getPath('userData'), 'video-tools')
let preferences = videoPreferences(null)
let initialized: Promise<void> | undefined
let models: VideoModel[] = []
let catalogAt = 0
let catalogError = false
let catalogLoad: Promise<void> | undefined
let stopping = false
let saving: Promise<unknown> = Promise.resolve()
const pending = new Map<
  string,
  { request: VideoConfirmation; answer: (approved: boolean) => void }
>()

function initialize(): Promise<void> {
  return (initialized ??= (async () => {
    try {
      preferences = videoPreferences(
        JSON.parse(await readFile(join(root(), 'preferences.json'), 'utf8'))
      )
    } catch {
      /* Default off. */
    }
    await scanAnimationEngine()
  })())
}

/** The catalog is public, so it loads before an account is connected and sends no key. */
async function loadCatalog(): Promise<void> {
  if (models.length && Date.now() - catalogAt < CATALOG_TTL) return
  await (catalogLoad ??= (async () => {
    try {
      const response = await fetch(`${ORIGINS[0]}/api/v1/videos/models`, {
        signal: AbortSignal.timeout(15_000)
      })
      const next = response.ok ? videoModels(await response.json()) : []
      if (!next.length) throw new Error('Video catalog unavailable')
      models = next
      catalogAt = Date.now()
      catalogError = false
    } catch {
      // A stale list is still usable; only an empty one is worth reporting.
      catalogError = !models.length
    } finally {
      catalogLoad = undefined
    }
  })())
}

/**
 * The OpenRouter account to bill. An account pointed at a custom endpoint is
 * skipped: its key belongs to that endpoint and must not be sent here.
 */
function account(): { id: string; origin: string } | undefined {
  for (const provider of listConnectedProviders()) {
    if (provider.seedId !== 'openrouter' || !provider.hasCredential || !provider.enabled) continue
    try {
      const { origin } = new URL(provider.baseURL || ORIGINS[0])
      if (ORIGINS.includes(origin)) return { id: provider.id, origin }
    } catch {
      /* Not a usable endpoint. */
    }
  }
  return undefined
}

function state(): VideoState {
  return {
    preferences: { ...preferences },
    engine: animationState(),
    connected: !!account(),
    models: structuredClone(models),
    catalogError,
    confirmations: [...pending.values()].map(({ request }) => ({ ...request }))
  }
}

function publish(): void {
  for (const window of BrowserWindow.getAllWindows())
    if (!window.isDestroyed()) window.webContents.send(CHANNELS.videoChanged, state())
}

function declineAll(): void {
  for (const { answer } of [...pending.values()]) answer(false)
}

async function persist(next: VideoPreferences): Promise<void> {
  await mkdir(root(), { recursive: true })
  await writeFile(join(root(), 'preferences.partial'), JSON.stringify(next))
  await rename(join(root(), 'preferences.partial'), join(root(), 'preferences.json'))
}

export async function resetVideoTools(): Promise<void> {
  await initialize()
  cancelAnimationInstall()
  declineAll()
  preferences = videoPreferences(null)
  await (saving = saving.catch(() => {}).then(() => persist(videoPreferences(null))))
  publish()
}

export function shutdownVideoTools(): void {
  stopping = true
  shutdownAnimation()
  declineAll()
}

export async function videoTurn(): Promise<{ schemas: EngineeringSchema[]; guidance?: string }> {
  await initialize()
  if (stopping || !preferences.enabled) return { schemas: [] }
  const { installed } = animationState()
  return {
    schemas: [...(installed ? ANIMATION_SCHEMAS : []), ...VIDEO_SCHEMAS],
    guidance: videoGuidance(preferences, installed)
  }
}

/** Enforced here rather than in the prompt: no approval from the window, no request is sent. */
function confirm(request: VideoRequest, signal?: AbortSignal): Promise<boolean> {
  if (stopping || signal?.aborted || !BrowserWindow.getAllWindows().length)
    return Promise.resolve(false)
  return new Promise((resolve) => {
    const id = randomUUID()
    const answer = (approved: boolean): void => {
      if (!pending.delete(id)) return
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      publish()
      resolve(approved)
    }
    const cancel = (): void => answer(false)
    const timer = setTimeout(cancel, CONFIRM_TIMEOUT)
    signal?.addEventListener('abort', cancel, { once: true })
    pending.set(id, { request: { ...request, id }, answer })
    publish()
  })
}

const asText = (value: unknown): string =>
  (typeof value === 'string'
    ? value
    : value && typeof (value as { message?: unknown }).message === 'string'
      ? (value as { message: string }).message
      : ''
  ).slice(0, 500)

async function errorText(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null
  return `HTTP ${response.status}${asText(body?.error) ? `: ${asText(body?.error)}` : ''}`
}

interface Job {
  status?: string
  error?: unknown
  usage?: { cost?: number }
}

/** Poll a submitted job and stream the finished clip into `<cwd>/videos`. */
async function collect(
  jobId: string,
  target: { id: string; origin: string },
  stem: string,
  cwd: string,
  onChunk?: (chunk: string) => void,
  signal?: AbortSignal
): Promise<ToolResult> {
  // Built from the id, never from the returned URLs, so the key only goes to OpenRouter.
  const url = `${target.origin}/api/v1/videos/${encodeURIComponent(jobId)}`
  const get = (path: string, timeout: number): Promise<Response> => {
    const token = getProviderToken(target.id)
    if (!token) throw new Error('The OpenRouter account was disconnected.')
    return fetch(url + path, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])])
    })
  }
  const recover = `Job ${jobId} was already submitted and may be billed. Recover it with video_download; do not generate it again.`
  const deadline = Date.now() + JOB_TIMEOUT
  let temp: string | undefined
  let last = ''
  try {
    let job: Job
    for (;;) {
      signal?.throwIfAborted()
      if (Date.now() > deadline)
        return { ok: false, output: `The video is still processing. ${recover}` }
      let response: Response | undefined
      try {
        response = await get('', 30_000)
      } catch (error) {
        signal?.throwIfAborted()
        if (!getProviderToken(target.id)) throw error
        // A dropped connection says nothing about the job; keep waiting for it.
      }
      if (response?.ok) {
        job = (await response.json().catch(() => ({}))) as Job
        if (job.status === 'completed') break
        if (['failed', 'cancelled', 'expired'].includes(job.status ?? ''))
          return {
            ok: false,
            output: `Video generation ${job.status}. ${asText(job.error)}`.trim()
          }
        if (job.status && job.status !== last) onChunk?.(`${(last = job.status)}\n`)
      } else if (response && response.status !== 429 && response.status < 500)
        return { ok: false, output: `${await errorText(response)}. ${recover}` }
      await delay(POLL_INTERVAL, undefined, { signal })
    }
    const response = await get('/content?index=0', 10 * 60_000)
    if (!response.ok || !response.body)
      return { ok: false, output: `Download failed, ${await errorText(response)}. ${recover}` }
    if (!/^(video\/|application\/octet-stream)/.test(response.headers.get('content-type') ?? ''))
      return { ok: false, output: `The download was not a video. ${recover}` }
    const directory = join(cwd, 'videos')
    await mkdir(directory, { recursive: true })
    temp = join(directory, `.${randomUUID()}.partial`)
    await pipeline(
      Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
      createWriteStream(temp, { flags: 'wx' })
    )
    const path = await placeVideo(temp, directory, stem)
    const cost = job.usage?.cost
    return {
      ok: true,
      output: [
        `Saved ${relative(cwd, path).replaceAll('\\', '/')}`,
        typeof cost === 'number' ? `Cost: US$${cost.toFixed(2)}` : 'Cost: not reported',
        `Job: ${jobId}`
      ].join('\n')
    }
  } catch (error) {
    return {
      ok: false,
      output: signal?.aborted
        ? `Stopped waiting. ${recover}`
        : `${error instanceof Error ? error.message : String(error)} ${recover}`
    }
  } finally {
    if (temp) await rm(temp, { force: true }).catch(() => {})
  }
}

export async function runVideoTool(
  name: string,
  input: Record<string, unknown>,
  cwd: string,
  onChunk?: (chunk: string) => void,
  signal?: AbortSignal
): Promise<ToolResult> {
  await initialize()
  const schema = [...ANIMATION_SCHEMAS, ...VIDEO_SCHEMAS].find(({ function: f }) => f.name === name)
  if (!schema || stopping || !preferences.enabled)
    return { ok: false, output: 'AI Video is turned off in Settings.' }
  const unknown = Object.keys(input).filter(
    (key) => !(key in (schema.function.parameters.properties as object))
  )
  if (unknown.length) return { ok: false, output: `Unknown arguments: ${unknown.join(', ')}.` }
  if (name.startsWith('animation_'))
    return runAnimationTool(name, input, cwd, { ...preferences }, onChunk, signal)
  const target = account()
  if (!target)
    return {
      ok: false,
      output: 'No OpenRouter account is connected. Ask the user to add one in Settings > Accounts.'
    }
  const title = typeof input.name === 'string' ? input.name : ''

  if (name === 'video_download') {
    const jobId = typeof input.job_id === 'string' ? input.job_id : ''
    if (!/^[\w-]{1,200}$/.test(jobId)) return { ok: false, output: 'Invalid job_id.' }
    return collect(jobId, target, videoFileStem(title), cwd, onChunk, signal)
  }

  await loadCatalog()
  if (!models.length)
    return { ok: false, output: 'The video model catalog is unavailable. Try again later.' }
  const resolved = resolveVideoRequest(input, preferences, models)
  if (!resolved.ok) return { ok: false, output: resolved.message }
  const { request } = resolved
  const model = models.find((m) => m.id === request.model)!

  onChunk?.('Waiting for approval in Roxy\n')
  if (!(await confirm(request, signal)))
    return { ok: false, output: 'Not approved. Nothing was submitted or charged.' }
  const token = getProviderToken(target.id)
  if (signal?.aborted || !preferences.enabled || stopping || !token)
    return { ok: false, output: 'Stopped before submission. Nothing was charged.' }

  let jobId: string
  try {
    // Stop is not wired to this request: aborting it could lose the id of a billed job.
    const response = await fetch(`${target.origin}/api/v1/videos`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(videoBody(request, model)),
      redirect: 'error',
      signal: AbortSignal.timeout(60_000)
    })
    if (!response.ok)
      return { ok: false, output: `OpenRouter rejected the request, ${await errorText(response)}` }
    const body = (await response.json()) as { id?: unknown }
    if (typeof body.id !== 'string' || !/^[\w-]{1,200}$/.test(body.id))
      throw new Error('OpenRouter returned no usable job id.')
    jobId = body.id
  } catch (error) {
    return {
      ok: false,
      output: `${error instanceof Error ? error.message : String(error)} The submission outcome is unknown and it may have been billed. Ask the user to check their OpenRouter activity; do not resubmit automatically.`
    }
  }
  onChunk?.(`Submitted job ${jobId}\n`)
  const stem = `${videoFileStem(title || request.prompt.slice(0, 40))}-${request.format}`
  return collect(jobId, target, stem, cwd, onChunk, signal)
}

export function registerVideoIpc(): void {
  onAnimationChange(publish)
  const trusted = (e: Electron.IpcMainInvokeEvent): boolean =>
    !!BrowserWindow.fromWebContents(e.sender) &&
    e.senderFrame === e.sender.mainFrame &&
    [
      process.env.ELECTRON_RENDERER_URL?.replace(/\/$/, '') + '/',
      pathToFileURL(join(__dirname, '../renderer/index.html')).href
    ].includes(e.sender.getURL().split('#')[0])
  ipcMain.handle(CHANNELS.videoState, async (e, catalog?: boolean): Promise<VideoState> => {
    if (!trusted(e)) throw new Error('Untrusted video settings request')
    await initialize()
    if (catalog === true) await loadCatalog()
    return state()
  })
  ipcMain.handle(
    CHANNELS.videoUpdate,
    async (e, patch: Partial<VideoPreferences>): Promise<VideoResult> => {
      if (!trusted(e)) return { ok: false, error: 'permission' }
      await initialize()
      if (stopping) return { ok: false, error: 'busy' }
      if (!patch || typeof patch !== 'object' || Array.isArray(patch))
        return { ok: false, error: 'invalid' }
      const merged = { ...preferences, ...patch }
      const next = videoPreferences(merged)
      // The parser drops or defaults anything malformed; a difference means bad input.
      if (
        Object.keys(merged).length !== Object.keys(next).length ||
        (Object.keys(next) as (keyof VideoPreferences)[]).some((key) => merged[key] !== next[key])
      )
        return { ok: false, error: 'invalid' }
      try {
        await (saving = saving.catch(() => {}).then(() => persist(next)))
        preferences = next
        if (!next.enabled) declineAll()
        return { ok: true }
      } catch {
        return { ok: false, error: 'runtime' }
      } finally {
        publish()
      }
    }
  )
  ipcMain.handle(CHANNELS.videoInstall, async (e) => {
    if (!trusted(e)) return
    await initialize()
    await installAnimationEngine()
  })
  ipcMain.handle(CHANNELS.videoInstallCancel, (e) => {
    if (trusted(e)) cancelAnimationInstall()
  })
  ipcMain.handle(CHANNELS.videoConfirm, (e, id: string, approved: boolean) => {
    if (trusted(e)) pending.get(id)?.answer(approved === true)
  })
}
