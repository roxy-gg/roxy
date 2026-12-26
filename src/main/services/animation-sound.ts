/**
 * A small deterministic synthesizer, so an animated video can have an original
 * soundtrack that lands on its cuts without a music license or a paid model.
 */
export interface SoundOptions {
  duration: number
  bpm: number
  mood: 'bright' | 'dark'
  groove?: [number, number]
  hits: number[]
  whooshes: number[]
  clicks: number[]
  finish?: number
  effects?: PlacedSound[]
  /** Recorded music, already cut to the video's length. */
  track?: Pick<PlacedSound, 'left' | 'right' | 'volume'>
}

export interface PlacedSound {
  /** Second of the video where the sound's strongest moment, or its start, belongs. */
  at: number
  align: 'peak' | 'start'
  volume: number
  /** Cut a long recording to this many seconds, with a short fade. */
  length?: number
  left: Float32Array
  right: Float32Array
}

const WINDOW = 441
/** Loudest 10 ms, and where the sound first gets close to it: the moment the ear calls "the hit". */
export function soundPeak(sound: Pick<PlacedSound, 'left' | 'right'>): {
  level: number
  at: number
} {
  const levels: number[] = []
  for (let start = 0; start < sound.left.length; start += WINDOW) {
    let sum = 0
    const end = Math.min(sound.left.length, start + WINDOW)
    for (let i = start; i < end; i++) sum += sound.left[i] ** 2 + sound.right[i] ** 2
    levels.push(Math.sqrt(sum / (2 * WINDOW)))
  }
  const level = levels.reduce((a, b) => Math.max(a, b), 0)
  return {
    level,
    at:
      (Math.max(
        0,
        levels.findIndex((v) => v >= level * 0.75)
      ) *
        WINDOW) /
      RATE
  }
}

const RATE = 44_100
const TAU = Math.PI * 2
const MOODS = {
  bright: { bass: [65.41, 98, 110, 87.31], lead: [0, 4, 7, 12, 7, 4, 9, 7], root: 261.63 },
  dark: { bass: [55, 55, 65.41, 49], lead: [0, 3, 7, 10, 7, 3, 5, 2], root: 220 }
}

/** The clearest rises in level, in time order: good places for a cut or an event. */
export function musicAccents(
  { left, right }: Pick<PlacedSound, 'left' | 'right'>,
  limit = 12
): number[] {
  const size = Math.round(RATE * 0.03)
  const levels: number[] = []
  for (let start = 0; start + size <= left.length; start += size) {
    let sum = 0
    for (let i = start; i < start + size; i++) sum += left[i] ** 2 + right[i] ** 2
    levels.push(Math.sqrt(sum / size))
  }
  const rises = levels
    .map((level, i) => ({ i, rise: i < 2 ? 0 : level - (levels[i - 1] + levels[i - 2]) / 2 }))
    .filter(({ rise }) => rise > 0.02)
    .sort((a, b) => b.rise - a.rise)
  const kept: number[] = []
  for (const { i } of rises) {
    if (kept.length === limit) break
    if (kept.every((other) => Math.abs(other - i) * size > RATE * 0.4)) kept.push(i)
  }
  return kept.sort((a, b) => a - b).map((i) => Math.round((i * size * 100) / RATE) / 100)
}

/** 16-bit stereo WAV. */
export function synthesize(options: SoundOptions): Buffer {
  const length = Math.round(RATE * options.duration)
  const left = new Float32Array(length)
  const right = new Float32Array(length)
  const mood = MOODS[options.mood]
  let seed = 7
  const noise = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
  const add = (
    at: number,
    seconds: number,
    sample: (t: number, k: number) => number,
    pan = 0
  ): void => {
    const start = Math.floor(at * RATE)
    for (let i = 0; i < seconds * RATE; i++) {
      if (start + i < 0) continue
      if (start + i >= length) break
      const value = sample(i / RATE, i / RATE / seconds)
      left[start + i] += value * (1 - Math.max(0, pan))
      right[start + i] += value * (1 + Math.min(0, pan))
    }
  }
  const kick = (at: number, gain = 0.75): void =>
    add(
      at,
      0.32,
      (t) => Math.sin(TAU * (48 * t + 9 * (1 - Math.exp(-t * 32)))) * Math.exp(-t * 11) * gain
    )
  const hat = (at: number, gain: number): void => {
    let previous = 0
    add(
      at,
      0.06,
      (t) => {
        const value = noise()
        const high = value - previous
        previous = value
        return high * Math.exp(-t * 70) * gain
      },
      0.3
    )
  }
  const clap = (at: number, gain = 0.42): void => {
    let low = 0
    add(at, 0.2, (t) => (low += 0.45 * (noise() - low)) * Math.exp(-t * 22) * gain)
  }
  const tone = (at: number, hz: number, seconds: number, gain: number, pan = 0): void =>
    add(
      at,
      seconds,
      (t, k) =>
        (Math.sin(TAU * hz * t) +
          0.35 * Math.sin(TAU * 2 * hz * t) +
          0.12 * Math.sin(TAU * 3 * hz * t)) *
        Math.min(1, t * 200) *
        Math.exp(-k * 4) *
        (1 - k) *
        gain,
      pan
    )

  if (options.groove) {
    const [from, to] = options.groove
    const beat = 60 / options.bpm
    for (let n = 0; from + n * beat < to - 0.01; n++) {
      const at = from + n * beat
      kick(at)
      hat(at + beat / 2, 0.09)
      hat(at + beat * 0.75, 0.05)
      if (n % 2) clap(at)
      const bass = mood.bass[Math.floor(n / 4) % 4] * 2
      tone(at, bass, beat * 0.48, 0.2)
      tone(at + beat / 2, bass, beat * 0.4, 0.13)
      const note = (i: number): number => mood.root * 2 * 2 ** (mood.lead[i % 8] / 12)
      tone(at, note(n * 2), beat * 0.6, 0.075, -0.4)
      tone(at + beat / 2, note(n * 2 + 1), beat * 0.6, 0.06, 0.4)
    }
  }
  for (const at of options.hits) {
    kick(at, 0.85)
    clap(at, 0.3)
  }
  for (const at of options.whooshes) {
    let low = 0
    add(
      at,
      0.5,
      (_t, k) => (low += (0.03 + 0.35 * k) * (noise() - low)) * Math.sin(Math.PI * k) ** 2 * 0.65
    )
  }
  for (const at of options.clicks) add(at, 0.025, (t) => noise() * Math.exp(-t * 260) * 0.2)
  if (options.finish !== undefined) {
    const at = options.finish
    kick(at, 0.95)
    const third = options.mood === 'bright' ? 4 : 3
    const ring = Math.min(3.6, Math.max(0.5, options.duration - at))
    for (const [i, step] of [-12, 0, third, 7, 12, 19].entries())
      tone(at + i * 0.02, mood.root * 2 ** (step / 12), ring, 0.13, ((i % 3) - 1) * 0.3)
  }

  if (options.track) {
    const { left: l, right: r, volume } = options.track
    let sum = 0
    for (let i = 0; i < l.length; i++) sum += l[i] ** 2 + r[i] ** 2
    const rms = Math.sqrt(sum / (2 * l.length || 1))
    const gain = rms ? Math.min(12, 0.12 / rms) * volume : 0
    const out = Math.min(length / 3, RATE * 1.5)
    for (let i = 0; i < Math.min(length, l.length); i++) {
      const shape = gain * Math.min(1, i / (RATE * 0.05), (length - i) / out)
      left[i] += l[i] * shape
      right[i] += r[i] * shape
    }
  }
  if (options.effects?.length) {
    const fx = [new Float32Array(length), new Float32Array(length)]
    for (const effect of options.effects) {
      const { level, at } = soundPeak(effect)
      if (!level) continue
      // Recordings arrive at very different levels; bring each to one loudness first.
      const gain = Math.min(12, 0.3 / level) * effect.volume
      const start = Math.round((effect.at - (effect.align === 'peak' ? at : 0)) * RATE)
      const size = Math.min(effect.left.length, (effect.length ?? Infinity) * RATE)
      const fade = Math.min(size / 2, RATE * 0.08)
      for (let i = Math.max(0, -start); i < size && start + i < length; i++) {
        const shape = gain * Math.min(1, (size - i) / fade)
        fx[0][start + i] += effect.left[i] * shape
        fx[1][start + i] += effect.right[i] * shape
      }
    }
    // The music steps back while an effect sounds, then returns.
    let level = 0
    for (let i = 0; i < length; i++) {
      const now = Math.min(1, (Math.abs(fx[0][i]) + Math.abs(fx[1][i])) * 1.5)
      level += (now - level) * (now > level ? 0.01 : 0.00015)
      const duck = 1 - 0.6 * level
      left[i] = left[i] * duck + fx[0][i]
      right[i] = right[i] * duck + fx[1][i]
    }
  }

  let peak = 0
  for (let i = 0; i < length; i++) {
    left[i] = Math.tanh(left[i] * 1.1)
    right[i] = Math.tanh(right[i] * 1.1)
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]))
  }
  const wav = Buffer.alloc(44 + length * 4)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + length * 4, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(2, 22)
  wav.writeUInt32LE(RATE, 24)
  wav.writeUInt32LE(RATE * 4, 28)
  wav.writeUInt16LE(4, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(length * 4, 40)
  for (let i = 0; i < length; i++) {
    // Leave headroom, and fade the last 0.6s so the file never ends on a click.
    const gain = peak ? (Math.min(1, (length - i) / (RATE * 0.6)) * 0.84 * 32767) / peak : 0
    wav.writeInt16LE(Math.round(left[i] * gain), 44 + i * 4)
    wav.writeInt16LE(Math.round(right[i] * gain), 46 + i * 4)
  }
  return wav
}
