// Big dependency-free confetti celebration on a temporary full-screen canvas:
// two cannons from the bottom corners, then a shower from the top.

const COLORS = ['#1E3FD8', '#14B8A6', '#F59E0B', '#EC4899', '#22C55E', '#8B5CF6', '#EF4444', '#FACC15']

export function confetti() {
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const canvas = Object.assign(document.createElement('canvas'), { width: innerWidth, height: innerHeight })
  canvas.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:50'
  document.body.appendChild(canvas)
  const ctx = canvas.getContext('2d')!
  const W = canvas.width
  const H = canvas.height

  type P = { x: number; y: number; vx: number; vy: number; w: number; h: number; rot: number; spin: number; wob: number; color: string; round: boolean; delay: number }
  const make = (x: number, y: number, angle: number, speed: number, delay: number): P => ({
    x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
    w: 8 + Math.random() * 8, h: 5 + Math.random() * 6,
    rot: Math.random() * Math.PI, spin: (Math.random() - 0.5) * 0.35, wob: Math.random() * Math.PI * 2,
    color: COLORS[(Math.random() * COLORS.length) | 0], round: Math.random() < 0.25, delay,
  })

  const n = calm ? 0.3 : 1
  const parts: P[] = []
  // Cannons from both bottom corners, in three waves
  for (let wave = 0; wave < 3; wave++) {
    for (let i = 0; i < 110 * n; i++) {
      const left = i % 2 === 0
      const angle = (left ? -62 : -118) * (Math.PI / 180) + (Math.random() - 0.5) * 0.7
      parts.push(make(left ? 0 : W, H, angle, 16 + Math.random() * 14, wave * 350))
    }
  }
  // Shower from the top
  for (let i = 0; i < 220 * n; i++) {
    parts.push(make(Math.random() * W, -20 - Math.random() * H * 0.5, Math.PI / 2, 1 + Math.random() * 3, 600 + Math.random() * 1200))
  }

  const DURATION = 6000
  const start = performance.now()
  const frame = (now: number) => {
    const t = now - start
    ctx.clearRect(0, 0, W, H)
    ctx.globalAlpha = Math.max(0, 1 - Math.max(0, t - (DURATION - 1200)) / 1200) // fade out at the end
    for (const p of parts) {
      if (t < p.delay) continue
      p.vy += 0.32
      p.vx *= 0.985
      p.vy = Math.min(p.vy, 5.5) // flutter down slowly once falling
      p.wob += 0.08
      p.x += p.vx + Math.sin(p.wob) * 0.8
      p.y += p.vy
      p.rot += p.spin
      ctx.save()
      ctx.translate(p.x, p.y)
      ctx.rotate(p.rot)
      ctx.scale(1, Math.abs(Math.cos(p.wob))) // paper flipping in the air
      ctx.fillStyle = p.color
      if (p.round) {
        ctx.beginPath()
        ctx.arc(0, 0, p.w / 2.5, 0, Math.PI * 2)
        ctx.fill()
      } else {
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h)
      }
      ctx.restore()
    }
    if (t < DURATION) requestAnimationFrame(frame)
    else canvas.remove()
  }
  requestAnimationFrame(frame)
}
