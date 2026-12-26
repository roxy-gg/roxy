import type { EngineeringSchema } from './engineering-tools'

/**
 * Animated videos: the agent writes an HTML composition and HyperFrames renders
 * it to MP4 on this computer. No per-clip cost, exact text, no realistic footage.
 */
export const ANIMATION_LENGTHS = [6, 10, 15, 20, 30, 45, 60] as const
export const ANIMATION_MAX_SECONDS = 180
export const ANIMATION_MAX_SCENES = 60

export type AnimationPhase = 'node' | 'ffmpeg' | 'packages' | 'browser' | 'testing'
export type AnimationError = 'download' | 'ffmpeg' | 'cancelled'
export interface AnimationEngineState {
  /** False where no managed runtime exists for this OS and CPU. */
  supported: boolean
  installed: boolean
  phase: AnimationPhase | null
  error: AnimationError | null
}

export const ANIMATION_SIZES = {
  horizontal: { width: 1920, height: 1080 },
  vertical: { width: 1080, height: 1920 }
} as const
type Format = keyof typeof ANIMATION_SIZES

/** Copied into every project so a composition never depends on the network. */
export const ANIMATION_FONTS = {
  Geist: 'geist',
  'Bricolage Grotesque': 'bricolage-grotesque',
  Fraunces: 'fraunces',
  Archivo: 'archivo'
} as const

/**
 * Picture sets the agent can place instead of drawing by hand. All allow commercial
 * use; the sources and licenses are written beside the pictures.
 */
export const ANIMATION_ART = {
  flat: { set: 'fluent-emoji-flat', about: 'flat color' },
  detailed: { set: 'noto', about: 'color with shading and detail' },
  twotone: { set: 'ph', about: 'outline with one fill color' },
  solid: { set: 'ph', about: 'solid silhouette' },
  line: { set: 'tabler', about: 'outline only' }
} as const
export type ArtStyle = keyof typeof ANIMATION_ART

const times = (description: string): Record<string, unknown> => ({
  type: 'array',
  items: { type: 'number' },
  maxItems: 200,
  description
})
const project = {
  type: 'string',
  description: 'Project folder returned by animation_start, for example videos/launch-teaser.'
}
const schema = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[]
): EngineeringSchema => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: { type: 'object', properties, required, additionalProperties: false }
  }
})

const SOUND_SOURCES = [
  'sfx-kit',
  'soundkit',
  'plinkfx',
  'jinglescript-sfx',
  'redeclipse-ambience',
  'sound-cc0'
]
export interface SoundEntry {
  name: string
  path: string
  category: string
  seconds: number
  sha256: string
}

/** Rows of the pinned catalog that are effects from collections with a named author. */
export function soundCatalog(csv: string): SoundEntry[] {
  return csv.split(/\r?\n/).flatMap((line) => {
    const [path, source, category, seconds, , , , sha256] = line.split(',')
    const order = SOUND_SOURCES.indexOf(source)
    if (
      order < 0 ||
      !/^sounds(?:\/[a-z0-9][a-z0-9_-]*)+\.(?:wav|ogg)$/i.test(path) ||
      path.includes('/music-beds/') ||
      // plinkfx ships four takes of each sound in two formats: one is enough.
      (source === 'plinkfx' && !path.endsWith('-1.wav')) ||
      // A few files carry a broken length, and nothing longer than a minute is an effect.
      !(Number(seconds) > 0 && Number(seconds) <= 60) ||
      !/^[0-9a-f]{64}$/.test(sha256 ?? '')
    )
      return []
    const file = path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.'))
    return [
      {
        name: `${source}:${source === 'plinkfx' ? file.slice(0, -2) : file}`,
        path,
        category,
        seconds: Number(seconds),
        sha256
      }
    ]
  })
}

/**
 * Recorded background music, CC0, from the same pinned catalog. The collection gives
 * only titles, so pace and energy were measured from the audio. `skip` passes a quiet intro.
 */
export const MUSIC_STYLES = ['calm', 'warm', 'playful', 'energetic', 'cinematic', 'night'] as const
export const ANIMATION_MUSIC: Record<
  string,
  { style: (typeof MUSIC_STYLES)[number]; about: string; skip?: number }
> = {
  'emotional-piano': { style: 'calm', about: 'sparse, slow piano' },
  'first-light-particles': { style: 'calm', about: 'soft, dark tone, gentle' },
  'peaceful-days': { style: 'calm', about: 'sparse, mellow, major' },
  'sand-castles': { style: 'calm', about: 'sparse, wistful, minor' },
  'where-time-stands-still': { style: 'calm', about: 'slow, major' },
  'observing-the-star': { style: 'calm', about: 'very sparse, quiet, minor', skip: 5 },
  'hot-spring-town': { style: 'calm', about: 'unhurried, major' },
  'a-place-i-call-home': { style: 'warm', about: 'medium pace, major' },
  'at-home': { style: 'warm', about: 'easy medium pace, major', skip: 7 },
  'casual-afternoon': { style: 'warm', about: 'relaxed with clear accents', skip: 16 },
  'summer-memories': { style: 'warm', about: 'slow, nostalgic, major' },
  'field-of-dreams': { style: 'warm', about: 'flowing, major' },
  'happy-adventure': { style: 'playful', about: 'lively, strong accents' },
  'flowerbed-fields': { style: 'playful', about: 'bright and steady' },
  'magic-town': { style: 'playful', about: 'light, storybook' },
  'where-was-i': { style: 'playful', about: 'uneven, curious' },
  'power-of-the-beat': { style: 'energetic', about: 'loud, busy, about 123 BPM' },
  'techno-drive': { style: 'energetic', about: 'driving techno, about 136 BPM' },
  'now-thats-automation': { style: 'energetic', about: 'busiest, even level, technology' },
  'cyberpunk-moonlight-sonata': { style: 'energetic', about: 'bright synths, dramatic' },
  'cinematic-synth-pad': { style: 'cinematic', about: 'deep, wide synth', skip: 5 },
  'orchestral-ending': { style: 'cinematic', about: 'orchestral, large swings' },
  insistent: { style: 'cinematic', about: 'builds up steadily', skip: 9 },
  'prairie-nights': { style: 'night', about: 'steady slow pulse, about 92 BPM' },
  'ambient-arp-pad': { style: 'night', about: 'airy repeating notes, about 118 BPM' }
}

/** The pinned files behind ANIMATION_MUSIC, by track name. */
export function musicCatalog(csv: string): Map<string, Pick<SoundEntry, 'path' | 'sha256'>> {
  return new Map(
    csv.split(/\r?\n/).flatMap((line) => {
      const [path, , , , , , , sha256] = line.split(',')
      const name = /^sounds\/soundkit\/music-beds\/([a-z0-9-]+)\.mp3$/.exec(path)?.[1]
      return name && Object.hasOwn(ANIMATION_MUSIC, name) && /^[0-9a-f]{64}$/.test(sha256 ?? '')
        ? [[name, { path, sha256 }] as const]
        : []
    })
  )
}

export function searchSounds(all: SoundEntry[], query: string, limit = 6): SoundEntry[] {
  const words = searchWords(query)
  if (!words.length) return []
  return all
    .flatMap((entry) => {
      const parts = searchWords(entry.name.slice(entry.name.indexOf(':') + 1))
      const group = searchWords(entry.category)
      const hits = words.filter((word) => parts.includes(word)).length
      const near = words.filter((word) => word.length > 3 && parts.some((p) => p.includes(word)))
      const related = words.filter((word) => group.includes(word)).length
      if (!hits && !near.length && related < words.length) return []
      const source = SOUND_SOURCES.indexOf(entry.name.slice(0, entry.name.indexOf(':')))
      return [
        { entry, score: hits * 4 + near.length + related * 0.5 - parts.length * 0.3 - source * 0.2 }
      ]
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ entry }) => entry)
}

const searchWords = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1)
    .map((word) => (word.length > 3 ? word.replace(/s$/, '') : word))

export const ANIMATION_SCHEMAS: EngineeringSchema[] = [
  schema(
    'animation_start',
    'Create an animated video project (HTML, CSS and GSAP rendered locally by HyperFrames) in the workspace. Free. Plan every scene here first, then write its index.html. Omit format and duration unless the user asked for them; saved defaults apply.',
    {
      name: { type: 'string', description: 'Two to five words used for the folder name.' },
      format: { type: 'string', enum: Object.keys(ANIMATION_SIZES) },
      duration: { type: 'number', minimum: 1, maximum: ANIMATION_MAX_SECONDS },
      scenes: {
        type: 'array',
        minItems: 1,
        maxItems: ANIMATION_MAX_SCENES,
        description: 'The storyboard, in order.',
        items: {
          type: 'object',
          properties: {
            message: { type: 'string', description: 'The one idea, or the on-screen words.' },
            picture: {
              type: 'string',
              description:
                'What the viewer sees and what it does: a concrete object, character, place, chart or type treatment that tells the message without the text.'
            },
            action: {
              type: 'string',
              description:
                'What physically happens, as cause and answer, and what is heard: "a coin falls through the slot, the pig squashes and springs back; coin drop, soft thud". Not "appears" or "fades in".'
            },
            layout: {
              type: 'string',
              description:
                'Where picture and text sit, how much of the frame they fill, and the dominant color. Different from the previous scene.'
            }
          },
          required: ['message', 'picture', 'action', 'layout'],
          additionalProperties: false
        }
      }
    },
    ['name', 'scenes']
  ),
  schema(
    'animation_components',
    'Search about 400 ready-made HyperFrames components: transitions, title and text effects, charts, device frames, cursors, 3D and shader backgrounds, captions, logo endings. Free.',
    {
      query: {
        type: 'string',
        description:
          'English keywords for the effect or subject, for example "bar chart" or "wipe".'
      },
      format: { type: 'string', enum: Object.keys(ANIMATION_SIZES) }
    },
    ['query']
  ),
  schema(
    'animation_add',
    'Download one component into the project. Returns its files, how to mount it and the settings it accepts.',
    {
      project,
      name: { type: 'string', description: 'Exact name from animation_components.' },
      variables: {
        type: 'object',
        description:
          'Optional values for settings the component declares, such as text, colors or numbers. Add it once to see them, then again with values, which replaces the file.'
      }
    },
    ['project', 'name']
  ),
  schema(
    'animation_art',
    'Search about 20,000 professionally drawn, openly licensed pictures of objects, animals, people, places, food, weather, tools and symbols, in five styles. Free. Use these instead of drawing recognizable things yourself. Search every object of the storyboard in one call.',
    {
      queries: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: 20,
        description:
          'One plain English noun each, for example ["piggy bank", "coin", "faucet"]. Try a synonym when nothing fits.'
      },
      style: {
        type: 'string',
        enum: Object.keys(ANIMATION_ART),
        description: 'Limit to one style once chosen. Omit to compare them.'
      }
    },
    ['queries']
  ),
  schema(
    'animation_art_add',
    'Save pictures from animation_art into the project as SVG files, recolored to its palette. Returns each path, size and colors. Adding one again with other colors replaces it.',
    {
      project,
      items: {
        type: 'array',
        minItems: 1,
        maxItems: 30,
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Exact name from animation_art.' },
            as: {
              type: 'string',
              description: 'Optional file name, needed to keep two colorings of one picture.'
            },
            color: {
              type: 'string',
              description: 'twotone, solid and line: hex color of the drawing.'
            },
            fill: { type: 'string', description: 'twotone: hex color inside the outline.' },
            colors: {
              type: 'object',
              description:
                'flat and detailed: replacements from one of its hex colors to another, such as {"#F8312F":"#E4572E"}. Add it once to see its colors.'
            }
          },
          required: ['name'],
          additionalProperties: false
        }
      }
    },
    ['project', 'items']
  ),
  schema(
    'animation_sfx',
    'Search about 900 recorded and designed sound effects, free for any use: coins, paper, scissors, doors, typing, camera, water, applause, pops, whooshes, risers, impacts, chimes, interface sounds. Search every action of the storyboard in one call.',
    {
      queries: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: 20,
        description:
          'One or two English words each, naming the sound, for example ["coin drop", "paper", "scissors", "whoosh soft"].'
      }
    },
    ['queries']
  ),
  schema(
    'animation_music',
    'List the 25 recorded background tracks by style (calm, warm, playful, energetic, cinematic, night), free for any use, and which ones other videos in this workspace already use.',
    { style: { type: 'string', enum: [...MUSIC_STYLES] } },
    []
  ),
  schema(
    'animation_sound',
    'Mix the whole soundtrack to <project>/assets/music.wav: recorded or synthesized music plus effects placed on what happens in the picture. Music ducks under effects. Run again to replace it. Add it with one <audio> element.',
    {
      project,
      duration: { type: 'number', minimum: 1, maximum: ANIMATION_MAX_SECONDS },
      bpm: { type: 'number', minimum: 60, maximum: 180 },
      mood: { type: 'string', enum: ['bright', 'dark'] },
      music: {
        type: 'object',
        description:
          'A recorded track. Replaces groove and finish. It loops if needed and fades out at the end.',
        properties: {
          name: { type: 'string', description: 'Exact name from animation_music.' },
          from: {
            type: 'number',
            minimum: 0,
            maximum: 150,
            description: 'Second of the track to start at. Default: after its quiet intro.'
          },
          volume: { type: 'number', minimum: 0.05, maximum: 1.5, description: 'Default 1.' }
        },
        required: ['name'],
        additionalProperties: false
      },
      groove: {
        type: 'array',
        items: { type: 'number' },
        minItems: 2,
        maxItems: 2,
        description: 'Synthesized music instead of a track: start and end of the beat section.'
      },
      effects: {
        type: 'array',
        maxItems: 40,
        description: 'Sounds from animation_sfx, each tied to a visible event.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Exact name from animation_sfx.' },
            at: {
              type: 'number',
              description:
                'Second when the event is seen: the contact, cut or arrival, the same number given to act. The loudest moment of the sound lands there.'
            },
            align: {
              type: 'string',
              enum: ['peak', 'start'],
              description:
                'start for continuous sounds such as typing, applause or rain. Default peak.'
            },
            volume: {
              type: 'number',
              minimum: 0.05,
              maximum: 1.5,
              description: 'Default 1. Background details 0.3 to 0.5.'
            },
            length: {
              type: 'number',
              minimum: 0.1,
              maximum: 60,
              description: 'Cut to this many seconds.'
            }
          },
          required: ['name', 'at'],
          additionalProperties: false
        }
      },
      hits: times('Synthesized drum accents that belong to the music, usually on cuts.'),
      whooshes: times('Plain synthesized whooshes. Prefer effects.'),
      clicks: times('Plain synthesized clicks. Prefer effects.'),
      finish: { type: 'number', description: 'Time of the resolving final chord.' }
    },
    ['project', 'duration']
  ),
  schema(
    'animation_check',
    'Validate the composition and capture a sheet of stills. Reports errors, overlaps, overflow and low contrast. Use after every substantial edit and before rendering.',
    {
      project,
      at: times('Exact times to capture, at most 9. Default: evenly spaced.'),
      moments: {
        type: 'boolean',
        description:
          'Capture the frames where the sound effects land instead, to see that each event really happens there. Required once after animation_sound with effects.'
      }
    },
    ['project']
  ),
  schema(
    'animation_render',
    'Render the checked project to an MP4 in the videos folder. Takes about a minute or more. Never replaces an earlier render. Only after the latest stills look right.',
    {
      project,
      review: {
        type: 'array',
        minItems: 1,
        maxItems: ANIMATION_MAX_SCENES,
        items: { type: 'string' },
        description:
          'One entry per storyboard scene, in order: what its latest still actually shows, as a stranger would describe it, and any flaw left. Not the plan. If you could not see the stills, say so.'
      }
    },
    ['project', 'review']
  )
]

export function animationGuidance(format: Format, duration: number, audio: boolean): string {
  const { width, height } = ANIMATION_SIZES[format]
  return `Animated videos (animation_* tools): kinetic text, shapes, charts, logos, interface and product explainers. Free, rendered on this computer, with exact text.
Saved defaults: ${format} ${width}x${height}, ${duration}s, ${audio ? 'with a soundtrack' : 'silent'}. Do not ask about them.
Workflow: storyboard, animation_start, animation_art and animation_art_add for the pictures, write index.html${audio ? ', animation_music, animation_sfx, animation_sound' : ''}, animation_check, fix what it reports and what you see in the stills, check again, animation_render. Then give the user the MP4 path. Do not call shell commands for these steps.
Any style is welcome: flat or outlined illustration, characters, diagrams, data, interface demos, collage of the user's images, pure typography, abstract shapes. Choose what suits the subject and the user's words, not a house style. The rules below are about craft, not looks.
Storyboard first (animation_start requires it): one idea per scene, a new scene every 2 to 4 seconds. For each scene name one concrete picture that would tell the idea with the text hidden: a real object, character or place, and what happens to it ("loose books straighten into a full shelf", not "three cards" or "circles and dots"). Prefer one thread through the video, such as the same character, object or place changing, over unrelated symbols. Vary layout and dominant color between neighboring scenes inside one palette. Use facts and names the user gave or that you verified in the workspace; never invent claims, numbers or logos. Write on-screen copy in the user's language.
Pictures: never draw a recognizable thing from memory (animal, person, hand, face, tool, furniture, food, vehicle, building, device): coordinates written blind come out unrecognizable. Search all the storyboard's objects with animation_art before writing the page, choose ONE style for the whole video (outline styles look heavy above about 500px, so large scenes suit flat or detailed), and place them with animation_art_add. If an object is missing, change the scene to one that exists. Draw yourself only what is geometry: backgrounds, ground, shelves, paths, pipes, bars, charts, windows, interface, masks and type. When the user asks for a look the sets do not have, or gives images, follow the user.
Build a scene, not a row of icons: one hero picture 500 to 900px wide, a few smaller ones that relate to it, on a surface or in a place you draw around them. Use one <svg> per scene with viewBox 0 0 ${width} ${height}, and put each picture in it as <g id="pig"><image href="assets/art/NAME.svg" x=".." y=".." width=".." height=".."/></g>, so everything shares coordinates: objects stand on the ground line, lines end on what they connect, an object that enters another is drawn behind its front edge or clipped. Animate the <g> around its real joint (svgOrigin). To move a part of a picture, read its file and paste its shapes inline. No filler dots, rings, lettered cards, plus signs or floating shapes. Text never sits on a picture unless it is a sign, a screen or a deliberate plain area.
Composition: fill the frame. The picture usually takes half of it or more, may run off the edges, and never leaves a large empty area by accident. Headlines span most of the width, typically 140 to 220px in vertical and 110 to 180px in horizontal; no text is under 60px in vertical or 36px in horizontal. In vertical only essential text avoids the top 12%, the bottom 20% and 90px on each side, where apps draw buttons; pictures and backgrounds continue under them. When a safe-area warning concerns text, move it or break the line; do not shrink the design. The first frame already shows the headline or key image (it becomes the thumbnail), and the ending holds for at least 1.5 seconds. Derive two to four colors and the type from the subject, or use the project's own. Avoid default looks such as purple gradients, glowing glass cards and everything centered and fading in.
Motion: the picture acts out the idea; it does not only appear. Every scene has one main event with a cause and an answer: something falls, enters, cuts, opens, fills or pushes, and what it touches squashes, shakes, tips or lights up. assets/act.js gives these with the aim and timing worked out from the drawing; use it for them instead of hand-written offsets. const a = act(tl), then:
a.fall(el, {at}) comes from above the frame and lands on its drawn place; a.into(el, goal, {at, spot: [0.5, 0.28]}) arcs into that spot of another element (fractions of its width and height, such as a slot or a mouth) or into {x, y}, and vanishes; a.react(el, {at}) squashes and springs back; a.grow(el, {at}); a.shake(el, {at}); a.split(keep, drop, {at}) separates two pieces, and the second falls; a.camera(world, focus, {at, duration, zoom}) moves the view over a <g> holding the scene's pictures; a.count(textEl, {at, to, prefix, suffix}) runs a number.
"at" is always the instant of contact, so the event, its reaction and its sound share one number. Targets are SVG elements, normally the <g> around a picture; draw each at its resting place. Give one <g> to each kind of movement, nesting a second <g> to combine them. A slow camera move in most scenes, with foreground and background in separate groups at different zooms, gives depth. Let transitions carry meaning (a button expands into the next scene) and vary them. Enter with power3.out or back.out, leave faster with power2.in, overlap movements by 0.1 to 0.3 seconds, and keep something subtly moving during holds. Leave text still long enough to read twice.
Components: optional, and only after the storyboard. Search animation_components when a scene needs an effect you would otherwise build worse, such as a chart, device frame or complex transition; if the user asks for components, use them where they serve a scene. A component never replaces the picture. Read each added file's opening comment. Make it belong to this video: pass its variables, set the theme properties it reports on #root, and again on any scene with different colors (--bg must match the scene behind it), and replace every placeholder text, number, name and image. Never leave sample data, and never present it as fact. Items that imitate a real product or brand (chat apps, phones, social cards) only when the user's request is about that product.
Review: a passing check means only that nothing is technically broken. Look at every still as a stranger would. Redraw, rather than nudge, any picture that is not recognizable, has parts that are detached, misaligned or overlapping by accident, or leaves the frame looking empty, and any scene that repeats its neighbor's layout. Expect at least one round of visual fixes.
Mounting: an item with data-composition-src goes inside a scene as the returned element, plus class="clip", data-start and its own position and size; it brings its own timeline. An item with a paste comment is copied into index.html, with its timeline line added to yours. A full-frame block made for the other orientation needs a different choice or its own area, not stretching.
Composition rules: keep the root element and its data attributes; data-duration is the total length. Each scene is a full-frame <section class="scene clip"> with data-start and data-duration, overlapping its neighbor during the transition; paint order is CSS z-index. Animate only on the single paused timeline registered as window.__timelines['root'], with absolute positions in seconds. Everything must be a pure function of time: no Math.random, Date, timers, requestAnimationFrame, CSS animations or infinite repeats. Use only files inside the project; copy images into assets first.${
    audio
      ? `
Sound: search animation_sfx for every event in the storyboard, then call animation_sound with effects at the same "at" times as the actions. Choose the sound of the material (a coin drop, scissors, a paper tear), one or two per event and a soft whoosh on some transitions, not one on every movement. Then animation_check with moments: true shows the frame at each effect; the event must be visibly happening in it. <audio id="music" src="assets/music.wav" data-start="0" data-duration="TOTAL" data-volume="0.9"></audio>. Music: unless the user asked for none, pick a recorded track with animation_music. Match the user's words first, then the subject and pace, and prefer one no other video here uses; the synthesized groove is a fallback for when tracks cannot be downloaded. animation_sound returns the track's strongest accents: move cuts and main events to them where the pacing allows, then run it again with the final times. You cannot hear it, so say so instead of judging it.`
      : ''
  }`
}

/** A valid, empty composition: the agent replaces the sample scene. */
export function animationTemplate(format: Format, duration: number): string {
  const { width, height } = ANIMATION_SIZES[format]
  const faces = Object.entries(ANIMATION_FONTS)
    .map(
      ([family, file]) =>
        `@font-face { font-family: '${family}'; src: url('assets/${file}.woff2') format('woff2'); font-weight: 100 900; }`
    )
    .join('\n')
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<script src="assets/gsap.min.js"></script>
<script src="assets/act.js"></script>
<style>
${faces}
* { box-sizing: border-box; margin: 0; }
html, body { width: ${width}px; height: ${height}px; overflow: hidden; }
#root { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: #111; color: #fff; font-family: 'Geist', sans-serif; }
.scene { position: absolute; inset: 0; overflow: hidden; }
</style>
</head>
<body>
<div id="root" data-composition-id="root" data-start="0" data-duration="${duration}" data-width="${width}" data-height="${height}" data-fps="30">
  <section id="s1" class="scene clip" data-start="0" data-duration="${duration}">
    <!-- Replace with your scenes. -->
  </section>
</div>
<script>
const tl = gsap.timeline({ paused: true })
// tl.from('#s1 h1', { y: 80, opacity: 0, duration: 0.5, ease: 'power3.out' }, 0.1)
// act(tl).fall('#coin', { at: 1.2 }).react('#pig', { at: 1.2 })
window.__timelines = window.__timelines || {}
window.__timelines['root'] = tl
</script>
</body>
</html>
`
}

export interface AnimationScene {
  message: string
  picture: string
  /** Missing in projects made before scenes had to act. */
  action?: string
  layout: string
}

/** The agent's plan, or undefined when a scene is missing or incomplete. */
export function animationStoryboard(raw: unknown): AnimationScene[] | undefined {
  if (!Array.isArray(raw) || !raw.length || raw.length > ANIMATION_MAX_SCENES) return undefined
  const text = (value: unknown): string =>
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 600) : ''
  const scenes = raw.map((scene) => ({
    message: text(scene?.message),
    picture: text(scene?.picture),
    ...(text(scene?.action) ? { action: text(scene?.action) } : {}),
    layout: text(scene?.layout)
  }))
  return scenes.every((s) => s.message && s.picture && s.layout) ? scenes : undefined
}

/** Shown beside the stills, so each picture is judged against what it was meant to be. */
export function animationReview(scenes: AnimationScene[] | undefined): string {
  return [
    'Visual review, which matters more than the technical report below. For every still: is the picture recognizable with the text hidden? Are its parts joined and aligned, with nothing overlapping or cut off by accident? Does the design fill the frame? Does any picture cover text, or a text cover a picture? Does it differ from its neighbors? Fix what fails, then check again. animation_render asks you to describe each still.',
    ...(scenes
      ? [
          'Planned scenes:',
          ...scenes.map(
            (s, i) =>
              `${i + 1}. ${[s.message, s.picture, s.action, s.layout].filter(Boolean).join(' | ')}`
          )
        ]
      : [])
  ].join('\n')
}

export interface ArtSet {
  width?: number
  height?: number
  icons: Record<string, { body: string; width?: number; height?: number }>
}

/** Variants that would bury the picture itself: skin tones, and weights of one outline. */
const VARIANT = /-(?:(?:medium-)?(?:light|dark)|medium)(?:-skin-tone)?(?:-|$)|-(?:off|bold|thin)$/
/** Bodies are shown as images, which cannot run scripts; this is a second barrier. */
const UNSAFE_ART =
  /<(?:script|foreignObject|image|animate|set)\b|\son\w+\s*=|(?:href|url\()\s*=?\s*["']?(?!#)[a-z/]/i

const artName = (style: ArtStyle, key: string): string | undefined => {
  if (!/^[a-z0-9][a-z0-9-]{0,100}$/.test(key)) return undefined
  if (style === 'twotone') return key.endsWith('-duotone') ? key.slice(0, -8) : undefined
  if (style === 'solid') return key.endsWith('-fill') ? key.slice(0, -5) : undefined
  if (style === 'line') return /-filled$|^brand-/.test(key) ? undefined : key
  return key
}
const artKey = (style: ArtStyle, name: string): string =>
  name + (style === 'twotone' ? '-duotone' : style === 'solid' ? '-fill' : '')

/** Names matching every word of the query, or failing that any word; closest names first. */
export function searchArt(style: ArtStyle, set: ArtSet, query: string, limit = 6): string[] {
  const singular = (word: string): string => (word.length > 3 ? word.replace(/s$/, '') : word)
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1)
    .map(singular)
  if (!words.length) return []
  return Object.keys(set.icons)
    .flatMap((key) => {
      const name = artName(style, key)
      if (!name || (VARIANT.test(name) && Object.hasOwn(set.icons, key.replace(VARIANT, ''))))
        return []
      const parts = name.split('-').map(singular)
      const hits = words.filter((word) => parts.includes(word)).length
      // "pig" should find "piggy-bank", but only after whole-word matches.
      const near = words.filter((word) => word.length > 2 && parts.some((p) => p.startsWith(word)))
      const score = hits * 4 + near.length - parts.length * 0.5
      return hits || near.length === words.length ? [{ name, score }] : []
    })
    .sort((a, b) => b.score - a.score || a.name.length - b.name.length)
    .slice(0, limit)
    .map(({ name }) => name)
}

export interface ArtColors {
  color?: string
  fill?: string
  colors?: Record<string, string>
}
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

/** One picture as a standalone SVG file, or undefined when it does not exist or a color is invalid. */
export function artSvg(
  style: ArtStyle,
  set: ArtSet,
  name: string,
  { color = '#111111', fill, colors = {} }: ArtColors = {}
): { svg: string; width: number; height: number; palette: string[] } | undefined {
  const key = artKey(style, name)
  if (artName(style, key) !== name || !Object.hasOwn(set.icons, key)) return undefined
  if (
    ![color, fill, ...Object.keys(colors), ...Object.values(colors)].every(
      (value) => value === undefined || (typeof value === 'string' && HEX.test(value))
    )
  )
    return undefined
  const icon = set.icons[key]
  if (typeof icon?.body !== 'string' || UNSAFE_ART.test(icon.body)) return undefined
  const swap = new Map(Object.entries(colors).map(([from, to]) => [from.toLowerCase(), to]))
  let body = icon.body.replace(/#[0-9a-f]{3,8}\b/gi, (hex) => swap.get(hex.toLowerCase()) ?? hex)
  // The second tone is the same color at low opacity; a real color makes it an illustration.
  if (style === 'twotone' && fill) body = body.replace(/opacity="0?\.2"/g, `fill="${fill}"`)
  const palette = [
    ...new Set(
      [...body.matchAll(/(?:fill|stroke|stop-color)="(#[0-9a-f]{3,8})"/gi)].map((m) => m[1])
    )
  ]
  const width = icon.width ?? set.width ?? 16
  const height = icon.height ?? set.height ?? 16
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${width} ${height}" width="${width * 8}" height="${height * 8}" color="${color}">${body}</svg>\n`,
    width,
    height,
    palette
  }
}

/** Why a render must wait: every planned scene needs its own description of the still. */
export function animationReviewGap(
  review: unknown,
  scenes: AnimationScene[] | undefined
): string | undefined {
  const entries = Array.isArray(review)
    ? review.map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    : []
  const needed = scenes?.length ?? 1
  if (entries.length !== needed || entries.some((entry) => entry.length < 15))
    return `review needs ${needed} entries, one per storyboard scene, each saying what its latest still actually shows.`
  return undefined
}

export interface AnimationComponent {
  name: string
  type: string
  title: string
  description: string
  tags: string[]
  dimensions?: { width: number; height: number }
  duration?: number
}

/**
 * Items of the pinned catalog that ship loose scripts. HyperFrames refuses to install
 * those from any registry but its own moving one, so they are not offered.
 */
const BLOCKED = new Set(
  'aurora blob chrome-orb code-slice-hero color-wheel cuboid-carousel falling-lines flowing-gradient fractal-noise frost frost-sequence-camera-orbit gabor-noise glass-shard-title godrays goo heatmap hologram holographic hw-write-title ios26-liquid-glass lens-flare light-edge liquid-glass-notification liquid-glass-widgets liquid-metal marble mesh-gradient nebula obsidian orbit-card plasma plastic prism ripples sine-wave spiral strands stripes sun-burst swirl thin-film voronoi water waveform worley-noise'.split(
    ' '
  )
)

/** Keep only well-formed entries: this list is downloaded. */
export function animationComponents(raw: unknown): AnimationComponent[] {
  const text = (value: unknown): string => (typeof value === 'string' ? value.slice(0, 400) : '')
  return (Array.isArray(raw) ? raw : []).flatMap((item) => {
    if (
      !item ||
      typeof item.name !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{0,80}$/.test(item.name) ||
      BLOCKED.has(item.name)
    )
      return []
    const { width, height } = item.dimensions ?? {}
    return [
      {
        name: item.name,
        type: text(item.type),
        title: text(item.title),
        description: text(item.description),
        tags: Array.isArray(item.tags) ? item.tags.map(text).filter(Boolean) : [],
        ...(Number(width) > 0 && Number(height) > 0 ? { dimensions: { width, height } } : {}),
        ...(Number(item.duration) > 0 ? { duration: Number(item.duration) } : {})
      }
    ]
  })
}

/** Custom properties a component reads from the page but does not set itself. */
export function animationTheme(html: string): string[] {
  const own = new Set([...html.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]))
  const read = [...html.matchAll(/var\(\s*(--[\w-]+)/g)].map((match) => match[1])
  return [...new Set(read)].filter((name) => !own.has(name)).slice(0, 20)
}

/** Rank by matched words, names first; full-frame blocks for the other orientation go last. */
export function searchAnimationComponents(
  all: AnimationComponent[],
  query: string,
  format: Format,
  limit = 12
): AnimationComponent[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1)
    .map((word) => (word.length > 3 ? word.replace(/s$/, '') : word))
  const portrait = format === 'vertical'
  return all
    .map((item) => {
      const name = `${item.name} ${item.title}`.toLowerCase()
      const tags = item.tags.join(' ').toLowerCase()
      const description = item.description.toLowerCase()
      let score = 0
      for (const word of words)
        score +=
          (name.includes(word) ? 4 : 0) +
          (tags.includes(word) ? 2 : 0) +
          (description.includes(word) ? 1 : 0)
      const size = item.dimensions
      if (score && size && size.width !== size.height && size.height > size.width !== portrait)
        score -= 1.5
      return { item, score }
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ item }) => item)
}

interface Finding {
  severity?: string
  code?: string
  message?: string
  selector?: string
  time?: number
  fixHint?: string
}

/** Structure advice about splitting files, which a single-file project does not follow. */
const IGNORED = ['timeline_track_too_dense', 'nested_structure_needs_subcomposition']

/** Boil HyperFrames' JSON report down to what the agent can act on. */
export function animationReport(raw: string): { ok: boolean; text: string } {
  let report: Record<string, unknown>
  try {
    report = JSON.parse(raw.slice(raw.indexOf('{')))
  } catch {
    return { ok: false, text: 'The checker returned no readable report.' }
  }
  const all = Object.entries(report).flatMap(([area, value]) => {
    const findings = (value as { findings?: Finding[] } | null)?.findings
    return Array.isArray(findings) ? findings.map((finding) => ({ area, ...finding })) : []
  })
  const seen = new Map<string, { line: string; count: number; error: boolean }>()
  for (const f of all) {
    if (f.severity === 'info' || IGNORED.includes(f.code ?? '')) continue
    // Repeated siblings (a grid of dots) are one problem, not eighty.
    // App buttons over text are advice about placement: one line, not a list to work through.
    const platform = /outside the safe area/.test(f.message ?? '')
    const key = platform
      ? 'platform'
      : `${f.code} ${f.selector?.replace(/:nth-of-type\(\d+\)/g, '')}`
    const known = seen.get(key)
    if (known) known.count++
    else
      seen.set(key, {
        error: f.severity === 'error',
        count: 1,
        line: `${f.severity === 'error' ? 'ERROR' : 'warning'} [${f.area}]${typeof f.time === 'number' && f.time ? ` at ${f.time}s` : ''} ${f.selector ?? ''}: ${f.message ?? f.code}${f.fixHint ? ` Fix: ${f.fixHint}` : ''}`
      })
  }
  const list = [...seen.values()].sort((a, b) => Number(b.error) - Number(a.error))
  const shown = list
    .slice(0, 25)
    .map(({ line, count }) => line.slice(0, 500) + (count > 1 ? ` (${count} similar)` : ''))
  if (list.length > shown.length) shown.push(`…and ${list.length - shown.length} more.`)
  const ok = report.ok === true
  return {
    ok,
    text: [
      ok ? 'Check passed.' : 'Check failed.',
      ...(shown.length ? shown : ['No findings.'])
    ].join('\n')
  }
}
