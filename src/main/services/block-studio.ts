import { constants } from 'node:fs'
import { copyFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, basename } from 'node:path'
import sharp from 'sharp'
import { exportSettings, type AnimationPreferences } from '../../shared/animation-tools'
import { validateBlockStory, type BlockStory } from '../../shared/block-studio'
import type { ToolResult } from '../../shared/types'
import { blockRoot, blocksReady, invokeBlock } from './block-runtime'
import { run } from './shorts-runtime'

export type BlockCall = 'block_story_preview' | 'block_story_render'

async function writeStory(
  job: string,
  story: BlockStory,
  frame: number[],
  speech: boolean,
  signal: AbortSignal
) {
  const { voice, title, format, header, mood, fps, camera } = story
  const dialogue: string[] = []
  const scenes = story.scenes.map((s) => ({
    ...s,
    set: s.set.preset === 'classroom' ? { ...s.set, desks: [] } : s.set,
    beats: s.beats.map((b) => {
      const line = b.narrate ?? b.say
      const talk =
        b.say && !b.talk
          ? { talk: Math.min(s.seconds - b.t, Math.max(0.6, b.say.split(/\s+/).length * 0.4)) }
          : {}
      if (!line || !speech || voice !== 'speech') return { ...b, ...talk }
      const file = `line-${dialogue.length}.wav`
      dialogue.push(line.replaceAll('*', ''))
      return { ...b, ...talk, [b.narrate ? 'narrate_voice' : 'voice']: file }
    })
  }))
  if (dialogue.length) {
    await writeFile(join(job, 'lines.json'), JSON.stringify(dialogue), { signal })
    // Dialogue is data on disk, not interpolated PowerShell. Speak plain text only.
    const script = `$ErrorActionPreference='Stop'
      Add-Type -AssemblyName System.Speech
      $speaker=New-Object System.Speech.Synthesis.SpeechSynthesizer
      $lines=Get-Content -Raw -Encoding UTF8 -LiteralPath lines.json | ConvertFrom-Json
      $i=0
      foreach ($line in $lines) {
        $speaker.SetOutputToWaveFile((Join-Path (Get-Location) ('line-'+$i+'.wav')))
        $speaker.Speak([string]$line)
        $speaker.SetOutputToNull()
        $i++
      }
      $speaker.Dispose()`
    await run(
      join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      job,
      signal
    )
  }
  const narrator = story.format === 'in_this_world'
  const path = join(job, 'story.json')
  await writeFile(
    path,
    JSON.stringify(
      {
        title,
        format,
        mood,
        fps,
        camera,
        frame,
        scenes,
        cast: story.cast.map((c) => ({ ...c, face_family: 'drawn' })),
        captions: narrator ? 'word' : 'cards',
        ...(narrator
          ? {
              narrator: { voice: 'local' },
              cards: [
                {
                  type: 'title',
                  text: header || title,
                  scene: 1,
                  t: 0,
                  dur: Math.min(1.5, scenes[0].seconds)
                }
              ]
            }
          : { header: header ?? title })
      },
      null,
      2
    ),
    { signal }
  )
  return path
}

export async function runBlockStory(
  root: string,
  cwd: string,
  p: AnimationPreferences,
  name: BlockCall,
  input: unknown,
  signal?: AbortSignal,
  progress?: (chunk: string) => void
): Promise<ToolResult> {
  const stop = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(7200000)])
  stop.throwIfAborted()
  if (!p.enabled || p.choice?.mode !== 'blocks' || !blocksReady(root))
    return { ok: false, output: 'Run Full setup and select a block story format first.' }
  const story = validateBlockStory(input, [p.choice.id])
  const preview = name === 'block_story_preview'
  const tier = preview ? 'draft' : (story.tier ?? 'draft')
  const size = (n: number) => Math.max(256, Math.floor(n / 8) * 8)
  const output = exportSettings.parse({
    width: story.width ?? size(Math.min(p.output.width, p.output.height)),
    height: story.height ?? size(Math.max(p.output.width, p.output.height)),
    fps: story.fps ?? p.output.fps
  })
  const project = {
    ...story,
    ...output,
    voice: story.voice ?? (story.format === 'skit' ? 'blips' : 'speech')
  }
  const dir = blockRoot(root),
    job = await mkdtemp(join(root, '.story-'))
  try {
    const path = await writeStory(job, project, [output.width, output.height], !preview, stop)
    const check = async (mode: string, range: string[]) => {
      const result = await invokeBlock(
        dir,
        'python',
        ['-X', 'utf8', 'story.py', path, '--tier', mode, '--jobs', '1', ...range],
        stop,
        progress
      )
      if (!result.includes('STORY PASS')) throw Error('Story checks failed. ' + result.slice(-1800))
      const scenes: { folder: string; frames: number }[] = []
      for (let i = 0; i < story.scenes.length; i++) {
        const folder = join(job, 'scenes', 's' + String(i + 1).padStart(2, '0'))
        const report = JSON.parse(await readFile(join(folder, 'report.json'), 'utf8'))
        if (report.gates !== 'PASS') throw Error(`Scene ${i + 1} did not pass`)
        if (report.L1?.ok === false)
          progress?.(`Scene ${i + 1}: review composition and movement.\n`)
        scenes.push({ folder, frames: report.render?.frames ?? 0 })
      }
      return scenes
    }
    if (preview) {
      const scenes = await check('draft', ['--frames', '0-0'])
      const cols = Math.min(4, scenes.length),
        w = 220,
        h = Math.round((220 * output.height) / output.width)
      const images = await Promise.all(
        scenes.map(async ({ folder }, i) => ({
          input: await sharp(join(folder, 'out/draft/0000.png')).resize(w, h).png().toBuffer(),
          left: (i % cols) * w,
          top: Math.floor(i / cols) * h
        }))
      )
      const image = await sharp({
        create: {
          width: cols * w,
          height: Math.ceil(scenes.length / cols) * h,
          channels: 3,
          background: '#171717'
        }
      })
        .composite(images)
        .jpeg()
        .toBuffer()
      return {
        ok: true,
        image: 'data:image/jpeg;base64,' + image.toString('base64'),
        output: 'Blender scene checks passed. Opening frames in order.'
      }
    }
    progress?.('Checking scenes in Blender...\n')
    await check('none', [])
    progress?.('Rendering ' + tier + '...\n')
    const scenes = await check(tier, [])
    const video = join(job, 'finished.mp4')
    await invokeBlock(
      dir,
      'python',
      [
        '-X',
        'utf8',
        'tools/sound_mix.py',
        path,
        '--video',
        join(job, tier + '.mp4'),
        '--out',
        video,
        ...(project.voice === 'off' ? ['--no-voice'] : []),
        ...(story.music === false ? ['--no-music'] : [])
      ],
      stop
    )
    const info = JSON.parse(
      await invokeBlock(
        dir,
        'probe',
        [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_name,width,height,nb_frames',
          '-of',
          'json',
          video
        ],
        stop
      )
    )
    const stream = info.streams.find((s) => s.codec_name === 'h264')
    const scale = tier === 'draft' ? 4 : 1
    if (
      !stream ||
      stream.width !== output.width / scale ||
      stream.height !== output.height / scale ||
      !info.streams.some((s) => s.codec_name === 'aac') ||
      Number(stream.nb_frames) !== scenes.reduce((n, s) => n + s.frames, 0)
    )
      throw Error('Incomplete Blender video or audio. Export stopped.')
    const dest = await mkdtemp(join(await realpath(cwd), 'block-story-'))
    try {
      await writeFile(join(dest, 'story.json'), JSON.stringify(project, null, 2) + '\n', {
        flag: 'wx',
        signal: stop
      })
      await copyFile(video, join(dest, 'short.mp4'), constants.COPYFILE_EXCL)
      await copyFile(join(job, 'report.txt'), join(dest, 'report.txt'), constants.COPYFILE_EXCL)
      stop.throwIfAborted()
      return {
        ok: true,
        output: `${basename(dest)}/short.mp4 (${stream.width}x${stream.height}, ${output.fps} fps, ${tier})\n${basename(dest)}/story.json\n${basename(dest)}/report.txt`
      }
    } catch (error) {
      await rm(dest, { recursive: true, force: true })
      throw error
    }
  } finally {
    await rm(job, { recursive: true, force: true, maxRetries: 4 })
  }
}
