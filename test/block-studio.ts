import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { blockSelection, validateBlockStory, blockFormats } from '../src/shared/block-studio'
import {
  animationSchemas,
  animationGuidance,
  DEFAULT_EXPORT,
  type AnimationState
} from '../src/shared/animation-tools'
import { installBlocks, blocksReady } from '../src/main/services/block-runtime'
import { runBlockStory } from '../src/main/services/block-studio'

const state: AnimationState = {
  alpineReady: false,
  choice: { mode: 'blocks', id: 'skit' },
  blockReady: true,
  studioReady: false,
  ready: false,
  enabled: true,
  guidance: true,
  installed: [],
  output: DEFAULT_EXPORT,
  downloading: false
}
const skit = {
  title: 'Class dismissed?',
  format: 'skit',
  camera: 'static_wide',
  fps: 12,
  cast: [
    {
      name: 'Pip',
      shirt: '#288B87',
      pants: '#364568',
      skin: '#C78C65',
      hair_style: 'spiky',
      face: 'smile'
    }
  ],
  scenes: [
    {
      set: { preset: 'classroom' },
      seconds: 3,
      cast: [{ name: 'Pip', at: [0, 0], yaw: 0 }],
      beats: [
        { t: 0.25, who: 'Pip', pose: 'wave_R', face: 'grin', say: 'See you!', talk: 0.8 },
        { t: 1.65, who: 'Pip', pose: 'shock', face: 'worry', say: 'Another test?', talk: 1 }
      ]
    }
  ]
}
const story = {
  ...skit,
  title: 'The weather school',
  format: 'in_this_world',
  scenes: [
    {
      ...skit.scenes[0],
      seconds: 4,
      beats: [
        {
          t: 0.1,
          who: 'Pip',
          pose: 'think_R',
          narrate: 'In this world, every smile makes sunshine.'
        },
        { t: 2.5, who: 'Pip', pose: 'cheer', face: 'grin' }
      ]
    }
  ]
}
async function main() {
  assert.equal(blockSelection.safeParse(['skit', 'skit']).success, false)
  assert.equal(blockSelection.safeParse(['unknown']).success, false)
  assert.equal(animationSchemas({ ...state, blockReady: false }).length, 0)
  assert.equal(animationSchemas({ ...state, enabled: false }).length, 0)
  assert.equal(animationSchemas({ ...state, choice: null }).length, 0)
  assert.deepEqual(
    animationSchemas(state).map((t) => t.function.name),
    ['block_story_preview', 'block_story_render']
  )
  assert.match(animationGuidance(state)!, /skit/)
  assert.doesNotMatch(animationGuidance(state)!, /in_this_world/)
  assert.equal(animationGuidance({ ...state, guidance: false }), undefined)
  assert.throws(() => validateBlockStory(story, ['skit']), /Select/)
  assert.throws(
    () => validateBlockStory({ ...skit, format: 'in_this_world' }, blockFormats),
    /narrate/
  )
  assert.throws(
    () =>
      validateBlockStory({ ...skit, scenes: [{ ...skit.scenes[0], seconds: 1 }] }, blockFormats),
    /timing|inside/
  )
  assert.throws(() =>
    validateBlockStory(
      {
        ...story,
        scenes: [{ ...story.scenes[0], beats: [{ t: 0, who: 'Pip', voice: 'outside.wav' }] }]
      },
      blockFormats
    )
  )
  for (const sample of [skit, story]) validateBlockStory(sample, blockFormats)
  if (!process.argv.includes('--live')) return
  const tmp = await mkdtemp(join(tmpdir(), 'roxy-block-test-'))
  const root = process.env.ROXY_BLOCK_TEST_ROOT || join(tmp, 'runtime')
  const cwd = process.env.ROXY_BLOCK_EXAMPLES || tmp
  try {
    if (!process.env.ROXY_BLOCK_TEST_ROOT)
      await installBlocks(root, AbortSignal.timeout(1800000), async (stage) => console.log(stage))
    assert(blocksReady(root))
    const check = await runBlockStory(
      root,
      cwd,
      state,
      'block_story_preview',
      skit,
      undefined,
      console.log
    )
    assert.match(check.image!, /^data:image\/jpeg/)
    for (const input of [skit, story]) {
      state.choice = { mode: 'blocks', id: input === skit ? 'skit' : 'in_this_world' }
      const result = await runBlockStory(
        root,
        cwd,
        state,
        'block_story_render',
        input,
        undefined,
        console.log
      )
      console.log(result.output)
      assert(result.ok)
      const output = join(cwd, result.output.split('/')[0])
      assert.match(await readFile(join(output, 'report.txt'), 'utf8'), /REPORT PASS/)
      assert.equal(
        JSON.parse(await readFile(join(output, 'story.json'), 'utf8')).format,
        input.format
      )
      assert.equal((await readFile(join(output, 'short.mp4'))).toString('ascii', 4, 8), 'ftyp')
    }
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 4 })
  }
}
main().then(
  () => console.log('Block Studio OK'),
  (err) => {
    console.error(err)
    process.exitCode = 1
  }
)
