import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app, BrowserWindow } from 'electron'
import {
  animationTurn,
  installAnimationEncoder,
  runAnimationTool,
  resetAnimationTools
} from '../src/main/services/animation-tools'
import {
  DEFAULT_EXPORT,
  PACK_IDS,
  animationGuidance,
  animationSchemas,
  exportSettings
} from '../src/shared/animation-tools'
import { LIBRARY_IDS, STYLE_GROUPS, styleLibrary } from '../src/shared/animation-library'
import { sampleUrl } from '../src/main/services/animation-import'
import { AnimationWorkshop, workshopCard } from '../src/main/services/animation-workshop'
import catalog from '../src/shared/animation-catalog.json'
import { createHash } from 'node:crypto'

const temp = mkdtempSync(join(tmpdir(), 'roxy-animation-'))
app.setPath('userData', temp)
app.on('window-all-closed', () => {})
async function main(): Promise<void> {
  await app.whenReady()
  const dir = join(temp, 'animation-tools')
  const state = {
    choice: { mode: 'workshop' as const, id: 'orbit' },
    alpineReady: false,
    blockReady: false,
    studioReady: false,
    output: DEFAULT_EXPORT,
    enabled: true,
    ready: true,
    installed: ['orbit' as const],
    guidance: true,
    downloading: false
  }
  assert.equal(animationSchemas({ ...state, enabled: false }).length, 0)
  assert.equal(animationSchemas({ ...state, ready: false }).length, 0)
  assert.equal(animationSchemas({ ...state, installed: [] }).length, 0)
  assert.equal(animationSchemas(state).length, 2)
  assert.equal(animationGuidance({ ...state, guidance: false }), undefined)
  assert.match(animationGuidance(state)!, /orbit:/)
  assert.doesNotMatch(animationGuidance(state)!, /kinetic:/)
  const ready = {
    ...state,
    alpineReady: true,
    blockReady: true,
    studioReady: true,
    installed: ['orbit', 'kinetic', 'lemo-art-deco']
  }
  for (const [choice, prefix] of [
    [{ mode: 'alpine', id: 'tower' }, 'alpine_'],
    [{ mode: 'blocks', id: 'skit' }, 'block_story_'],
    [{ mode: 'shorts', id: 'cut-the-rope' }, 'shorts_'],
    [{ mode: 'workshop', id: 'orbit' }, 'animation_']
  ] as const) {
    const current = { ...ready, choice }
    const schemas = animationSchemas(current)
    assert(schemas.length > 0 && schemas.every((s) => s.function.name.startsWith(prefix)))
    assert(!animationGuidance(current)?.includes('kinetic:'))
    if (choice.mode !== 'workshop') assert(!animationGuidance(current)?.includes('orbit:'))
  }
  await mkdir(dir)
  const text = 'A local test of an installed Workshop animation guide.'
  const image = Buffer.from('test thumbnail')
  const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
  const entry = {
    id: '00000000-0000-4000-8000-000000000001',
    title: 'Workshop example',
    kind: 'style',
    dimension: '2D',
    collection: 'Test',
    description: 'Example animation',
    source: '',
    credit: 'Example',
    status: 'approved',
    thumbnail: digest(image),
    guide: digest(text),
    preview: digest('preview')
  }
  const workshop = new AnimationWorkshop('https://roxy.gg', async (url, options) => {
    assert.equal(options?.credentials, 'omit')
    const path = new URL(String(url)).pathname
    if (path === '/api/animations') return Response.json({ entries: [entry], nextCursor: null })
    if (path.endsWith('/guide'))
      return new Response(text, { headers: { 'content-type': 'text/plain' } })
    if (path.endsWith('/thumbnail'))
      return new Response(image, { headers: { 'content-type': 'image/webp' } })
    return new Response('corrupt', { headers: { 'content-type': 'video/mp4' } })
  })
  const remote = (await workshop.list('', 0)).entries[0]
  assert.equal(remote.name, entry.title)
  Object.assign(entry, {
    original_id: 'lemo-art-deco',
    title: 'Legacy title',
    description: 'Legacy description'
  })
  const translated = (await workshop.list('golden art deco', 0)).entries[0]
  assert.equal(translated.name, 'Golden Art Deco')
  assert.match(translated.description, /Gold lines/)
  const installed = await workshop.install(remote.id)
  assert.equal(workshopCard(installed).name, translated.name)
  await assert.rejects(workshop.asset(remote.id, 'preview'), /Invalid Workshop asset/)
  await writeFile(join(dir, 'installed.json'), JSON.stringify([installed]))
  await writeFile(
    join(dir, 'preferences.json'),
    JSON.stringify({ enabled: true, guidance: true, installed: [remote.id] })
  )
  assert.ok(
    (await runAnimationTool('animation_style', { id: remote.id }, temp)).output.includes(text)
  )
  entry.collection = 'Nilo estilos'
  assert.equal((await workshop.list('', 0)).entries.length, 0)
  entry.collection = 'Nilo Styles'
  assert.equal((await workshop.list('', 0)).entries.length, 0)
  entry.status = 'pending'
  await assert.rejects(workshop.list('', 0))
  assert.equal(LIBRARY_IDS.length, 182)
  for (const id of LIBRARY_IDS) assert.ok(Object.hasOwn(catalog, id), id)
  assert.equal(new Set(LIBRARY_IDS).size, 182)
  assert(!LIBRARY_IDS.includes('nilo-pincel'))
  assert.equal(exportSettings.safeParse({ ...DEFAULT_EXPORT, width: 999 }).success, false)
  assert.equal(exportSettings.safeParse({ ...DEFAULT_EXPORT, fps: 61 }).success, false)
  assert.equal(
    exportSettings.safeParse({ ...DEFAULT_EXPORT, width: 3840, height: 3840 }).success,
    false
  )
  assert.ok(!LIBRARY_IDS.some((id) => id.startsWith('com-')))
  const fixture = Object.entries(STYLE_GROUPS).flatMap(([group, ids]) =>
    ids.map((id) => ({
      id,
      group,
      name: id,
      credit: group,
      source: group,
      description: `Test reference for ${id}`,
      dimension: '2D',
      guide: `Example style directions for drawing custom scenes in ${id}.`.repeat(100),
      image: 'data:image/webp;base64,AAAA'
    }))
  )
  assert.equal(styleLibrary.safeParse([...fixture.slice(1), fixture[1]]).success, false)
  assert.equal(
    styleLibrary.safeParse([
      ...fixture.slice(1),
      { ...fixture[0], id: 'com-0', group: 'Comunidad' }
    ]).success,
    false
  )
  const imported = process.env.ROXY_TEST_ANIMATION_LIBRARY
    ? styleLibrary.parse(
        JSON.parse(await readFile(process.env.ROXY_TEST_ANIMATION_LIBRARY, 'utf8'))
      )
    : styleLibrary.parse(fixture)
  if (process.env.ROXY_TEST_ANIMATION_LIBRARY) {
    assert.equal(imported.filter((item) => sampleUrl(item)).length, 154)
    assert.equal(new Set(imported.map((item) => item.image)).size, 182)
  }
  await writeFile(
    join(dir, 'library-v1.json'),
    JSON.stringify([...imported, { ...fixture[0], group: 'Nilo estilos', id: 'default' }])
  )
  const update = async (installed: string[]) =>
    writeFile(
      join(dir, 'preferences.json'),
      JSON.stringify({ enabled: true, installed, guidance: true })
    )
  await update(['default', ...PACK_IDS, ...LIBRARY_IDS])
  assert.deepEqual(
    (await animationTurn()).schemas,
    [],
    'ambiguous legacy profiles require one choice'
  )
  const select = async (id: string) =>
    writeFile(
      join(dir, 'preferences.json'),
      JSON.stringify({
        enabled: true,
        guidance: true,
        choice: { mode: 'workshop', id },
        installed: [...PACK_IDS, ...LIBRARY_IDS]
      })
    )
  await select('lemo-art-deco')
  assert.deepEqual(
    (await animationTurn()).schemas.map((s) => s.function.name),
    ['animation_style']
  )
  assert.equal((await runAnimationTool('animation_style', { id: 'as-blueprint' }, temp)).ok, false)
  await writeFile(
    join(dir, 'preferences.json'),
    JSON.stringify({
      enabled: true,
      guidance: true,
      choice: { mode: 'blocks', id: 'skit' },
      installed: LIBRARY_IDS
    })
  )
  assert.equal((await runAnimationTool('animation_style', { id: 'lemo-art-deco' }, temp)).ok, false)
  assert.equal((await runAnimationTool('animation_render', {}, temp)).ok, false)
  for (const item of imported) {
    assert.deepEqual([item.name, item.description], catalog[item.id as keyof typeof catalog])
    assert.notEqual(item.group, 'Trazos')
    await select(item.id)
    const guide = await runAnimationTool('animation_style', { id: item.id }, temp)
    assert.equal(guide.image, item.image)
    assert.ok(guide.output.includes(item.guide.slice(0, 80)))
  }
  await assert.rejects(runAnimationTool('animation_style', { id: 'com-1' }, temp))
  await update(['lemo-art-deco'])
  assert.equal((await runAnimationTool('animation_style', { id: 'as-blueprint' }, temp)).ok, false)
  await assert.rejects(
    runAnimationTool(
      'animation_preview',
      { scenes: [{ style: 'lemo-art-deco', title: '', seconds: 1 }] },
      temp
    )
  )
  await writeFile(
    join(dir, 'preferences.json'),
    JSON.stringify({
      enabled: true,
      installed: LIBRARY_IDS,
      choice: { mode: 'workshop', id: 'lemo-art-deco' },
      guidance: false
    })
  )
  assert.equal((await runAnimationTool('animation_style', { id: 'lemo-art-deco' }, temp)).ok, false)
  assert.equal((await animationTurn()).guidance, undefined)
  await update(['orbit'])
  const scenes = PACK_IDS.map((style) => ({ title: style, seconds: 1, style }))
  const preview = () => runAnimationTool('animation_preview', { scenes: [scenes[1]] }, temp)
  assert.equal((await preview()).ok, false)
  await select('orbit')
  assert.equal((await animationTurn()).schemas.length, 0)
  await assert.rejects(
    runAnimationTool(
      'animation_render',
      { scenes: scenes.map((s) => ({ ...s, seconds: 15 })) },
      temp
    )
  )
  await assert.rejects(runAnimationTool('animation_render', { scenes }, temp, AbortSignal.abort()))
  const original = global.fetch
  try {
    global.fetch = async () => new Response('not the encoder')
    await assert.rejects(installAnimationEncoder(), /verification failed/)
  } finally {
    global.fetch = original
  }
  if (process.argv.includes('--live')) {
    await installAnimationEncoder()
    assert.equal((await animationTurn()).schemas.length, 2)
    assert.equal((await preview()).ok, false)
    for (const scene of scenes) {
      await select(scene.style)
      assert.match(
        (await runAnimationTool('animation_preview', { scenes: [scene] }, temp)).image!,
        /^data:image\/png/
      )
    }
    const layers = [
      {
        path: 'M0 -20 L20 20 L-20 20Z',
        color: '#ffffff',
        from: [0, 300, 1, 0, 0],
        to: [420, 420, 2, 180, 1]
      }
    ]
    await select('lemo-art-deco')
    const authored = {
      style: 'lemo-art-deco',
      background: '#18120f',
      ink: '#ffcc77',
      font: 'serif',
      seconds: 1,
      title: 'Ornament',
      layers: [
        { ...layers[0], stroke: 4, color: '#ffcc77' },
        {
          text: '1929',
          from: [300, 300, 1, 0, 0],
          to: [360, 300, 2, 0, 1],
          color: '#ffcc77',
          start: 0.2,
          end: 0.95
        }
      ]
    }
    const input = { scenes: [{ ...authored, title: 'Intro', layers }, authored], portrait: true }
    assert.match(
      (await runAnimationTool('animation_preview', input, temp)).image!,
      /^data:image\/png/
    )
    await assert.rejects(
      runAnimationTool(
        'animation_render',
        { scenes: [{ ...authored, style: 'editar-limpio' }] },
        temp
      )
    )
    const controller = new AbortController()
    await assert.rejects(
      runAnimationTool('animation_render', input, temp, controller.signal, () =>
        controller.abort()
      ),
      { name: 'AbortError' }
    )
    for (const [request, expected] of [
      [{ scenes: input.scenes }, DEFAULT_EXPORT],
      [input, { width: 1080, height: 1920, fps: 30 }],
      [
        { scenes: input.scenes, width: 640, height: 640, fps: 24 },
        { width: 640, height: 640, fps: 24 }
      ],
      [{ scenes: input.scenes }, { width: 960, height: 540, fps: 60 }],
      [
        { scenes: input.scenes, width: 3840, height: 2160, fps: 1 },
        { width: 3840, height: 2160, fps: 1 }
      ]
    ] as const) {
      if (expected.fps === 60)
        await writeFile(
          join(dir, 'preferences.json'),
          JSON.stringify({
            enabled: true,
            guidance: true,
            installed: [...PACK_IDS, ...LIBRARY_IDS],
            choice: { mode: 'workshop', id: 'lemo-art-deco' },
            output: expected
          })
        )
      const result = await runAnimationTool('animation_render', request, temp)
      assert.ok(result.ok, result.output)
      const out = join(temp, result.output.split('/')[0])
      assert.deepEqual(JSON.parse(await readFile(join(out, 'scenes.json'), 'utf8')), {
        ...expected,
        scenes: input.scenes
      })
      const data = await readFile(join(out, 'animation.mp4'))
      const sampleTable = data.indexOf('stsz')
      assert.ok(sampleTable > 0)
      assert.equal(data.readUInt32BE(sampleTable + 12), 2 * expected.fps)
      const player = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
      try {
        await player.loadURL('about:blank')
        const meta = await player.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
        const v=document.createElement('video');v.onloadeddata=()=>resolve([v.videoWidth,v.videoHeight,v.duration]);v.onerror=()=>reject(Error(v.error.message));v.src='data:video/mp4;base64,${data.toString('base64')}'})`)
        assert.deepEqual(meta, [expected.width, expected.height, 2])
        console.log('Verified decoded MP4', meta, expected.fps, 'fps', data.length)
      } finally {
        player.destroy()
      }
    }
    await update(['orbit'])
    assert.equal((await preview()).ok, false)
    await writeFile(join(dir, 'encoder.js'), 'corrupt')
    assert.equal((await animationTurn()).schemas.length, 0)
  }
  await resetAnimationTools()
  assert.equal((await animationTurn()).schemas.length, 0)
  assert.equal(BrowserWindow.getAllWindows().length, 0)
  console.log('Animation tools OK')
}
main()
  .then(
    () => 0,
    (e) => {
      console.error(e)
      return 1
    }
  )
  .then(async (code) => {
    await rm(temp, { recursive: true, force: true }).catch(() => {})
    app.exit(code)
  })
