// AI video: preferences, pricing, the spending gate and job recovery. OpenRouter is mocked.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const directory = await mkdtemp(join(tmpdir(), 'roxy-video-test-'))
const cwd = join(directory, 'project')
await mkdir(cwd)
const handlers = new Map()
const sender = { mainFrame: {}, getURL: () => 'http://localhost:3117/' }
const trusted = { sender, senderFrame: sender.mainFrame }
process.env.ELECTRON_RENDERER_URL = 'http://localhost:3117'

let published
let windows = [
  { isDestroyed: () => false, webContents: { send: (_channel, state) => (published = state) } }
]
let providers = []
globalThis.__videoTest = {
  electron: {
    app: { getPath: () => directory },
    BrowserWindow: {
      getAllWindows: () => windows,
      fromWebContents: (s) => (s === sender ? {} : null)
    },
    ipcMain: { handle: (name, callback) => handlers.set(name, callback) }
  },
  repo: { listConnectedProviders: () => providers, getProviderToken: () => 'test-token' },
  timers: {
    setTimeout: async (_ms, _value, options) => {
      await new Promise((done) => setImmediate(done))
      options?.signal?.throwIfAborted()
    }
  }
}
const mocks = {
  electron: 'electron',
  '../db/repo': 'repo',
  'node:timers/promises': 'timers'
}
await build({
  entryPoints: ['src/main/services/video.ts'],
  outfile: 'test/.out/video.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  plugins: [
    {
      name: 'boundaries',
      setup(plugin) {
        plugin.onResolve({ filter: /^(electron|\.\.\/db\/repo|node:timers\/promises)$/ }, (a) => ({
          path: mocks[a.path],
          namespace: 'mock'
        }))
        plugin.onLoad({ filter: /.*/, namespace: 'mock' }, (a) => ({
          contents: `module.exports = globalThis.__videoTest[${JSON.stringify(a.path)}]`
        }))
      }
    }
  ]
})
await build({
  entryPoints: ['src/shared/video.ts'],
  outfile: 'test/.out/video-shared.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs'
})
for (const [name, entry] of [
  ['animation-shared', 'src/shared/animation.ts'],
  ['animation-sound', 'src/main/services/animation-sound.ts'],
  ['animation-act', 'src/shared/animation-act.ts']
])
  await build({
    entryPoints: [entry],
    outfile: `test/.out/${name}.cjs`,
    bundle: true,
    platform: 'node',
    format: 'cjs'
  })
const animation = require(resolve('test/.out/animation-shared.cjs'))
const { synthesize, soundPeak, musicAccents } = require(resolve('test/.out/animation-sound.cjs'))
const { ANIMATION_ACT } = require(resolve('test/.out/animation-act.cjs'))
const shared = require(resolve('test/.out/video-shared.cjs'))
const service = require(resolve('test/.out/video.cjs'))

const entry = (id, over = {}) => ({
  id,
  name: id,
  supported_aspect_ratios: ['16:9', '9:16'],
  supported_resolutions: ['1080p', '720p'],
  supported_durations: [8, 4, 6],
  generate_audio: true,
  required_input_modalities: ['text'],
  output_modalities: [{ type: 'video', supported_parameters: { generate_audio: {} } }],
  pricing_skus: {
    duration_seconds_with_audio: '0.40',
    duration_seconds_without_audio: '0.20',
    duration_seconds_with_audio_720p: '0.10'
  },
  ...over
})
const catalog = {
  data: [
    entry('google/veo-3.1'),
    entry('google/gemini-omni-1.2-flash', {
      supported_durations: [3, 4, 5, 6],
      output_modalities: [{ type: 'video', supported_parameters: {} }],
      pricing_skus: { duration_seconds_with_audio: '0.10' }
    }),
    entry('only/landscape', { supported_aspect_ratios: ['16:9'] }),
    entry('needs/image', { required_input_modalities: ['text', 'image'] }),
    entry('no/durations', { supported_durations: [-1] })
  ]
}

try {
  // ---- Shared logic ----
  const defaults = shared.videoPreferences(null)
  assert.equal(defaults.enabled, false, 'off until the user turns it on')
  assert.equal(shared.videoPreferences({ enabled: 1, format: 'square' }).format, 'horizontal')
  const models = shared.videoModels(catalog)
  assert.deepEqual(
    models.map((m) => [m.id, m.audio]),
    [
      ['google/gemini-omni-1.2-flash', 'always'],
      ['google/veo-3.1', 'toggle']
    ],
    'only priced-by-length text-to-video models that do both formats'
  )
  assert.deepEqual(shared.videoModels({ data: 'nope' }), [])
  const veo = models[1]
  assert.deepEqual(veo.resolutions, ['720p', '1080p'])
  assert.deepEqual(shared.fitVideoSettings(veo, { resolution: '4K', duration: 30, audio: false }), {
    resolution: '1080p',
    duration: 8,
    audio: false
  })
  const price = (pricing, settings) =>
    shared.estimateVideoCost(
      { ...veo, pricing },
      { resolution: '720p', duration: 10, audio: true, ...settings }
    )
  const near = (actual, expected) => assert(Math.abs(actual - expected) < 1e-9, `${actual}`)
  near(price(veo.pricing), 1)
  near(price(veo.pricing, { resolution: '1080p' }), 4)
  near(price(veo.pricing, { audio: false }), 2)
  near(price({ cents_per_video_output_second_720p: '14' }), 1.4)
  near(
    price({ cents_per_second_output_low_720p: '10', cents_per_second_output_high_720p: '12' }),
    1.2
  )
  near(price({ video_tokens: '0.000007' }), 1.512)
  assert.equal(price({ something_new: '3' }), null, 'unknown pricing is never guessed')
  const prefs = { ...defaults, model: 'google/veo-3.1', format: 'vertical' }
  const resolved = shared.resolveVideoRequest({ prompt: ' A cat ' }, prefs, models)
  assert.deepEqual(shared.videoBody(resolved.request, veo), {
    model: 'google/veo-3.1',
    prompt: 'A cat',
    aspect_ratio: '9:16',
    resolution: '1080p',
    duration: 6,
    generate_audio: true
  })
  const override = shared.resolveVideoRequest({ prompt: 'x', format: 'horizontal' }, prefs, models)
  assert.equal(override.request.format, 'horizontal', 'the request beats the saved default')
  for (const bad of [
    { prompt: '' },
    { prompt: 'x', format: 'constructor' },
    { prompt: 'x', duration: 5 },
    { prompt: 'x', resolution: '8K' },
    { prompt: 'x', model: 'missing/model' }
  ])
    assert.equal(shared.resolveVideoRequest(bad, prefs, models).ok, false, JSON.stringify(bad))
  assert.equal(
    'generate_audio' in shared.videoBody({ ...resolved.request, model: models[0].id }, models[0]),
    false
  )
  assert.equal(shared.videoGuidance(defaults, true), undefined)
  const guidance = shared.videoGuidance({ ...prefs, enabled: true }, true)
  assert(guidance.includes('vertical format'))
  assert(guidance.includes('vertical 1080x1920'), 'the saved format also sizes animations')
  assert.match(guidance, /default is ANIMATION/)
  const missing = shared.videoGuidance({ ...prefs, enabled: true }, false)
  assert.match(missing, /must be installed in Settings/)
  assert(!missing.includes('animation_start'), 'tools that are absent are not advertised')

  // ---- Animation: free default, template, report and soundtrack ----
  assert.equal(defaults.mode, 'animation')
  assert.equal(shared.videoPreferences({ mode: 'free', animationLength: 7 }).animationLength, 15)
  const html = animation.animationTemplate('vertical', 12)
  assert.match(html, /data-duration="12" data-width="1080" data-height="1920"/)
  assert(!/https?:/.test(html), 'a composition never needs the network')
  const dot = (n) => ({
    severity: 'warning',
    code: 'overflow',
    selector: `#a > i:nth-of-type(${n})`,
    message: 'out'
  })
  const report = animation.animationReport(
    'log line\n' +
      JSON.stringify({
        ok: false,
        layout: { findings: [dot(1), dot(2), dot(3)] },
        lint: { findings: [{ severity: 'error', code: 'bad', message: 'broken' }] }
      })
  )
  assert.equal(report.ok, false)
  assert.match(report.text, /^Check failed\.\nERROR \[lint\].*broken\n.*\(3 similar\)$/)
  assert.equal(animation.animationReport('crash').ok, false)
  const scene = { message: ' Hi\n there ', picture: 'A lamp turns on', layout: 'Full frame' }
  assert.equal(animation.animationStoryboard([scene])[0].message, 'Hi there')
  for (const bad of [undefined, [], [null], [{ ...scene, picture: ' ' }], Array(61).fill(scene)])
    assert.equal(animation.animationStoryboard(bad), undefined)
  assert.match(
    animation.animationReview(animation.animationStoryboard([scene, scene])),
    /\n2\..*A lamp turns on/
  )
  assert(!animation.animationReview(undefined).includes('Planned scenes'))
  assert.deepEqual(
    animation.ANIMATION_SCHEMAS[0].function.parameters.required,
    ['name', 'scenes'],
    'a project starts from a storyboard'
  )
  assert.deepEqual(animation.ANIMATION_SCHEMAS.at(-1).function.parameters.required, [
    'project',
    'review'
  ])
  const seen = 'A pig stands on the ground line'
  const two = animation.animationStoryboard([scene, scene])
  assert.equal(animation.animationReviewGap([seen, seen], two), undefined)
  for (const bad of [undefined, 'ok', [seen], [seen, 'ok'], [seen, null]])
    assert.match(animation.animationReviewGap(bad, two), /needs 2 entries/)
  const edge = (n) => ({ code: 'safe', selector: `#t${n}`, message: 'T is outside the safe area' })
  assert.match(
    animation.animationReport(
      JSON.stringify({ ok: true, layout: { findings: [edge(1), edge(2)] } })
    ).text,
    /^Check passed\.\n.*\(2 similar\)$/,
    'app-button advice takes one line'
  )
  const twoTone = '<g fill="currentColor"><path d="M0 0" opacity=".2"/><path d="M1 1"/></g>'
  const pictures = {
    width: 32,
    icons: {
      pig: { body: '<path fill="#F8312F" d="M0 0"/>' },
      'pig-dark': { body: twoTone },
      'traffic-light': { body: twoTone },
      'piggy-bank-duotone': { body: twoTone },
      evil: { body: '<script>1</script>' },
      remote: { body: '<use href="https://x.example/a"/>' },
      handler: { body: '<path onload="x()"/>' },
      local: { body: '<path fill="url(#a)"/><use href="#b"/>' }
    }
  }
  assert.deepEqual(animation.searchArt('flat', pictures, 'Pigs'), ['pig', 'piggy-bank-duotone'])
  assert.deepEqual(animation.searchArt('flat', pictures, 'light'), ['traffic-light'])
  assert.deepEqual(animation.searchArt('twotone', pictures, 'piggy bank'), ['piggy-bank'])
  assert.deepEqual(animation.searchArt('flat', pictures, '¿?'), [])
  const drawn = animation.artSvg('twotone', pictures, 'piggy-bank', {
    color: '#123456',
    fill: '#abcdef'
  })
  assert.match(drawn.svg, /color="#123456".*fill="#abcdef"/)
  assert.match(
    animation.artSvg('flat', pictures, 'pig', { colors: { '#f8312f': '#00ff00' } }).svg,
    /fill="#00ff00"/
  )
  assert(animation.artSvg('flat', pictures, 'local'), 'references inside the picture are kept')
  for (const name of ['evil', 'remote', 'handler', 'nope', '../pig', 'constructor'])
    assert.equal(animation.artSvg('flat', pictures, name), undefined, name)
  assert.equal(animation.artSvg('flat', pictures, 'pig', { color: '"><script>' }), undefined)
  const item = (name, extra) => ({ name, title: name, description: '', tags: [], ...extra })
  const items = animation.animationComponents([
    item('wide-chart', { dimensions: { width: 1920, height: 1080 } }),
    item('tall-chart', { dimensions: { width: 1080, height: 1920 } }),
    item('ink-reveal', { tags: ['chart'] }),
    item('aurora', { tags: ['chart'] }),
    item('../evil'),
    item('--help'),
    null
  ])
  assert.deepEqual(
    items.map((i) => i.name),
    ['wide-chart', 'tall-chart', 'ink-reveal'],
    'unsafe names and items the pinned registry cannot install are dropped'
  )
  const search = (query, format) =>
    animation.searchAnimationComponents(items, query, format).map((i) => i.name)
  assert.deepEqual(search('Charts', 'vertical'), ['tall-chart', 'wide-chart', 'ink-reveal'])
  assert.equal(search('charts', 'horizontal')[0], 'wide-chart')
  assert.deepEqual(search('', 'vertical'), [])
  assert.deepEqual(animation.animationComponents({ nope: 1 }), [])
  assert.deepEqual(animation.animationTheme('a{--x:var(--brand,red);b:var(--x);c:var(--bg)}'), [
    '--brand',
    '--bg'
  ])
  const guidanceText = animation.animationGuidance('vertical', 15, true)
  const sound = {
    duration: 2,
    bpm: 120,
    mood: 'dark',
    groove: [0, 1],
    hits: [1],
    whooshes: [0.5],
    clicks: [],
    finish: 1.2
  }
  const wav = synthesize(sound)
  assert.equal(wav.length, 44 + 2 * 44_100 * 4)
  assert.equal(wav.toString('latin1', 0, 4), 'RIFF')
  assert(
    wav.subarray(44).some((byte) => byte),
    'not silent'
  )
  assert(wav.equals(synthesize(sound)), 'the same input gives the same track')
  // An effect whose hit comes 0.5s into its file still hits exactly when asked.
  const quiet = { duration: 3, bpm: 120, mood: 'bright', hits: [], whooshes: [], clicks: [] }
  const late = new Float32Array(44_100).map((_, i) => (i > 22_050 && i < 24_000 ? 0.05 : 0))
  const knock = { left: late, right: late, volume: 1 }
  assert(Math.abs(soundPeak(knock).at - 0.5) < 0.011)
  const onset = (buffer) => {
    for (let i = 0; i < (buffer.length - 44) / 4; i++)
      if (Math.abs(buffer.readInt16LE(44 + i * 4)) > 3000) return i / 44_100
    return -1
  }
  const mix = (effect) => synthesize({ ...quiet, effects: [{ ...knock, ...effect }] })
  assert(Math.abs(onset(mix({ at: 2, align: 'peak' })) - 2) < 0.02, 'the hit lands on the event')
  assert(Math.abs(onset(mix({ at: 1, align: 'start' })) - 1.5) < 0.02)
  assert(onset(mix({ at: 0.1, align: 'peak' })) < 0.13, 'a lead before the video is cut')
  assert.equal(onset(mix({ at: 1, align: 'start', length: 0.3 })), -1, 'length trims')
  const silent = { ...knock, left: new Float32Array(9), right: new Float32Array(9), at: 1 }
  assert.equal(onset(synthesize({ ...quiet, effects: [silent] })), -1)

  // Recorded music: even level whatever the source, effects still on top, a soft end.
  const tone = (gain) =>
    new Float32Array(3 * 44_100).map((_, i) => Math.sin(i / 20) * gain * (i > 66_150 ? 3 : 1))
  const track = (gain) => ({ left: tone(gain), right: tone(gain), volume: 1 })
  const bed = synthesize({ ...quiet, track: track(0.01) })
  const loud = synthesize({ ...quiet, track: track(0.2) })
  const level = (buffer, at) => Math.abs(buffer.readInt16LE(44 + Math.round(at * 44_100) * 4))
  assert(Math.abs(level(bed, 1) - level(loud, 1)) < 400, 'quiet and loud tracks even out')
  assert(level(bed, 2.999) < 100, 'the music fades out')
  assert.deepEqual(
    musicAccents(track(0.1)).filter((at) => Math.abs(at - 1.5) < 0.06).length,
    1,
    'a jump in level is reported as an accent'
  )
  const hash = 'a'.repeat(64)
  const row = (path, source, length = '0.5') =>
    [`sounds/${source}/${path}`, source, 'money', length, 48000, 2, 'pcm', hash, ''].join(',')
  const sounds = animation.soundCatalog(
    [
      'path,source,category,duration_s,sample_rate,channels,format,sha256,duplicates_removed',
      row('money/money-coin-drop.wav', 'sfx-kit'),
      row('coin-1.wav', 'plinkfx'),
      row('coin-2.wav', 'plinkfx'),
      row('coin-1.ogg', 'plinkfx'),
      row('money/shop-bell.wav', 'sfx-kit'),
      row('music-beds/calm-coin.mp3', 'soundkit'),
      row('drop-1.wav', 'soundkit', '97391.7'),
      row('x/coin.wav', 'lavender-cc0-sounds'),
      row('../../coin.wav', 'sfx-kit'),
      'broken'
    ].join('\r\n')
  )
  assert.deepEqual(
    sounds.map((s) => s.name),
    ['sfx-kit:money-coin-drop', 'plinkfx:coin', 'sfx-kit:shop-bell'],
    'one take each, only effects from named collections, no unsafe paths'
  )
  const beds = animation.musicCatalog(
    [
      row('music-beds/techno-drive.mp3', 'soundkit', '113.1'),
      row('music-beds/unlisted.mp3', 'soundkit', '90'),
      row('sfx/techno-drive.mp3', 'soundkit')
    ].join('\n')
  )
  assert.deepEqual([...beds.keys()], ['techno-drive'], 'only listed tracks')
  const styles = Object.values(animation.ANIMATION_MUSIC).map((t) => t.style)
  for (const style of animation.MUSIC_STYLES)
    assert(styles.filter((each) => each === style).length >= 2, `${style} offers a choice`)
  const hear = (query) => animation.searchSounds(sounds, query).map((s) => s.name)
  assert.equal(hear('coin drops')[0], 'sfx-kit:money-coin-drop')
  assert.deepEqual(hear('coin').length, 2)
  assert(hear('money').includes('sfx-kit:shop-bell'), 'the category also matches')
  assert.deepEqual(hear('¿?'), [])
  assert.match(html, /assets\/act\.js/)
  for (const action of ['fall', 'into', 'react', 'grow', 'shake', 'split', 'camera', 'count']) {
    assert(ANIMATION_ACT.includes(`    ${action}(`), action)
    assert(guidanceText.includes(`a.${action}(`), `${action} is taught`)
  }
  new Function('window', ANIMATION_ACT)({})
  assert.equal(shared.videoFileStem('¡Café al AMANECER! ../../x'), 'cafe-al-amanecer-x')
  assert.equal(shared.videoFileStem('日本'), 'video')

  // ---- Service ----
  service.registerVideoIpc()
  const call = (name, ...args) => handlers.get(name)(trusted, ...args)
  const calls = []
  let jobs = []
  let submit = () => Response.json({ id: 'job-1', status: 'pending' }, { status: 202 })
  let content = () => new Response('MP4DATA', { headers: { 'content-type': 'video/mp4' } })
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options })
    if (String(url).endsWith('/videos/models')) return Response.json(catalog)
    if (options.method === 'POST') return submit()
    if (String(url).includes('/content')) return content()
    const next = jobs.shift()
    if (next instanceof Error) throw next
    if (next instanceof Response) return next
    return Response.json(next ?? { status: 'in_progress' })
  }
  const posts = () => calls.filter((c) => c.options.method === 'POST').length
  const done = { status: 'completed', usage: { cost: 0.6 } }
  const run = (name, input, signal) => {
    const chunks = []
    return service
      .runVideoTool(name, input, cwd, (c) => chunks.push(c), signal)
      .then((result) => ({ ...result, chunks }))
  }
  const pendingId = async () => {
    for (let i = 0; i < 200; i++) {
      if (published?.confirmations.length) return published.confirmations[0].id
      await new Promise((r) => setTimeout(r, 5))
    }
    throw new Error('no confirmation was shown')
  }

  assert.deepEqual(await service.videoTurn(), { schemas: [] })
  assert.equal((await run('video_generate', { prompt: 'x' })).ok, false)
  await assert.rejects(handlers.get('video:state')({ sender: {}, senderFrame: {} }))
  assert.deepEqual(await handlers.get('video:update')({ sender: {} }, { enabled: true }), {
    ok: false,
    error: 'permission'
  })
  for (const bad of [null, { format: 'square' }, { extra: 1 }, { duration: 0 }])
    assert.deepEqual(await call('video:update', bad), { ok: false, error: 'invalid' })
  assert.deepEqual(await call('video:update', { enabled: true, format: 'vertical' }), { ok: true })
  assert.equal(
    JSON.parse(await readFile(join(directory, 'video-tools/preferences.json'), 'utf8')).format,
    'vertical',
    'the chosen format is remembered'
  )
  assert.equal((await service.videoTurn()).schemas.length, 2)
  assert.deepEqual(await call('video:update', { mode: 'paid' }), { ok: false, error: 'invalid' })
  assert.match(
    (await run('animation_start', { name: 'x' })).output,
    /not installed.*Settings > AI Video/,
    'the agent is told who installs the engine'
  )
  // A partial folder without the verified marker is not an engine.
  await mkdir(join(directory, 'video-tools/engine'), { recursive: true })
  assert.equal((await call('video:state')).engine.installed, false)
  // An untrusted page cannot start the download.
  await handlers.get('video:install')({ sender: {} })
  assert.equal((await call('video:state')).engine.phase, null)

  assert.match((await run('video_generate', { prompt: 'x' })).output, /No OpenRouter account/)
  const provider = { id: 'or', seedId: 'openrouter', hasCredential: true, enabled: true }
  providers = [{ ...provider, baseURL: 'https://proxy.example/v1' }]
  assert.match(
    (await run('video_generate', { prompt: 'x' })).output,
    /No OpenRouter account/,
    'a key for a custom endpoint is never sent to OpenRouter'
  )
  providers = [{ ...provider, baseURL: 'https://openrouter.ai/api/v1' }]

  // Declining, and having no window to ask in, both spend nothing.
  let result = run('video_generate', { prompt: 'A cat' })
  await call('video:confirm', await pendingId(), false)
  assert.match((await result).output, /Nothing was submitted/)
  const shown = windows
  windows = []
  assert.match((await run('video_generate', { prompt: 'A cat' })).output, /Nothing was submitted/)
  windows = shown
  const stop = new AbortController()
  result = run('video_generate', { prompt: 'A cat' }, stop.signal)
  await pendingId()
  stop.abort()
  assert.equal((await result).ok, false)
  result = run('video_generate', { prompt: 'A cat' })
  await pendingId()
  await call('video:update', { enabled: false })
  assert.equal((await result).ok, false, 'turning the add-on off declines what is waiting')
  await call('video:update', { enabled: true })
  assert.equal(posts(), 0, 'nothing is submitted without approval')

  // Approved: defaults are sent, outages while polling are tolerated, the clip is saved.
  const generate = async (input = { prompt: 'A cat', name: 'Gato Feliz' }, signal) => {
    const running = run('video_generate', input, signal)
    await call('video:confirm', await pendingId(), true)
    return running
  }
  jobs = [{ status: 'in_progress' }, new Error('offline'), new Response('', { status: 502 }), done]
  result = await generate()
  assert.equal(result.ok, true, result.output)
  assert.match(result.output, /Saved videos\/gato-feliz-vertical\.mp4\nCost: US\$0\.60\nJob: job-1/)
  assert.equal(await readFile(join(cwd, 'videos/gato-feliz-vertical.mp4'), 'utf8'), 'MP4DATA')
  const body = JSON.parse(calls.find((c) => c.options.method === 'POST').options.body)
  assert.equal(body.aspect_ratio, '9:16')
  assert(!('generate_audio' in body))
  assert(calls.every((c) => c.url.startsWith('https://openrouter.ai/api/v1/videos')))
  assert.equal(calls[0].options.headers, undefined, 'the public catalog gets no key')
  jobs = [done]
  assert.match((await generate()).output, /gato-feliz-vertical-2\.mp4/, 'clips are never replaced')

  // Failures report, and never submit twice.
  const before = posts()
  jobs = [{ status: 'failed', error: 'Content policy' }]
  assert.match((await generate()).output, /failed\. Content policy/)
  submit = () => Response.json({ error: { message: 'Insufficient credits' } }, { status: 402 })
  assert.match((await generate()).output, /HTTP 402: Insufficient credits/)
  submit = () => {
    throw new Error('socket closed')
  }
  assert.match((await generate()).output, /outcome is unknown.*do not resubmit/)
  submit = () => Response.json({ id: '../evil' })
  assert.match((await generate()).output, /no usable job id/)
  submit = () => Response.json({ id: 'job-9' })
  const stopped = new AbortController()
  const waiting = generate(undefined, stopped.signal)
  for (let i = 0; i < 200 && posts() < before + 5; i++) await new Promise((r) => setTimeout(r, 5))
  stopped.abort()
  assert.match((await waiting).output, /job-9 was already submitted.*video_download/)
  assert.equal(posts(), before + 5)

  // Recovery downloads the same job without paying again.
  jobs = [done]
  result = await run('video_download', { job_id: 'job-9', name: 'rescate' })
  assert.match(result.output, /Saved videos\/rescate\.mp4/)
  assert.equal((await run('video_download', { job_id: '../x' })).ok, false)
  jobs = [done]
  content = () => new Response('<html>', { headers: { 'content-type': 'text/html' } })
  assert.match((await run('video_download', { job_id: 'job-9' })).output, /not a video/)
  assert.equal(posts(), before + 5)
  assert.deepEqual(
    (await readdir(join(cwd, 'videos'))).filter((name) => name.endsWith('.partial')),
    []
  )

  await service.resetVideoTools()
  assert.equal((await call('video:state')).preferences.enabled, false)
  console.log('AI video tests passed')
} finally {
  await rm(directory, { recursive: true, force: true })
}
