import { z } from 'zod'

export const ALPINE_REVISION = '6f317821e63c1afcaac873d3973aebe5cab3b87d'
export const alpineStages = ['engine', 'python', 'graphics', 'media', 'doctor', 'test'] as const
export type AlpineStage = (typeof alpineStages)[number]
export const alpineFormats = ['tower', 'flight'] as const
export type AlpineFormat = (typeof alpineFormats)[number]
export const alpineSelection = z
  .array(z.enum(alpineFormats))
  .max(2)
  .refine((ids) => new Set(ids).size === ids.length)
export interface AlpineSetup {
  supported: boolean
  checks: Record<AlpineStage, boolean>
  stage?: AlpineStage
  failed?: AlpineStage
}

const rgb = z
  .string()
  .regex(/^#[a-fA-F0-9]{6}$/)
  .optional()
const vec = z.array(z.number().min(-100).max(100)).length(3)
const time = z.number().min(0).max(180)
const keyframe = z.strictObject({
  at: time,
  eye: vec,
  aim: vec,
  fov: z.number().min(12).max(100),
  bank: z.number().min(-60).max(60).optional()
})
const word = z.strictObject({ w: z.string().trim().min(1).max(70), s: time, e: time })
const character = z.strictObject({
  style: z.enum(['knit', 'plain', 'curl', 'swept']).optional(),
  skin: rgb,
  body: rgb,
  clothes: rgb,
  hair: rgb,
  hat: rgb,
  cheek: rgb,
  eyes: rgb,
  mouth: rgb
})
export const alpineProject = z.strictObject({
  preset: z.enum(alpineFormats),
  seconds: z.number().min(2).max(180),
  quality: z.enum(['draft', 'preview', 'final']).optional(),
  actor: character.optional(),
  cast: z
    .array(
      z.strictObject({
        actor: character,
        origin: vec,
        yaw: z.number().min(-3.15).max(3.15),
        action: z.enum(['stand', 'walk', 'run', 'wave']),
        start: time,
        end: time
      })
    )
    .max(5)
    .optional()
    .describe(
      'Original supporting actors in world coordinates; yaw in radians. Walkers travel forward, remain standing after end.'
    ),
  light: z.enum(['dawn', 'noon', 'dusk', 'night', 'alpine']).optional(),
  snow: z.boolean().optional(),
  seed: z.number().int().min(0).max(1000000).optional(),
  narration: z
    .string()
    .trim()
    .min(1)
    .max(3000)
    .optional()
    .describe('Local Windows voice script; word timings are generated. Allow time for speech.'),
  audio: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe(
      'Instead of narration, an existing workspace WAV, MP3 or M4A recording, up to 20 MiB.'
    ),
  words: z
    .array(word)
    .max(800)
    .optional()
    .describe(
      'Optional ordered caption words with s and e in seconds; use with audio or captions alone.'
    ),
  music: z.number().min(0).max(1).optional(),
  beats: z
    .array(
      z.strictObject({
        at: time,
        gesture: z.enum(['rest', 'point', 'cheer', 'wave', 'ski']).optional(),
        expression: z
          .enum(['neutral', 'smile', 'surprised', 'squint', 'determined', 'blink', 'sad'])
          .optional(),
        turn: z.number().min(-1.5).max(1.5).optional(),
        effect: z
          .enum(['step', 'click', 'pass', 'thump', 'chime', 'wind', 'ski', 'crack', 'rumble'])
          .optional()
      })
    )
    .max(96)
    .optional(),
  shots: z
    .array(z.strictObject({ keys: z.array(keyframe).min(2).max(32) }))
    .max(24)
    .optional()
    .describe(
      'Optional camera overrides. Absolute seconds, begin at 0, Y up, +Z forward. Hero height ~3 at origin; flight travels z -7.5 to 7.5. Omit for automatic camera.'
    ),
  props: z
    .array(
      z.strictObject({
        start: time,
        end: time,
        from: vec,
        to: vec,
        size: z.array(z.number().positive().max(25)).length(3),
        shape: z.enum(['box', 'ball']),
        material: z.enum(['wood', 'snow', 'brass', 'red', 'navy', 'light']),
        spin: z.number().min(-50).max(50).optional()
      })
    )
    .max(32)
    .optional(),
  stills: z
    .array(time)
    .min(1)
    .max(12)
    .optional()
    .describe('Preview frame times. Defaults to four points across the story.')
})
export function validateAlpine(input: unknown, selected: AlpineFormat[]) {
  const p = alpineProject.parse(input)
  if (!selected.includes(p.preset))
    throw Error('Select the requested Animation Engine preset first')
  if (p.narration && (p.audio || p.words?.length))
    throw Error('Use narration alone, or a recording with explicit caption timings')
  if (p.words?.some((w, i, a) => w.s >= w.e || w.e > p.seconds || (i > 0 && w.s < a[i - 1].e)))
    throw Error('Word timings must be ordered, non-overlapping and within the short')
  if (
    p.beats?.some((beat, i, a) => beat.at >= p.seconds || (i > 0 && beat.at <= a[i - 1].at)) ||
    p.stills?.some((t) => t > p.seconds) ||
    p.props?.some((prop) => prop.start >= prop.end || prop.end > p.seconds)
  )
    throw Error('Check beat order, prop and preview timings')
  if (p.cast?.some((c) => c.start >= c.end || c.end > p.seconds))
    throw Error('Keep cast movement inside the short')
  let last = -1
  for (const [i, shot] of (p.shots ?? []).entries()) {
    const start = shot.keys[0].at
    if ((i === 0 && start !== 0) || start < last || p.seconds - start < 0.2)
      throw Error('Start the first shot at zero; shots cannot overlap')
    for (const [j, k] of shot.keys.entries()) {
      if (
        (j > 0 && k.at - last < 0.05) ||
        k.at > p.seconds ||
        Math.hypot(k.eye[0] - k.aim[0], k.eye[2] - k.aim[2]) < 0.01
      )
        throw Error('Camera keys require increasing times and a nonvertical view')
      last = k.at
    }
  }
  return { ...p, quality: p.quality ?? 'draft' }
}
export const alpineGuides = [
  'storytelling',
  'voice',
  'direction',
  'generation',
  'review',
  'characters',
  'scene'
] as const
export type AlpineCall = 'alpine_guide' | 'alpine_preview' | 'alpine_render'
export function alpineSchemas(selected: AlpineFormat[], guidance: boolean) {
  const parameters = z.toJSONSchema(alpineProject.extend({ preset: z.enum(selected) }))
  delete parameters.$schema
  return [
    {
      name: 'alpine_preview',
      description:
        'Render a contact sheet for an original NoCodeHack ModernGL short. Use before rendering a full movie.',
      parameters
    },
    {
      name: 'alpine_render',
      description:
        'Render and check a 30 fps portrait NoCodeHack short, with an editable project, audio, captions and review sheet. Use draft 540p by default, preview 1080p or final 4K when requested.',
      parameters
    },
    ...(guidance
      ? [
          {
            name: 'alpine_guide',
            description:
              'Read the engine production guides for story, narration, camera, scene creation and review. Reference only.',
            parameters: {
              type: 'object',
              properties: {
                topic: { type: 'string', enum: alpineGuides },
                offset: { type: 'integer', minimum: 0 }
              },
              required: ['topic']
            }
          }
        ]
      : [])
  ].map((fn) => ({ type: 'function' as const, function: fn }))
}
