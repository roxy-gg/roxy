import type { AnimationScene } from './animation-tools'

// Self-contained so the same painter can run in the gallery and the sandboxed export window.
export function drawAnimationFrame(
  c: CanvasRenderingContext2D,
  scene: AnimationScene,
  progress: number
): void {
  const { width: w, height: h } = c.canvas
  const tau = Math.PI * 2,
    phase = progress * tau,
    s = Math.min(w, h) / 720
  const rise = 1 - (1 - Math.min(1, progress * 4)) ** 3
  const cx = w / 2,
    cy = h * 0.41
  const rect = (color: string, x: number, y: number, width: number, height: number): void => {
    c.fillStyle = color
    c.fillRect(x, y, width, height)
  }
  const disc = (color: string, x: number, y: number, r: number): void => {
    c.fillStyle = color
    c.beginPath()
    c.arc(x, y, r, 0, tau)
    c.fill()
  }
  const background = (color: string): void => rect(color, 0, 0, w, h)
  let ink = '#ffffff',
    font = '700 76px sans-serif',
    titleY = h * 0.81
  c.save()
  switch (scene.style) {
    default:
      background(scene.background ?? '#101010')
      ink = scene.ink ?? '#ffffff'
      font = `bold 76px ${scene.font ?? 'sans-serif'}`
      break
    case 'orbit': {
      background('#120d2b')
      c.translate(cx, cy)
      c.scale(s, s)
      for (let i = 0; i < 85; i++)
        disc('#a59dc9', Math.sin(i * 63) * 650, Math.sin(i * 17) * 610, (i % 3) * 0.58 + 0.4)
      const glow = c.createRadialGradient(-50, -58, 6, 0, 0, 130)
      glow.addColorStop(0, '#fff6df')
      glow.addColorStop(0.45, '#ed99ff')
      glow.addColorStop(1, '#6533ef')
      c.shadowColor = '#a25eff'
      c.shadowBlur = 55 * s
      c.fillStyle = glow
      c.beginPath()
      c.arc(0, 0, 108 + 8 * Math.sin(phase), 0, tau)
      c.fill()
      c.shadowBlur = 0
      for (let i = 0; i < 3; i++) {
        c.rotate(i === 0 ? -0.65 : 0.52)
        c.strokeStyle = '#cdc0ff'
        c.lineWidth = 2
        c.beginPath()
        c.ellipse(0, 0, 315, 90, 0, 0, tau)
        c.stroke()
        const a = phase + i * 2.1
        disc(i === 1 ? '#ffbb70' : '#e5dcff', 315 * Math.cos(a), 90 * Math.sin(a), 14 + i * 4)
      }
      break
    }
    case 'kinetic': {
      background('#deff34')
      ink = '#111318'
      titleY = h * 0.55
      font = '1000 156px sans-serif'
      c.transform(1, 0, -0.32, 1, 0, 0)
      for (let i = -1; i < 22; i++) {
        rect(ink, ((i + progress) * w) / 12, 0, w / 24, h * 0.17)
        rect(ink, ((i - progress) * w) / 12, h * 0.83, w / 24, h * 0.17)
      }
      break
    }
    case 'paper': {
      background('#fff3da')
      ink = '#1d3937'
      font = 'bold 86px Georgia'
      c.translate(cx, cy)
      c.scale(s, s)
      c.rotate(0.14 * Math.cos(phase))
      c.shadowColor = '#41200135'
      c.shadowOffsetX = 8 * s
      c.shadowOffsetY = 12 * s
      rect('#008b78', -260, -145, 300, 295)
      disc('#ff6548', 120, -30, 175)
      c.rotate(phase * 0.5)
      for (let i = 0; i < 6; i++) {
        c.rotate(tau / 12)
        rect('#ffbd35', -33, -202, 66, 404)
      }
      disc(ink, 0, 0, 54)
      break
    }
    case 'terminal': {
      background('#0c191c')
      ink = '#6fffb2'
      font = 'bold 70px monospace'
      titleY = h * 0.53
      c.strokeStyle = '#427368'
      c.lineWidth = s * 3
      c.beginPath()
      c.roundRect(0.07 * w, 0.16 * h, 0.86 * w, 0.68 * h, 24 * s)
      c.stroke()
      for (let i = 0; i < 3; i++)
        disc(['#ff847a', '#ffe092', ink][i], w * 0.11 + i * 34 * s, h * 0.23, 10 * s)
      rect('#427368', 0.07 * w, 0.3 * h, 0.86 * w, 2 * s)
      break
    }
    case 'signal':
    case 'blueprint': {
      const chart = scene.style === 'signal'
      background(chart ? '#f0efff' : '#194bd0')
      ink = chart ? '#24204e' : '#e5f4ff'
      for (let i = 0; i < Math.max(w, h); i += 48 * s) {
        rect(chart ? '#493dc117' : '#ffffff19', i, 0, s, h)
        rect(chart ? '#493dc117' : '#ffffff19', 0, i, w, s)
      }
      if (chart) {
        const values = scene.values ?? [15, 28, 55, 43, 60, 78, 65, 95]
        const step = (w * 0.72) / values.length
        values.forEach((v, i) => {
          const height =
            v *
            h *
            0.005 *
            (1 - (1 - Math.max(0, Math.min(1, progress * 3 - i / values.length))) ** 3)
          rect(
            i === values.length - 1 ? '#ff6b43' : '#6553e4',
            0.14 * w + step * (i + 0.12),
            h * 0.66 - height,
            step * 0.76,
            height
          )
        })
      } else {
        c.translate(cx, cy)
        c.scale(s, s)
        c.lineWidth = 4
        c.strokeStyle = ink
        const cube = Array.from({ length: 8 }, (_, i) => {
          const a = phase + (i * tau) / 4
          return [210 * Math.cos(a), (i < 4 ? -124 : 124) + 85 * Math.sin(a)]
        })
        for (let i = 0; i < 8; i++) {
          const [x, y] = cube[i],
            next = cube[((i + 1) % 4) + (i & 4)]
          c.beginPath()
          c.moveTo(x, y)
          c.lineTo(next[0], next[1])
          c.moveTo(x, y)
          c.lineTo(x, cube[i ^ 4][1])
          c.stroke()
          disc(ink, x, y, 8)
        }
      }
      break
    }
    case 'horizon': {
      const sky = c.createLinearGradient(0, 0, 0, h)
      sky.addColorStop(0, '#fa987c')
      sky.addColorStop(0.62, '#ffeab7')
      c.fillStyle = sky
      c.fillRect(0, 0, w, h)
      disc('#fff6cd', cx, cy + Math.cos(phase) * 30 * s, 148 * s)
      for (let i = 0; i < 4; i++) {
        c.fillStyle = ['#db6a59', '#a34450', '#602f47', '#271e38'][i]
        c.beginPath()
        c.moveTo(0, h)
        for (let x = 0; x <= w + 8; x += 8) {
          const a = (x / w) * tau + phase * (i + 1) + i * 4
          c.lineTo(x, h * (0.47 + 0.08 * i + 0.06 * Math.cos(a) + 0.03 * Math.sin(a * 3)))
        }
        c.lineTo(w, h)
        c.fill()
      }
      font = 'italic 88px Georgia'
      break
    }
    case 'bloom': {
      background('#331331')
      font = '80px Georgia'
      ink = '#ffe6bd'
      c.translate(cx, cy)
      c.scale(s, s)
      c.rotate(phase / 2)
      c.globalCompositeOperation = 'screen'
      for (let i = 0; i < 16; i++) {
        c.rotate(tau / 16)
        c.fillStyle = i % 2 ? '#fb596f88' : '#f590b977'
        c.beginPath()
        c.ellipse(0, 110 + 25 * Math.sin(phase), 54, 118, 0.25, 0, tau)
        c.fill()
      }
      disc('#ffce7f', 0, 0, 46)
      break
    }
  }
  c.restore()
  for (const layer of scene.layers ?? []) {
    const start = layer.start ?? 0,
      end = layer.end ?? 1
    if (progress < start || progress > end) continue
    const t = (progress - start) / (end - start)
    const mix = t * t * (3 - 2 * t)
    const [x, y, scale, rotation, opacity] = layer.from.map((v, i) => v + (layer.to[i] - v) * mix)
    c.save()
    // Keep existing 720-unit compositions aligned when the output resolution changes.
    c.scale(s, s)
    c.translate(x, y)
    c.rotate((rotation * tau) / 360)
    c.scale(scale, scale)
    c.globalAlpha = opacity
    c.fillStyle = layer.color
    if (layer.text) {
      c.font = `bold ${layer.size ?? 54}px ${scene.font ?? 'sans-serif'}`
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText(layer.text, 0, 0)
    } else if (layer.stroke) {
      c.strokeStyle = layer.color
      c.lineWidth = layer.stroke
      c.lineJoin = 'round'
      c.lineCap = 'round'
      c.stroke(new Path2D(layer.path))
    } else c.fill(new Path2D(layer.path))
    c.restore()
  }
  c.save()
  c.translate(cx, titleY + (1 - rise) * 60 * s)
  c.scale(s, s)
  c.globalAlpha = rise
  c.fillStyle = ink
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.font = font
  const text =
    scene.style === 'terminal'
      ? '> ' +
        Array.from(scene.title)
          .slice(0, Math.ceil(progress * scene.title.length * 1.7))
          .join('') +
        (Math.floor(progress * 10) % 2 ? '_' : '')
      : scene.title
  c.fillText(text, 0, 0, (w * 0.78) / s)
  if (scene.subtitle) {
    c.font = '38px sans-serif'
    c.fillText(scene.subtitle, 0, scene.style === 'kinetic' ? 121 : 78, (w * 0.78) / s)
  }
  c.restore()
}
