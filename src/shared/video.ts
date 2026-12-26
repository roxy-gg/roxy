import { ANIMATION_LENGTHS, animationGuidance, type AnimationEngineState } from './animation'
import type { EngineeringSchema } from './engineering-tools'

/** The two framings offered. A clip is composed for one; it is never cropped into the other. */
export const VIDEO_FORMATS = {
  horizontal: '16:9',
  vertical: '9:16'
} as const
export type VideoFormat = keyof typeof VIDEO_FORMATS

export const DEFAULT_VIDEO_MODEL = 'google/gemini-omni-1.2-flash'
export const VIDEO_PROMPT_LIMIT = 8000

/** Animation renders locally for free; generative clips are billed by OpenRouter. */
export const VIDEO_MODES = ['animation', 'generative'] as const
export type VideoMode = (typeof VIDEO_MODES)[number]

/** What every generation uses unless the user's request says otherwise. */
export interface VideoPreferences {
  enabled: boolean
  /** The method used when the request does not clearly call for the other one. */
  mode: VideoMode
  format: VideoFormat
  /** Seconds for an animated video; `duration` is a generated clip's. */
  animationLength: number
  model: string
  resolution: string
  duration: number
  audio: boolean
}

export interface VideoModel {
  id: string
  name: string
  resolutions: string[]
  durations: number[]
  /** `toggle` models accept generate_audio; the others decide for themselves. */
  audio: 'toggle' | 'always' | 'never'
  pricing: Record<string, string>
}

export interface VideoRequest {
  prompt: string
  model: string
  modelName: string
  format: VideoFormat
  resolution: string
  duration: number
  audio: boolean
  /** USD, or null when the catalog's pricing is in a shape we do not understand. */
  estimate: number | null
}

export interface VideoConfirmation extends VideoRequest {
  id: string
}

export type VideoError = 'invalid' | 'permission' | 'busy' | 'runtime'
export type VideoResult = { ok: true } | { ok: false; error: VideoError }

export interface VideoState {
  preferences: VideoPreferences
  engine: AnimationEngineState
  /** An OpenRouter account with a saved key is connected. */
  connected: boolean
  models: VideoModel[]
  catalogError: boolean
  /** Paid generations waiting for the user, oldest first. */
  confirmations: VideoConfirmation[]
}

export function videoPreferences(value: unknown): VideoPreferences {
  const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    enabled: v.enabled === true,
    mode: v.mode === 'generative' ? 'generative' : 'animation',
    animationLength: (ANIMATION_LENGTHS as readonly unknown[]).includes(v.animationLength)
      ? Number(v.animationLength)
      : 15,
    format: v.format === 'vertical' ? 'vertical' : 'horizontal',
    model:
      typeof v.model === 'string' && /^[\w.-]+\/[\w.:-]+$/.test(v.model)
        ? v.model
        : DEFAULT_VIDEO_MODEL,
    resolution:
      typeof v.resolution === 'string' && /^\d{1,4}[pK]$/.test(v.resolution)
        ? v.resolution
        : '1080p',
    duration:
      Number.isInteger(v.duration) && Number(v.duration) >= 1 && Number(v.duration) <= 120
        ? Number(v.duration)
        : 6,
    audio: v.audio !== false
  }
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

const lines = (resolution: string): number =>
  resolution.endsWith('K')
    ? ({ 1: 1024, 2: 1440 }[parseInt(resolution)] ?? 2160)
    : parseInt(resolution)

/** Keep only text-to-video models that can frame both formats. */
export function videoModels(raw: unknown): VideoModel[] {
  const data = (raw as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return []
  return data
    .flatMap((item): VideoModel[] => {
      if (!item || typeof item !== 'object') return []
      const m = item as Record<string, unknown>
      const aspects = strings(m.supported_aspect_ratios)
      const resolutions = strings(m.supported_resolutions).sort((a, b) => lines(a) - lines(b))
      // Some models list -1 for "let the model decide", which cannot be priced.
      const durations = (Array.isArray(m.supported_durations) ? m.supported_durations : [])
        .filter((d): d is number => Number.isInteger(d) && d > 0)
        .sort((a, b) => a - b)
      const required = strings(m.required_input_modalities)
      if (
        typeof m.id !== 'string' ||
        !Object.values(VIDEO_FORMATS).every((aspect) => aspects.includes(aspect)) ||
        !resolutions.length ||
        !durations.length ||
        required.some((modality) => modality !== 'text')
      )
        return []
      const output = Array.isArray(m.output_modalities) ? m.output_modalities : []
      const toggle = output.some(
        (o) =>
          !!(o as { supported_parameters?: object })?.supported_parameters &&
          'generate_audio' in (o as { supported_parameters: object }).supported_parameters
      )
      return [
        {
          id: m.id,
          name: typeof m.name === 'string' ? m.name : m.id,
          resolutions,
          durations,
          audio: m.generate_audio !== true ? 'never' : toggle ? 'toggle' : 'always',
          pricing: Object.fromEntries(
            Object.entries((m.pricing_skus ?? {}) as Record<string, unknown>).map(([k, v]) => [
              k,
              String(v)
            ])
          )
        }
      ]
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** The nearest values a model really supports, so saved defaults survive a model change. */
export function fitVideoSettings(
  model: VideoModel,
  wanted: Pick<VideoPreferences, 'resolution' | 'duration' | 'audio'>
): Pick<VideoPreferences, 'resolution' | 'duration' | 'audio'> {
  const nearest = <T>(values: T[], distance: (value: T) => number): T =>
    values.reduce((best, value) => (distance(value) < distance(best) ? value : best))
  return {
    resolution: nearest(model.resolutions, (r) => Math.abs(lines(r) - lines(wanted.resolution))),
    duration: nearest(model.durations, (d) => Math.abs(d - wanted.duration)),
    audio: model.audio === 'toggle' ? wanted.audio : model.audio === 'always'
  }
}

/**
 * Approximate price in USD for one clip.
 *
 * OpenRouter publishes SKUs per provider, not one schema: dollars or cents per
 * second, optionally split by audio and resolution, or Seedance's video tokens.
 * Anything else returns null so the UI says "unknown" instead of inventing a number.
 */
export function estimateVideoCost(
  model: VideoModel,
  { resolution, duration, audio }: Pick<VideoPreferences, 'resolution' | 'duration' | 'audio'>
): number | null {
  const r = resolution.toLowerCase()
  const price = (...keys: string[]): number | null => {
    for (const key of keys) {
      const value = Number(model.pricing[key])
      if (key in model.pricing && Number.isFinite(value) && value >= 0) return value
    }
    return null
  }
  const sound = audio ? 'with_audio' : 'without_audio'
  const dollars = price(
    `duration_seconds_${sound}_${r}`,
    `duration_seconds_${sound}`,
    `duration_seconds_${r}`,
    'duration_seconds'
  )
  if (dollars !== null) return dollars * duration
  const cents = price(
    `cents_per_video_output_second_${r}`,
    `cents_per_second_output_${r}`,
    // Quality is left to the provider, so quote the dearer tier.
    `cents_per_second_output_high_${r}`,
    'cents_per_second_output'
  )
  if (cents !== null) return (cents * duration) / 100
  const token = price(
    `video_tokens_${r}`,
    audio ? 'video_tokens' : 'video_tokens_without_audio',
    'video_tokens'
  )
  if (token === null) return null
  // Seedance bills width x height x 24fps x seconds / 1024; both formats have equal area.
  const short = lines(resolution)
  return ((short * Math.round((short * 16) / 9) * 24 * duration) / 1024) * token
}

/** Merge a call with the saved defaults. Explicit but unsupported values fail with the valid ones. */
export function resolveVideoRequest(
  input: Record<string, unknown>,
  preferences: VideoPreferences,
  models: VideoModel[]
): { ok: true; request: VideoRequest } | { ok: false; message: string } {
  const fail = (message: string): { ok: false; message: string } => ({ ok: false, message })
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!prompt) return fail('prompt is required.')
  if (prompt.length > VIDEO_PROMPT_LIMIT)
    return fail(`prompt must be at most ${VIDEO_PROMPT_LIMIT} characters.`)
  const format = input.format ?? preferences.format
  if (typeof format !== 'string' || !Object.hasOwn(VIDEO_FORMATS, format))
    return fail('format must be horizontal or vertical.')
  const id = input.model ?? preferences.model
  const model = models.find((m) => m.id === id)
  if (!model)
    return fail(
      `Video model ${String(id)} is unavailable. Available: ${models.map((m) => m.id).join(', ')}.`
    )
  if (input.resolution !== undefined && !model.resolutions.includes(String(input.resolution)))
    return fail(`${model.id} supports these resolutions: ${model.resolutions.join(', ')}.`)
  if (input.duration !== undefined && !model.durations.includes(Number(input.duration)))
    return fail(`${model.id} supports these durations in seconds: ${model.durations.join(', ')}.`)
  if (input.audio !== undefined && typeof input.audio !== 'boolean')
    return fail('audio must be a boolean.')
  const settings = fitVideoSettings(model, {
    resolution: String(input.resolution ?? preferences.resolution),
    duration: Number(input.duration ?? preferences.duration),
    audio: (input.audio as boolean | undefined) ?? preferences.audio
  })
  if (input.audio !== undefined && input.audio !== settings.audio)
    return fail(`${model.id} ${model.audio === 'always' ? 'always' : 'never'} generates audio.`)
  return {
    ok: true,
    request: {
      prompt,
      model: model.id,
      modelName: model.name,
      format: format as VideoFormat,
      ...settings,
      estimate: estimateVideoCost(model, settings)
    }
  }
}

/** The provider's wire body. `generate_audio` is only sent to models that declare it. */
export function videoBody(request: VideoRequest, model: VideoModel): Record<string, unknown> {
  return {
    model: request.model,
    prompt: request.prompt,
    aspect_ratio: VIDEO_FORMATS[request.format],
    resolution: request.resolution,
    duration: request.duration,
    ...(model.audio === 'toggle' ? { generate_audio: request.audio } : {})
  }
}

export const VIDEO_SCHEMAS: EngineeringSchema[] = [
  {
    type: 'function',
    function: {
      name: 'video_generate',
      description:
        'Generate ONE paid AI video clip from a text prompt and save it as an MP4 in the workspace. Roxy shows the user the prompt, settings and estimated cost and waits for approval before spending. Takes several minutes. Omit every optional argument unless the user asked for that value in this request; saved defaults apply.',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'The finished, production-ready shot description.',
            maxLength: VIDEO_PROMPT_LIMIT
          },
          name: { type: 'string', description: 'Two to five words used for the file name.' },
          format: {
            type: 'string',
            enum: Object.keys(VIDEO_FORMATS),
            description: 'horizontal is 16:9, vertical is 9:16.'
          },
          duration: { type: 'integer', description: 'Seconds.' },
          resolution: { type: 'string', description: 'For example 720p, 1080p or 4K.' },
          audio: { type: 'boolean' },
          model: { type: 'string', description: 'OpenRouter video model id.' }
        },
        required: ['prompt'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'video_download',
      description:
        'Wait for and save a clip that video_generate already submitted, using its job id. Use after an interruption or timeout. Never creates a new paid generation.',
      parameters: {
        type: 'object',
        properties: {
          job_id: { type: 'string' },
          name: { type: 'string', description: 'Two to five words used for the file name.' }
        },
        required: ['job_id'],
        additionalProperties: false
      }
    }
  }
]

/** Model-facing, so deliberately English and not in the locale catalogs. */
export function videoGuidance(p: VideoPreferences, engineReady: boolean): string | undefined {
  if (!p.enabled) return undefined
  const framing =
    p.format === 'vertical'
      ? 'vertical 9:16: tight framing, one centered subject, push-ins and vertical moves; keep the top and bottom edges clear'
      : 'horizontal 16:9: wider staging, depth, lateral moves and room for several subjects'
  return `<video-generation>
The user enabled AI Video. There are two methods, and their default is ${p.mode === 'animation' ? 'ANIMATION' : 'GENERATIVE'}. Use the default unless the request clearly needs the other: realistic people, places or filmed footage need generative; readable text, shapes, charts, logos or interfaces need animation. Say which method you chose when it is not the default.
${engineReady ? animationGuidance(p.format, p.animationLength, p.audio) : 'Animated videos are not available yet: the engine must be installed in Settings > AI Video. Say so when the request needs animation; do not install it yourself or silently switch to a paid clip.'}
Generated clips (video_generate): realistic footage from OpenRouter, billed per clip.
Saved defaults: ${p.format} format, ${p.duration}s, ${p.resolution}, audio ${p.audio ? 'on' : 'off'}, model ${p.model}. Do not ask about these and do not pass them. Pass one only when the request itself names a different value (for example "vertical", "TikTok", "Reels" or "Shorts" mean vertical; "YouTube" or "widescreen" mean horizontal).
Turn the request into one professional shot before calling. Keep every detail the user gave and add only what is missing: subject and wardrobe, one clear action that fits the duration, setting, shot size and lens, one camera move, lighting and time of day, palette and texture, and sound. Describe what is visible, not adjectives such as "professional" or "cinematic" alone.
Default composition is ${framing}. Recompose if the request changes the format.
One call is one continuous shot. For a longer piece, propose the shot list and its count first, because each shot is billed separately.
Avoid on-screen text, logos and captions; generated text is usually malformed.
Do not use this for editing existing footage, for code that plays video, or unless the user wants a generated clip.
If the user declines, or a call fails after submission, stop and report it. Never resubmit automatically; use video_download with the job id to recover a submitted clip.
Give the user the saved path and the cost. You cannot see the result, so do not claim how it looks.
</video-generation>`
}

/** A safe, readable file stem. Accents fold to ASCII; everything else becomes a dash. */
export function videoFileStem(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48)
      .replace(/-+$/, '') || 'video'
  )
}
