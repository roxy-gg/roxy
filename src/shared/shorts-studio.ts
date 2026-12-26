import { z } from 'zod'

export const SHORTS_REVISION = '63b9d9f9f1d3b43b1cd6a882bb12efff76cc15ee'
export const shortPresets = {
  'cut-the-rope': {
    skill: 'cartoon-3d-short',
    direction:
      'Demonstrate a mechanical failure, cut to a close-up, then reveal a surprising safety mechanism.'
  },
  'invented-electricity': {
    skill: 'cartoon-3d-short',
    direction:
      'Build a chain of experiments. Escalate sparks and use a light switching on as the payoff.'
  },
  'saved-by-the-stink': {
    skill: 'cartoon-3d-short',
    direction:
      'Open on an odd clue. Let seemingly bad luck reverse the outcome. Use a calendar to compress time.'
  },
  'invented-lighthouse': {
    skill: 'cartoon-3d-short',
    direction: 'Stage a coastal problem, successive failed inventions and a final sweeping beacon.'
  },
  'mc-upgrade-rumah': {
    skill: 'minecraft-shorts',
    direction:
      'One original voxel building evolves through escalating upgrades. Revisit the same angle at each stage.'
  },
  'mc-jatuh-1000-block': {
    skill: 'minecraft-shorts',
    direction:
      'A falling experiment with rapid changes of altitude. Test successive hypotheses and show the landing.'
  },
  'mc-babies-are-mined': {
    skill: 'minecraft-story',
    direction:
      'Establish a strange rule in an original town, escalate consequences in the mine and loop back to the opening.'
  },
  'mc-menghentikan-petir': {
    skill: 'minecraft-shorts',
    direction:
      'Stage a storm over an original voxel tower. Each defensive measure creates the next problem.'
  }
} as const
export type ShortId = keyof typeof shortPresets
export const shortIds = Object.keys(shortPresets) as ShortId[]
export type InstallStep = 'runtime' | 'studio' | 'packages' | 'browser' | 'test'
export const shortSelection = z
  .array(z.enum(shortIds))
  .max(shortIds.length)
  .refine((ids) => new Set(ids).size === ids.length)
const color = z.string().regex(/^#[a-fA-F0-9]{6}$/)
const vector = z.array(z.number().min(-50).max(50)).length(3)
const prop = z.strictObject({
  shape: z.enum(['box', 'drum', 'cone', 'ball']),
  color,
  from: vector,
  to: vector,
  size: z.array(z.number().positive().max(20)).length(3),
  spin: z.number().min(-10).max(10).optional()
})
const scene = z.strictObject({
  preset: z.enum(shortIds),
  seconds: z.number().min(1).max(30),
  title: z.string().max(60).optional(),
  camera: z.enum(['orbit', 'push', 'pan', 'fixed']).optional(),
  actor: z.boolean().optional(),
  sky: color.optional(),
  accent: color.optional(),
  props: z
    .array(prop)
    .max(64)
    .optional()
    .describe(
      'Animated 3D props. XYZ in world units, Y up, origin at screen center. Keep x within +/-1.8, y within +/-3. Spin in turns.'
    )
})
const word = z.strictObject({
  text: z.string().min(1).max(48),
  start: z.number().nonnegative(),
  end: z.number().positive()
})
export const shortProject = z.strictObject({
  scenes: z.array(scene).min(1).max(48).describe('Original scenes, maximum 180 seconds total.'),
  words: z
    .array(word)
    .max(800)
    .optional()
    .describe(
      'Ordered, non-overlapping word or short phrase timings in seconds from the beginning of the short.'
    ),
  green: z
    .boolean()
    .optional()
    .describe('Render just the captions on chroma green without narration.'),
  audio: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe('Optional existing project-relative narration file (.wav, .mp3, .m4a), max 20 MiB.'),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  fps: z.number().int().optional()
})

export function shortsSchemas(ids: ShortId[], guidance: boolean) {
  const schema = z.toJSONSchema(
    shortProject.extend({
      scenes: shortProject.shape.scenes.element
        .extend({ preset: z.enum(ids) })
        .array()
        .min(1)
        .max(48)
    })
  )
  delete schema.$schema
  const tools = [
    {
      name: 'shorts_preview',
      description:
        'Preview the midpoint of an original Remotion short as a PNG. Defaults to saved export size oriented vertically.',
      parameters: schema
    },
    {
      name: 'shorts_render',
      description:
        'Produce an original local H.264 MP4 with Three.js and Remotion, plus editable short.json. Uses saved FPS and portrait dimensions unless overridden.',
      parameters: schema
    }
  ]
  return [
    ...tools,
    ...(guidance
      ? [
          {
            name: 'shorts_guide',
            description:
              'Read the selected Shorts Studio skill or word-synced captions guide. Use offset for the next page.',
            parameters: {
              type: 'object',
              properties: {
                preset: { type: 'string', enum: [...ids, 'captions'] },
                offset: { type: 'integer', minimum: 0 }
              },
              required: ['preset']
            }
          }
        ]
      : [])
  ].map((fn) => ({ type: 'function' as const, function: fn }))
}
