import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { STYLE_GROUPS, styleLibrary, type LibraryEntry } from '../../shared/animation-library'

// Use the licensed installation for Nilo's material; don't ship it with Roxy.
const sources: Record<string, [string, string]> = {
  'Lemo-Opuscar': ['lemomo-ai/lemo-opuscar', '439b98af08b04400f8fd8a8dd19cd773c0c96532'],
  'take-one': ['talsiach/take-one', '501b38e12119852efd52f7b66c2bb457f4bffe57'],
  'animation-styles': ['deenukhan/animation-styles', '7f7afbd4c5a216135e51be354cb245dcfabedb3a'],
  'video-shotcraft': ['Vincentwei1021/video-shotcraft', 'ab34074c46f78e9bce3ea8455203d5c684f136eb'],
  HyperFrames: ['heygen-com/hyperframes', '98778baa107031a2cd0429afa6d799070dc0f400'],
  pixelfx: ['patch-gg/pixelfx', '5294518ce7c72e48b6100a744596e0acf57f2826'],
  ClaudeAnimationBase: [
    'JohnHeibel/ClaudeAnimationBase',
    '0ac8bf2b31942376cb6b8c4074715595d512acd2'
  ],
  'Motion graphics': [
    'charlie947/motion-graphics-skills',
    '229022ebca76972e119e36ada23a1648d51665ab'
  ]
}

interface CatalogRow {
  id: string
  grupo: string
  nombre: string
  tipo: LibraryEntry['dimension']
  descripcion: string
  guia?: string
  estilo_skill?: string
  imagen: string
  credito: { autor: string; licencia: string }
}

// Only load official sample media on a play click, never scripts or embedded web pages.
export function sampleUrl({ group, id, guide }: LibraryEntry): string | undefined {
  const slug = id.slice(id.indexOf('-') + 1)
  if (group === 'Lemo-Opuscar') return `https://lemomo-ai.github.io/lemo-opuscar-films/${slug}.mp4`
  if (group === 'HyperFrames') {
    const example = ['3d-type', 'flat-cartoon-explainer', 'real-ui-newspaper', 'generative-motion'][
      Number(slug)
    ]
    return `https://static.heygen.ai/hyperframes-oss/readme/2026-11/${example}-v1.webp`
  }
  if (!sources[group]) return
  const [repo, sha] = sources[group]
  const base = `https://raw.githubusercontent.com/${repo}/${sha}/`
  switch (group) {
    case 'animation-styles': {
      const number = guide.match(/\bs\("(\d\d)"/)?.[1]
      return number ? `${base}media/videos/${number}_${slug.replaceAll('-', '_')}.mp4` : undefined
    }
    case 'video-shotcraft':
      return `${base}assets/readme/examples/${slug}.webp`
    case 'Motion graphics':
      return `${base}assets/readme/demo-${slug.split('-')[0]}.gif`
    case 'pixelfx':
      return base + 'docs/readme/montage.gif'
    case 'ClaudeAnimationBase':
      return base + 'docs/emotions.webp'
    default:
      return
  }
}

export async function importAnimationLibrary(
  folder: string,
  signal: AbortSignal,
  onProgress: (count: number) => void
): Promise<LibraryEntry[]> {
  const { default: sharp } = await import('sharp')
  const studio = join(folder, 'publicador', 'ui', 'studio')
  const rows: CatalogRow[] = JSON.parse(
    (await readFile(join(studio, 'estilos.json'), 'utf8')).replace(/^\uFEFF/, '')
  ).estilos
  const docs = await readFile(join(folder, 'docs', 'PRODUCCION.md'), 'utf8')
  const section = (prefix: string): string => {
    const text = docs.split(/^### /m).find((s) => s.startsWith(prefix))
    if (!text) throw Error('Missing production section: ' + prefix)
    return text.trim()
  }
  const cache = new Map<string, Promise<Buffer>>()
  const get = (group: string, path: string): Promise<Buffer> => {
    const [repo, sha] = sources[group]
    if (!/^[a-zA-Z0-9_./-]+$/.test(path) || path.includes('..'))
      throw Error('Invalid resource path')
    const url = `https://raw.githubusercontent.com/${repo}/${sha}/${path}`
    const existing = cache.get(url)
    if (existing) return existing
    const request = (async () => {
      for (let retry = 0; ; retry++) {
        signal.throwIfAborted()
        try {
          const response = await fetch(url, {
            redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(30000)])
          })
          if (!response.ok || !response.body) throw Error(`HTTP ${response.status}`)
          const reader = response.body.getReader(),
            chunks: Uint8Array[] = []
          let size = 0
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            size += value.length
            if (size > 3000000) {
              await reader.cancel()
              throw Error('Oversized style resource')
            }
            chunks.push(value)
          }
          if (!size) throw Error('Empty style resource')
          return Buffer.concat(chunks)
        } catch (error) {
          if (retry >= 2 || signal.aborted) throw Error(`${url}: ${error}`)
        }
      }
    })()
    cache.set(url, request)
    return request
  }
  const jobs = Object.entries(STYLE_GROUPS).flatMap(([group, ids]) =>
    ids.map((id) => {
      const row = rows.find((x) => x.id === id && x.grupo === group)
      if (!row) throw Error('Missing licensed style: ' + id)
      return row
    })
  )
  let completed = 0,
    index = 0
  const items: LibraryEntry[] = []
  async function worker(): Promise<void> {
    while (index < jobs.length) {
      signal.throwIfAborted()
      const i = index++,
        row = jobs[i],
        { id, grupo: group } = row
      const text = async (path: string) => (await get(group, path)).toString('utf8').trim()
      const slug = id.slice(id.indexOf('-') + 1)
      let guide = '',
        path = '',
        poster: Buffer
      let credit = `${row.credito.autor} / ${row.credito.licencia}`
      if (group === 'Lemo-Opuscar') {
        poster = await get(group, `docs/readme/cards/${slug}-poster.webp`)
        path = `styles/${slug}/STYLE.md`
        credit =
          'Lemo-Opuscar by Lemomo (LemoLab)' +
          (slug === 'memphis-diorama' ? ' / EianLu' : slug === 'crayon-world' ? ' / 2nd1st' : '') +
          ' / guide CC BY-NC 4.0 / poster CC BY 4.0'
      } else {
        // The 39 animation-styles thumbnails use underscore slugs; only accept this row's file.
        const filename =
          group === 'animation-styles' ? `as-${slug.replaceAll('-', '_')}.jpg` : id + '.jpg'
        if (row.imagen !== '/studio/estilos/' + filename) throw Error('Unexpected poster: ' + id)
        poster = await readFile(join(studio, 'estilos', filename))
        switch (group) {
          case 'take-one':
            if (!row.estilo_skill || !/^[a-z-]+$/.test(row.estilo_skill))
              throw Error('Invalid Take One style')
            path = `references/styles/${row.estilo_skill}.md`
            break
          case 'animation-styles': {
            const line = (await text('src/catalog.ts'))
              .split('\n')
              .find((s) => s.includes(`, "${slug}",`))
            const file = line?.match(/"([\w/-]+\.tsx?)"/)?.[1]
            if (!file) throw Error('Missing component: ' + id)
            path = 'src/styles/' + file
            guide = `Remotion component reference: ${line}\n\n${await text(path)}`
            break
          }
          case 'video-shotcraft': {
            path = 'gallery/api/library.json'
            const cards: { category: string; source: string; summary: string; name: string }[] =
              JSON.parse(await text(path)).cards
            const shots = cards.filter((c) => c.category === slug)
            if (!shots.length) throw Error('Missing shot category: ' + slug)
            guide = shots.map((c) => `${c.name}: ${c.summary}`).join('\n')
            for (const shot of shots) {
              if (!shot.source.startsWith(`references/shots/${slug}/`))
                throw Error('Unexpected shot path')
              guide += '\n\n' + (await text(shot.source))
            }
            break
          }
          case 'HyperFrames':
            path = `skills/hyperframes/references/types/${['3d', 'explainer', 'launch', '3d'][Number(slug)]}.md`
            break
          case 'pixelfx':
            path = 'skills/pixelfx/SKILL.md'
            break
          case 'ClaudeAnimationBase':
            path = 'ANIMATION_GUIDE.md'
            break
          case 'Motion graphics':
            path = `skills/${slug}/SKILL.md`
            break
          default:
            guide =
              row.guia ||
              section(id === 'gancho-animacion' ? 'Estilo \u00abGancho' : 'Estilo \u00abEdita')
        }
      }
      const source = path
        ? `https://github.com/${sources[group][0]}/blob/${sources[group][1]}/${path}`
        : 'Nilo Studio'
      if (!guide) guide = await text(path)
      const image = await sharp(poster, { limitInputPixels: 16000000 })
        .resize({ width: 560, height: 360, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 85 })
        .toBuffer()
      items[i] = {
        id,
        group,
        name: row.nombre,
        dimension: row.tipo,
        description: row.descripcion,
        credit,
        source,
        image: 'data:image/webp;base64,' + image.toString('base64'),
        guide
      }
      onProgress(++completed)
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker))
  return styleLibrary.parse(items)
}
