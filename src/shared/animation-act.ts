/**
 * Copied into every project as assets/act.js. Models place objects well but time and
 * aim movement badly, so these work out the geometry from what is drawn: an object
 * lands where it was drawn, or arrives inside another, exactly at the given second.
 */
export const ANIMATION_ACT = `/* Physical actions on a paused GSAP timeline. Times are seconds on the root timeline. */
window.act = (tl) => {
  const find = (target) => {
    const el = typeof target === 'string' ? document.querySelector(target) : target
    if (!el || !el.getBBox) throw new Error('act: no SVG element matches ' + target)
    return el
  }
  const box = (target) => {
    const b = find(target).getBBox()
    return { cx: b.x + b.width / 2, cy: b.y + b.height / 2, base: b.y + b.height }
  }
  const aim = (target, [x, y]) => {
    const b = find(target).getBBox()
    return { x: b.x + b.width * x, y: b.y + b.height * y }
  }
  const foot = (target) => { const b = box(target); return b.cx + ' ' + b.base }
  const api = {
    /* Drops onto its drawn position from above the frame, touching down at \`at\`. */
    fall(target, { at, from, duration = 0.5, bounce = 0.05 }) {
      const el = find(target)
      from = from || box(target).base * 1.3 + 100
      tl.fromTo(el, { y: -from }, { y: 0, duration, ease: 'power2.in' }, at - duration)
      if (bounce) tl.to(el, { y: -from * bounce, duration: 0.13, ease: 'power2.out' }, at)
        .to(el, { y: 0, duration: 0.13, ease: 'power2.in' }, at + 0.13)
      return api
    },
    /* Travels in an arc and disappears into another element, or a point {x, y}, at \`at\`.
       \`spot\` is where in that element, as fractions of its width and height. */
    into(target, goal, { at, spot = [0.5, 0.5], duration = 0.6, lift = 160, size = 0.45 }) {
      const el = find(target), a = box(target)
      const g = goal && typeof goal.x === 'number' ? goal : aim(goal, spot)
      const dx = g.x - a.cx, dy = g.y - a.cy, top = Math.min(0, dy) - lift
      const up = duration * Math.sqrt(-top) / (Math.sqrt(-top) + Math.sqrt(dy - top) || 1), start = at - duration
      tl.to(el, { x: dx, duration, ease: 'none' }, start)
        .to(el, { y: top, duration: up, ease: 'power2.out' }, start)
        .to(el, { y: dy, duration: duration - up, ease: 'power2.in' }, start + up)
        .to(el.firstElementChild || el, { scale: size, svgOrigin: a.cx + ' ' + a.cy, duration: 0.12, ease: 'none' }, at - 0.12)
        .to(el, { opacity: 0, duration: 0.01 }, at + 0.03)
      return api
    },
    /* Squashes against the ground and springs back: the answer to something landing or entering. */
    react(target, { at, force = 0.09 }) {
      const el = find(target), svgOrigin = foot(target)
      tl.to(el, { scaleY: 1 - force, scaleX: 1 + force * 0.6, svgOrigin, duration: 0.07, ease: 'power2.out' }, at)
        .to(el, { scaleY: 1, scaleX: 1, svgOrigin, duration: 0.6, ease: 'elastic.out(1, 0.4)' }, at + 0.07)
      return api
    },
    /* Grows from the ground up, full size just after \`at\`. */
    grow(target, { at, duration = 0.5 }) {
      tl.fromTo(find(target), { scale: 0, svgOrigin: foot(target) }, { scale: 1, duration, ease: 'back.out(1.6)' }, at - duration * 0.4)
      return api
    },
    /* Rattles in place. */
    shake(target, { at, amount = 5, times = 5 }) {
      const el = find(target), svgOrigin = foot(target)
      for (let i = 0; i < times; i++) tl.to(el, { rotation: (i % 2 ? -1 : 1) * amount * (1 - i / times), svgOrigin, duration: 0.06, ease: 'sine.inOut' }, at + i * 0.06)
      tl.to(el, { rotation: 0, svgOrigin, duration: 0.08 }, at + times * 0.06)
      return api
    },
    /* Two pieces of one picture come apart; the second falls away. */
    split(keep, drop, { at, distance = 1300, duration = 0.9 }) {
      const b = box(drop)
      tl.to(find(keep), { y: -14, duration: 0.12, ease: 'power2.out' }, at)
        .to(find(drop), { y: distance, rotation: 14, svgOrigin: b.cx + ' ' + b.cy, duration, ease: 'power2.in' }, at)
      return api
    },
    /* Moves the view: wrap a scene's pictures in one <g> and zoom it toward a point or element. */
    camera(world, focus, { at, duration = 1.2, zoom = 1.25 }) {
      const f = typeof focus.x === 'number' ? focus : (({ cx, cy }) => ({ x: cx, y: cy }))(box(focus))
      tl.to(find(world), { scale: zoom, svgOrigin: f.x + ' ' + f.y, duration, ease: 'power2.inOut' }, at)
      return api
    },
    /* Counts a number in a text element, reaching \`to\` at \`at\`. */
    count(target, { at, from = 0, to, duration = 1, decimals = 0, prefix = '', suffix = '', locale = 'es' }) {
      const el = document.querySelector(target)
      const show = (n) => { el.textContent = prefix + n.toLocaleString(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + suffix }
      let value = from
      show(from)
      tl.to({ get n() { return value }, set n(next) { value = next; show(next) } }, { n: to, duration, ease: 'power2.out' }, at - duration)
      return api
    }
  }
  return api
}
`
