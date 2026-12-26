import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { alpineFormats, alpineSelection, validateAlpine, alpineGuides } from '../src/shared/alpine'
import {
  animationSchemas,
  animationGuidance,
  DEFAULT_EXPORT,
  type AnimationState
} from '../src/shared/animation-tools'
import { alpineChecks, installAlpine } from '../src/main/services/alpine-runtime'
import { runAlpine } from '../src/main/services/alpine'

async function main() {
  const state: AnimationState = {
    enabled: true,
    guidance: true,
    output: DEFAULT_EXPORT,
    choice: { mode: 'alpine', id: 'tower' },
    alpineReady: true,
    blockReady: false,
    studioReady: false,
    ready: false,
    downloading: false,
    installed: []
  }
  assert.equal(alpineSelection.safeParse(['flight', 'flight']).success, false)
  assert.equal(animationSchemas({ ...state, enabled: false }).length, 0)
  assert.equal(animationSchemas({ ...state, alpineReady: false }).length, 0)
  assert.equal(animationSchemas({ ...state, choice: null }).length, 0)
  assert.deepEqual(
    animationSchemas(state).map((t) => t.function.name),
    ['alpine_preview', 'alpine_render', 'alpine_guide']
  )
  assert.match(animationGuidance(state)!, /tower/)
  assert.doesNotMatch(animationGuidance(state)!, /flight/)
  assert.equal(animationGuidance({ ...state, guidance: false }), undefined)
  assert.equal(animationSchemas({ ...state, guidance: false }).length, 2)
  const base = { seconds: 5, preset: 'tower' }
  assert.throws(() => validateAlpine(base, ['flight']), /Select/)
  for (const patch of [
    { seconds: 181 },
    { code: 'untrusted' },
    { narration: 'a', audio: 'file.wav' },
    { words: [{ s: 1, e: 0, w: 'bad' }] },
    { beats: [{ at: 5 }] },
    {
      shots: [
        {
          keys: [
            { at: 0, aim: [0, 0, 0], eye: [0, 0, 0], fov: 45 },
            { at: 1, aim: [0, 0, 0], eye: [0, 1, 2], fov: 40 }
          ]
        }
      ]
    }
  ])
    assert.throws(() => validateAlpine({ ...base, ...patch }, [...alpineFormats]))
  if (!process.argv.includes('--live')) return
  const tmp = await mkdtemp(join(tmpdir(), 'roxy-alpine-'))
  const root = process.env.ROXY_ALPINE_TEST_ROOT || join(tmp, 'runtime')
  const resources = resolve('resources/animation-engine')
  try {
    if (!process.env.ROXY_ALPINE_TEST_ROOT)
      await installAlpine(root, AbortSignal.timeout(1800000), async (stage) => console.log(stage))
    assert.ok(alpineChecks(root).test)
    for (const topic of alpineGuides)
      assert.ok(
        (await runAlpine(root, resources, tmp, state, 'alpine_guide', { topic })).output.length >
          120
      )
    await assert.rejects(
      runAlpine(root, resources, tmp, state, 'alpine_render', base, AbortSignal.abort()),
      { name: 'AbortError' }
    )
    const preview = await runAlpine(root, resources, tmp, state, 'alpine_preview', {
      ...base,
      cast: [
        {
          actor: { style: 'plain' },
          origin: [1, 0, -1],
          yaw: 0,
          action: 'wave',
          start: 0.1,
          end: 4
        }
      ],
      props: [
        {
          shape: 'ball',
          size: [0.3, 0.3, 0.3],
          material: 'light',
          from: [0, 2, 0],
          to: [1, 3, 0],
          start: 0.1,
          end: 4
        }
      ]
    })
    assert.match(preview.image!, /^data:image\/jpeg/)
    for (const preset of alpineFormats) {
      state.choice = { mode: 'alpine', id: preset }
      const input = { ...base, preset, narration: 'A silver bell wakes the valley.' }
      const result = await runAlpine(
        root,
        resources,
        tmp,
        state,
        'alpine_render',
        input,
        undefined,
        (s) => process.stdout.write(s)
      )
      assert.ok(result.ok)
      const out = join(tmp, result.output.split('/')[0])
      const json = async (name: string) =>
        JSON.parse(await readFile(join(out, name + '.json'), 'utf8'))
      assert.equal((await json('scene')).preset, preset)
      const words = await json('words')
      assert.ok(words.length > 3 && words.every((w) => w.s >= 0 && w.e > w.s && w.e <= 5))
      assert.ok((await json('checks')).passed, result.output)
      assert.equal((await readFile(join(out, 'short.mp4'))).toString('ascii', 4, 8), 'ftyp')
      assert.ok((await readFile(join(out, 'sheet.jpg'))).length > 5000)
    }
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 4 })
  }
}
main().then(
  () => console.log('Animation Engine OK'),
  (error) => {
    console.error(error)
    process.exitCode = 1
  }
)
