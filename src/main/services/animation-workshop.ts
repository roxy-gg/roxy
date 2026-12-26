import { createHash } from 'node:crypto'
import { z } from 'zod'
import { WorkshopClient } from './wallpapers'
import {
  englishStyle,
  retiredCollection,
  type AnimationPage,
  type StyleCard
} from '../../shared/animation-library'
import catalog from '../../shared/animation-catalog.json'

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const row = z.object({
  id: z.uuid(),
  original_id: z.string().nullable().optional(),
  title: z.string().min(1).max(100),
  collection: z.string().max(64),
  dimension: z.enum(['2D', '2.5D', '3D']),
  kind: z.enum(['style', 'footage']),
  description: z.string().max(500),
  credit: z.string().max(500),
  source: z.string().max(500),
  thumbnail: digest,
  preview: digest.nullable(),
  guide: digest,
  status: z.literal('approved')
})
export const workshopId = z
  .string()
  .regex(/^workshop-(style|footage)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const manifest = z.object({
  entries: z.array(row).max(24),
  nextCursor: z.number().int().positive().nullable()
})
export const installedStyles = z
  .array(
    row.extend({
      image: z
        .string()
        .max(270000)
        .regex(/^data:image\/webp;base64,[a-zA-Z0-9+/]+=*$/),
      text: z.string().max(131072)
    })
  )
  .max(500)
export type InstalledStyle = z.infer<typeof installedStyles>[number]
type Row = z.infer<typeof row>
export const remoteId = (item: Row) => `workshop-${item.kind}-${item.id}`
export function workshopCard(item: Row, image = ''): StyleCard {
  return {
    id: remoteId(item),
    originalId: item.original_id ?? undefined,
    name: item.title,
    group: item.collection,
    description: item.description,
    dimension: item.dimension,
    source: item.source,
    credit: item.credit,
    ...englishStyle(item.original_id, item.credit),
    image,
    workshop: true,
    hasPreview: !!item.preview
  }
}
export class AnimationWorkshop extends WorkshopClient {
  private rows = new Map<string, Row>()
  private posters = new Map<string, string>()
  async list(query: string, cursor: number): Promise<AnimationPage> {
    const term = z.string().max(100).parse(query).trim()
    // Old servers search only Spanish metadata. For English stock matches page through
    // the metadata and let the gallery's existing token filter match the translated cards.
    const terms = term.toLowerCase().split(/[\s-]+/)
    const stock =
      term &&
      Object.entries(catalog).some(([id, copy]) => {
        const text = [id, ...copy, id.startsWith('trazos-') ? 'Line Art' : '']
          .join(' ')
          .toLowerCase()
        return terms.every((word) => text.includes(word))
      })
    const params = new URLSearchParams({
      q: stock ? '' : term,
      cursor: String(z.number().int().nonnegative().parse(cursor))
    })
    const page = manifest.parse(await this.json('/api/animations?' + params))
    const entries = page.entries
      .filter((item) => !retiredCollection(item.collection, item.original_id))
      .map((item) => {
        this.rows.set(remoteId(item), item)
        if (this.rows.size > 1000) this.rows.delete(this.rows.keys().next().value!)
        return workshopCard(item, this.posters.get(item.thumbnail))
      })
      .filter((card) => {
        if (!stock) return true
        const text = [card.name, card.description, card.group, card.originalId, card.dimension]
          .join(' ')
          .toLowerCase()
        return terms.every((word) => text.includes(word))
      })
    return { entries, nextCursor: page.nextCursor }
  }
  remember(item: InstalledStyle) {
    this.rows.set(remoteId(item), item)
  }
  async asset(id: string, key: 'guide' | 'preview' | 'thumbnail'): Promise<string> {
    const item = this.rows.get(id)
    if (!item || !item[key]) throw Error('Unavailable animation')
    if (key === 'thumbnail' && this.posters.has(item.thumbnail))
      return this.posters.get(item.thumbnail)!
    const [type, max] = (
      {
        thumbnail: ['image/webp', 196608],
        guide: ['text/plain', 131072],
        preview: ['video/mp4', 1048576]
      } as const
    )[key]
    const result = await this.request(`/api/animations/${item.id}/${key}`, max)
    if (result.type !== type || hash(result.bytes) !== item[key])
      throw Error('Invalid Workshop asset')
    if (key === 'guide') return result.bytes.toString('utf8')
    const data = `data:${type};base64,${result.bytes.toString('base64')}`
    if (key === 'thumbnail') {
      this.posters.set(item.thumbnail, data)
      if (this.posters.size > 160) this.posters.delete(this.posters.keys().next().value!)
    }
    return data
  }
  async install(id: string): Promise<InstalledStyle> {
    const item = this.rows.get(id)
    if (!item) throw Error('Select a Workshop style first')
    const [image, text] = await Promise.all([this.asset(id, 'thumbnail'), this.asset(id, 'guide')])
    return { ...item, image, text }
  }
  clear() {
    this.rows.clear()
    this.posters.clear()
  }
}
