import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { animationGuidance, animationSchemas, DEFAULT_EXPORT } from '../src/shared/animation-tools'
import { shortIds, shortProject, shortSelection } from '../src/shared/shorts-studio'
import { runShort } from '../src/main/services/shorts-studio'
import { installStudio, runtimeReady } from '../src/main/services/shorts-runtime'

async function test() {
  const state = {
    alpineReady: false,
    blockReady: false,
    enabled: true,
    ready: false,
    studioReady: true,
    choice: { mode: 'shorts' as const, id: shortIds[0] },
    guidance: true,
    installed: [],
    downloading: false,
    output: DEFAULT_EXPORT
  }
  assert.equal(shortIds.length, 8)
  assert.equal(shortSelection.safeParse(['unknown']).success, false)
  assert.equal(shortSelection.safeParse([shortIds[1], shortIds[1]]).success, false)
  assert.deepEqual(
    animationSchemas(state).map((s) => s.function.name),
    ['shorts_preview', 'shorts_render', 'shorts_guide']
  )
  for (const id of shortIds)
    assert.ok(animationGuidance({ ...state, choice: { mode: 'shorts', id } })?.includes(id))
  assert.equal(animationSchemas({ ...state, choice: null }).length, 0)
  assert.equal(animationSchemas({ ...state, studioReady: false }).length, 0)
  assert.equal(animationSchemas({ ...state, enabled: false }).length, 0)
  assert.equal(animationSchemas({ ...state, guidance: false }).length, 2)
  const project = {
    scenes: shortIds.map((_, i) => ({
      preset: shortIds[0],
      seconds: 1,
      title: `Test ${i + 1}`,
      camera: 'orbit'
    })),
    words: [
      { text: 'Lights', start: 0, end: 1 },
      { text: 'Camera', start: 2, end: 3 }
    ],
    width: 270,
    height: 480,
    fps: 5,
    audio: 'tone.wav'
  }
  assert(shortProject.safeParse(project).success)
  assert(!shortProject.safeParse({ ...project, code: 'arbitrary' }).success)
  if (!process.argv.includes('--live')) return
  const temp = await mkdtemp(join(tmpdir(), 'roxy-shorts-'))
  const root = process.env.ROXY_SHORTS_TEST_ROOT || join(temp, 'private')
  try {
    if (!process.env.ROXY_SHORTS_TEST_ROOT)
      await installStudio(
        root,
        resolve('resources/shorts-studio'),
        AbortSignal.timeout(1200000),
        async (s) => console.log(s)
      )
    assert(runtimeReady(root))
    for (const preset of [...shortIds, 'captions']) {
      if (preset !== 'captions') state.choice.id = shortIds.find((id) => id === preset)!
      const guide = await runShort(root, temp, state, 'shorts_guide', { preset })
      assert.ok(guide.ok && guide.output.length > 500)
    }
    assert(!(await runShort(root, temp, state, 'shorts_render', project)).ok)
    state.choice.id = shortIds[0]
    await assert.rejects(
      runShort(root, temp, state, 'shorts_render', {
        ...project,
        words: [{ text: 'Bad', start: 2, end: 1 }]
      }),
      /timings/
    )
    await assert.rejects(
      runShort(root, temp, state, 'shorts_preview', project, AbortSignal.abort()),
      { name: 'AbortError' }
    )
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=320:duration=8',
      join(temp, 'tone.wav')
    ])
    const preview = await runShort(root, temp, state, 'shorts_preview', project)
    assert.match(preview.image!, /^data:image\/png/)
    const result = await runShort(
      root,
      temp,
      state,
      'shorts_render',
      project,
      undefined,
      console.log
    )
    const path = join(temp, result.output.split('/')[0])
    assert.deepEqual(JSON.parse(await readFile(join(path, 'short.json'), 'utf8')), project)
    const file = join(path, 'short.mp4')
    const probe = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_streams', file], {
        encoding: 'utf8'
      })
    )
    const video = probe.streams.find((s) => s.codec_type === 'video')
    assert.deepEqual(
      [video.width, video.height, video.nb_frames, video.codec_name],
      [270, 480, '40', 'h264']
    )
    assert.ok(probe.streams.some((s) => s.codec_type === 'audio'))
    const frames = execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-i',
      file,
      '-vf',
      'fps=1,scale=32:48',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-'
    ])
    const samples = new Set<string>()
    for (let i = 0; i < 8; i++) {
      const frame = frames.subarray(i * 4608, (i + 1) * 4608)
      assert(Math.max(...frame) > 120 && Math.min(...frame) < 100)
      samples.add(frame.toString('base64'))
    }
    assert.equal(samples.size, 8)
    if (process.env.ROXY_SHORTS_EXAMPLE)
      await writeFile(process.env.ROXY_SHORTS_EXAMPLE, await readFile(file), { flag: 'wx' })
    console.log(
      'Verified all 8 guides and a single-preset render with audio, captions and 40 H.264 frames'
    )
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 4 })
  }
}
test().then(
  () => console.log('Shorts Studio OK'),
  (e) => {
    console.error(e)
    process.exitCode = 1
  }
)
