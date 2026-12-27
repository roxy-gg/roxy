import { z } from 'zod'
import catalog from './animation-catalog.json'

// Match stock content by permanent ID, never by its localized title or a community submission's name.
export function englishStyle(id: string | null | undefined, credit: string) {
  if (!id || !Object.hasOwn(catalog, id)) return {}
  const [name, description] = catalog[id as keyof typeof catalog]
  return {
    name,
    description,
    ...(id.startsWith('trazos-') ? { group: 'Line Art' } : {}),
    credit: credit
      .replace('C\u00f3digo propio', 'Original code')
      .replace('Dibujo, c\u00f3digo y textos propios', 'Original artwork, code and text')
      .replace('C\u00f3digo y textos propios', 'Original code and text')
  }
}

export function retiredCollection(group: string, originalId?: string | null): boolean {
  return (
    group === 'Nilo estilos' ||
    group === 'Nilo Styles' ||
    (!!originalId && retiredStyles.has(originalId))
  )
}

// Positive list, not a prefix match: a new upstream pack needs a deliberate mapping.
export const STYLE_GROUPS: Record<string, string[]> = {
  'Nilo Studio': 'editar-dinamico editar-limpio gancho-animacion lanzamiento'.split(' '),
  Trazos: 'trazos-isometrico trazos-isometrico-noche trazos-tinta trazos-pizarra'.split(' '),
  HyperFrames: ['hf-0', 'hf-1', 'hf-2', 'hf-3'],
  pixelfx: ['pixelfx'],
  ClaudeAnimationBase: ['animacion-base'],
  'video-shotcraft':
    'opening camera data effects interaction outro rhythm transition typography ui-entrance'
      .split(' ')
      .map((x) => 'sc-' + x),
  'Lemo-Opuscar':
    'archive-lighttable art-deco ascii-crt assembly-line-diagram backrooms bauhaus-shapes blueprint brick-toy briefing-board caption-news cel-anime-80s chalkboard circuit-board city-symphony colored-pencil comic-history countdown crayon-book crayon-world dark-documentary dark-keynote data-physical dataviz desktop-flythrough double-exposure engraving firefly-pointillism flat-space-explainer game-show gilded-illumination glass-product halftone-dossier hardcore-info hd-2d hologram-hud impasto ink-wash instruction-manual ipad-sketch iso-infographic isometric-picture-book kino-montage lidar-survey lowpoly-island manga-panels map-explainer marker-paper memphis-diorama microgame microscope midcentury-toon neon-tubes news-package newsreel one-bit-dither one-line oscilloscope-math paper-lantern paper-popup papercut-red pen-plotter pictogram-motion pip-simulation pixel-rpg pop-art precise-mechanism printed-long-take risograph rubber-hose satellite-briefing scifi-toon scratch-film security-xray shadow-puppet silent-film silhouette-rhythm silkscreen-poster sketchnote spreadsheet spy-titles stained-glass stick-explainer swiss-motion teardown telestrator text-flash-cuts thermal-camera tilt-shift transit-map ukiyoe urban-sketch vintage-collage visual-investigation watercolor white-model whiteboard woodcut'
      .split(' ')
      .map((x) => 'lemo-' + x),
  'animation-styles':
    'whiteboard chalkboard notepad-doodle blueprint hand-drawn urban-sketch crayon-book watercolour one-line cel-line-boil flat-vector cel-anime-80s stick-figure cut-out red-papercut paper-pop-up shadow-puppet woodcut engraving silkscreen-poster ukiyo-e art-deco stained-glass memphis-diorama sticker-explainer math-diagram low-poly-island brick-toy glass-product claymation pixel-art-rpg silent-film newsreel lidar-survey microscope hologram-hud circuit-board liquid-motion generative-abstract'
      .split(' ')
      .map((x) => 'as-' + x),
  'Motion graphics': ['mg-launch-video', 'mg-milestone-reveal'],
  'take-one':
    'ascii chrome crayon dark explainer game glow hud ink lyric manifesto mono papercut penciltest pixel riso short sketch teach title'
      .split(' ')
      .map((x) => 't1-' + x)
}
export const LIBRARY_IDS = Object.values(STYLE_GROUPS).flat()
// Existing library-v1 files and preferences can still contain the retired collection.
export const retiredStyles = new Set([
  'default',
  'nilo-picaro',
  'nilo-pegatina',
  'nilo-grano',
  'nilo-volumen',
  'nilo-pincel',
  'nilo-dostonos'
])
export const FOOTAGE_IDS = ['editar-dinamico', 'editar-limpio', 'gancho-animacion']
const entry = z
  .strictObject({
    id: z.enum(LIBRARY_IDS),
    name: z.string().min(1),
    group: z.string(),
    dimension: z.enum(['2D', '2.5D', '3D']),
    description: z.string().min(1),
    credit: z.string(),
    source: z.string(),
    image: z.string().regex(/^data:image\/webp;base64,[a-zA-Z0-9+/]+=*$/),
    guide: z.string().min(30)
  })
  .refine((item) =>
    STYLE_GROUPS[item.group === 'Line Art' ? 'Trazos' : item.group]?.includes(item.id)
  )
  .transform((item) => ({ ...item, ...englishStyle(item.id, item.credit) }))
export const styleLibrary = z.preprocess(
  (value) =>
    Array.isArray(value)
      ? value.filter((item) => item?.group !== 'Nilo estilos' || !retiredStyles.has(item.id))
      : value,
  z
    .array(entry)
    .length(LIBRARY_IDS.length)
    .refine((items) => new Set(items.map((i) => i.id)).size === items.length)
)
export type LibraryEntry = z.infer<typeof entry>
export type StyleCard = Omit<LibraryEntry, 'guide'> & {
  originalId?: string
  sample?: string
  workshop?: boolean
  hasPreview?: boolean
}
export const isFootage = (id: string): boolean =>
  FOOTAGE_IDS.includes(id) || id.startsWith('workshop-footage-')
export interface AnimationPage {
  entries: StyleCard[]
  nextCursor: number | null
}
