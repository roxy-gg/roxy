import { z } from 'zod'

export const BLOCK_REVISION = 'eb053344781fdfb97284d41c5232dba9d19a8a85'
export const blockStages = ['engine', 'python', 'media', 'blender', 'test'] as const
export type BlockStage = (typeof blockStages)[number]
export const blockFormats = ['skit', 'in_this_world'] as const
export type BlockFormat = (typeof blockFormats)[number]
export const blockSelection = z
  .array(z.enum(blockFormats))
  .max(2)
  .refine((ids) => new Set(ids).size === ids.length)
export interface BlockSetup {
  supported: boolean
  checks: Record<BlockStage, boolean>
  stage?: BlockStage
  failed?: BlockStage
  studio: boolean
}
const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,23}$/)
const color = z.string().regex(/^#[a-f0-9]{6}$/i)
const face = z.enum([
  'smile',
  'grin',
  'o',
  'worry',
  'sheepish',
  'neutral',
  'angry',
  'sad',
  'smug',
  'scream',
  'joy',
  'cry',
  'scared',
  'confused',
  'disgust',
  'laugh'
])
const point = z
  .array(z.number().min(-30).max(30))
  .length(2)
  .describe('Ground position [x,y] in studs. Start near [0,-3]; allow 4 studs between actors.')
const beat = z.strictObject({
  t: z.number().nonnegative().describe('Seconds from scene start, in ascending order.'),
  who: name,
  face: face.optional(),
  pose: z
    .enum([
      'idle',
      'wave_R',
      'point_R',
      'point_L',
      'shrug',
      'cheer',
      'shock',
      'angry',
      'proud',
      'sad',
      'hands_up',
      'think_R',
      'facepalm_R',
      'talk_a',
      'talk_b'
    ])
    .optional(),
  walk: z.array(point).min(1).max(6).optional(),
  jump: z.number().min(0.1).max(5).optional(),
  turn: z.number().min(-360).max(360).optional(),
  look: name.optional(),
  say: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe('Dialogue; use talk to specify its duration.'),
  talk: z.number().min(0.2).max(12).optional(),
  narrate: z
    .string()
    .trim()
    .min(1)
    .max(220)
    .optional()
    .describe('Narrator line for in_this_world. Allow enough time for speech.')
})
const scene = z.strictObject({
  set: z.strictObject({
    preset: z.enum([
      'classroom',
      'bedroom',
      'kitchen',
      'living_room',
      'store',
      'office',
      'school_hallway',
      'bathroom',
      'park',
      'street',
      'forest'
    ]),
    time: z.enum(['day', 'evening', 'night']).optional()
  }),
  seconds: z.number().min(1).max(30),
  cast: z
    .array(
      z.strictObject({
        name,
        at: point,
        yaw: z.number().min(-360).max(360).optional(),
        face: face.optional()
      })
    )
    .min(1)
    .max(6),
  beats: z.array(beat).min(1).max(90),
  shots: z
    .array(
      z.strictObject({
        t: z.number().nonnegative(),
        kind: z.enum(['wide', 'medium', 'close', 'full']),
        on: z.array(name).min(1).max(6)
      })
    )
    .min(1)
    .max(20)
    .optional()
})
export const blockStory = z.strictObject({
  title: z.string().trim().min(1).max(90),
  format: z.enum(blockFormats),
  header: z.string().max(90).optional(),
  mood: z.enum(['cheery', 'tense', 'chill', 'battle']).optional(),
  camera: z
    .enum(['static_wide', 'story_cuts', 'two_shot_react', 'follow_oneshot', 'punch_in'])
    .optional(),
  cast: z
    .array(
      z.strictObject({
        name,
        shirt: color,
        pants: color,
        skin: color.optional(),
        hair: color.optional(),
        hair_style: z.enum(['spiky', 'short', 'long', 'ponytail', 'bun', 'none']).optional(),
        face: face.optional()
      })
    )
    .min(1)
    .max(12),
  scenes: z.array(scene).min(1).max(18),
  voice: z
    .enum(['speech', 'blips', 'off'])
    .optional()
    .describe(
      'Windows installed system voice, synthesized dialogue blips, or captions only. Narration defaults to speech.'
    ),
  music: z.boolean().optional(),
  tier: z
    .enum(['draft', 'preview', 'mid'])
    .optional()
    .describe(
      'Default draft is quarter-size. Preview and mid use Cycles, half-size upscaled to target, and can take much longer.'
    ),
  width: z.number().int().min(256).max(3840).multipleOf(8).optional(),
  height: z.number().int().min(256).max(3840).multipleOf(8).optional(),
  fps: z.number().int().min(1).max(60).optional()
})
export type BlockStory = z.infer<typeof blockStory>
export function validateBlockStory(input: unknown, formats: readonly BlockFormat[]): BlockStory {
  const story = blockStory.parse(input)
  if (!formats.includes(story.format)) throw Error('Select this format in Animation Tools first')
  const names = new Set(story.cast.map((c) => c.name))
  if (names.size !== story.cast.length) throw Error('Cast names must be unique')
  if (story.scenes.reduce((sum, s) => sum + s.seconds, 0) > 180)
    throw Error('Maximum duration is 180 seconds')
  let narrated = false
  for (const s of story.scenes) {
    const present = new Set(s.cast.map((c) => c.name))
    if (present.size !== s.cast.length || s.cast.some((c) => !names.has(c.name)))
      throw Error('Check scene cast names')
    if (
      s.shots?.some(
        (shot, i) =>
          shot.on.some((n) => !present.has(n)) ||
          shot.t >= s.seconds ||
          (i === 0 ? shot.t !== 0 : shot.t <= s.shots![i - 1].t)
      )
    )
      throw Error('Check shot targets and timing; start at zero')
    for (const [i, b] of s.beats.entries()) {
      if (!present.has(b.who) || (b.look && !present.has(b.look)))
        throw Error('Beat actor or look target not in scene')
      if (b.t >= s.seconds || b.t + (b.talk ?? 0) > s.seconds || (i > 0 && b.t < s.beats[i - 1].t))
        throw Error('Keep beats ordered and inside the scene')
      if (b.narrate) {
        if (b.say || story.format === 'skit')
          throw Error('Use narrate only in narrator stories and separately from dialogue')
        narrated = true
      }
    }
  }
  if (story.format === 'in_this_world' && !narrated)
    throw Error('A narrator story needs at least one narrate beat')
  return story
}
export function blockSchemas(formats: BlockFormat[]) {
  const parameters = z.toJSONSchema(blockStory.extend({ format: z.enum(formats) }))
  delete parameters.$schema
  return ['block_story_preview', 'block_story_render'].map((name) => ({
    type: 'function' as const,
    function: {
      name,
      description:
        name === 'block_story_preview'
          ? 'Check an original NoCodeHack block-character story through Blender and return a draft frame per scene. Use before rendering.'
          : 'Render a checked block-character short locally with Blender, dialogue, captions, music, effects and editable JSON. Maximum 180 seconds. Defaults to portrait, saved FPS, draft tier.',
      parameters
    }
  }))
}
