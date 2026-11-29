import { useEffect, useRef } from 'react'
import type { Emotion } from '../types'

// Abstract patient avatar: a calm circle with flowing waves inside. The waves carry the
// mood (never as text), subtly, like body language. They rise and swell while the patient talks.
// `level` can later return the real voice loudness (0..1), e.g. from a Realtime audio stream.

interface Mood {
  amp: number // wave height
  freq: number // how many waves across the circle
  speed: number // how fast they flow
  jitter: number // fast trembling ripples
  sharp: number // 0 = round swells, 1 = pointed crests
  level: number // water line (0 = middle, + = higher)
  breath: number // gentle rise and fall (Hz)
  h0: number // hue of each wave layer, back to front
  h1: number
  h2: number
  h3: number
  sat: number // saturation %
  light: number // lightness %
  bg: number // sphere background lightness % (low = dark navy, Avelios-style)
}

const NEUTRAL: Mood = { amp: 0.07, freq: 1.2, speed: 0.8, jitter: 0, sharp: 0, level: 0, breath: 0.2, h0: 175, h1: 190, h2: 210, h3: 228, sat: 70, light: 40, bg: 14 }

const MOODS: Record<Emotion, Mood> = {
  anxious: { amp: 0.09, freq: 2.2, speed: 2.2, jitter: 0.03, sharp: 0.1, level: 0.05, breath: 0.5, h0: 48, h1: 38, h2: 28, h3: 18, sat: 92, light: 52, bg: 12 }, // orange
  dismissive: { amp: 0.035, freq: 0.8, speed: 0.35, jitter: 0, sharp: 0, level: -0.12, breath: 0.1, h0: 210, h1: 215, h2: 220, h3: 225, sat: 10, light: 48, bg: 12 }, // grey
  defensive: { amp: 0.09, freq: 1.6, speed: 1.4, jitter: 0, sharp: 0.85, level: 0, breath: 0.3, h0: 15, h1: 5, h2: 355, h3: 345, sat: 88, light: 48, bg: 10 }, // red
  guarded: { amp: 0.04, freq: 1, speed: 0.5, jitter: 0, sharp: 0.1, level: -0.18, breath: 0.15, h0: 280, h1: 270, h2: 262, h3: 250, sat: 55, light: 44, bg: 12 }, // purple
  open: { amp: 0.11, freq: 1.1, speed: 0.9, jitter: 0, sharp: 0, level: 0.12, breath: 0.2, h0: 135, h1: 150, h2: 165, h3: 185, sat: 70, light: 46, bg: 14 }, // green-teal
  reassured: { amp: 0.06, freq: 0.9, speed: 0.5, jitter: 0, sharp: 0, level: 0.08, breath: 0.12, h0: 195, h1: 205, h2: 215, h3: 225, sat: 85, light: 52, bg: 16 }, // calm blue
}

const KEYS = Object.keys(NEUTRAL) as (keyof Mood)[]

// Seconds for a mood change to mostly settle. Slow on purpose, so the switch is barely noticed.
const SETTLE = 2

function hsl(h: number, s: number, l: number): [number, number, number] {
  s /= 100
  l = Math.min(100, Math.max(0, l)) / 100
  const k = (n: number) => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => 255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)))
  return [f(0), f(8), f(4)]
}

// Every colour a mood uses, as plain RGBA numbers. Blending these (instead of hues)
// fades straight from one colour to the next, with no rainbow in between.
function palette(m: Mood): number[] {
  const hs = [((m.h0 % 360) + 360) % 360, ((m.h1 % 360) + 360) % 360, ((m.h2 % 360) + 360) % 360, ((m.h3 % 360) + 360) % 360]
  const dark = m.bg < 50
  const out = [...hsl(hs[3], Math.min(65, m.sat), m.bg + 2), 1, ...hsl(dark ? hs[3] : hs[0], Math.min(55, m.sat), m.bg - 5), 1] // grey moods get a grey sphere
  out.push(...hsl(hs[1], Math.min(85, m.sat), 50), Math.max(0, (60 - m.bg) / 60) * 0.5) // aurora glow
  for (let layer = 0; layer < 4; layer++) {
    const next = hs[Math.min(3, layer + 1)]
    out.push(...hsl(hs[layer], m.sat, m.light + 14 - layer * 4), 0.45 + layer * 0.12)
    out.push(...hsl(next, m.sat, m.light - 6 - layer * 5), 0.6 + layer * 0.1)
  }
  out.push(...hsl(hs[3], 50, 60), 0.25) // rim
  return out
}

const rgba = (c: number[], i: number, alpha = c[i + 3]) => `rgba(${c[i] | 0}, ${c[i + 1] | 0}, ${c[i + 2] | 0}, ${alpha})`

export default function OrbAvatar({
  emotion,
  speaking = false,
  level,
  label,
  className = '',
}: {
  emotion?: Emotion
  speaking?: boolean
  level?: () => number
  label: string
  className?: string
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const target = useRef<Mood>(NEUTRAL)
  const live = useRef({ speaking, level })

  useEffect(() => {
    target.current = emotion ? MOODS[emotion] : NEUTRAL
    live.current = { speaking, level }
  }, [emotion, speaking, level])

  useEffect(() => {
    const canvas = canvasRef.current!
    const ctx = canvas.getContext('2d')!
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0.3 : 1
    const cur: Mood = { ...target.current }
    let goal = target.current
    let goalCols = palette(goal)
    const cols = [...goalCols]
    let voice = 0
    let t = 0
    let last = performance.now()
    let raf = 0

    const fit = () => {
      const dpr = window.devicePixelRatio || 1
      canvas.width = canvas.clientWidth * dpr
      canvas.height = canvas.clientHeight * dpr
    }
    const ro = new ResizeObserver(fit)
    ro.observe(canvas)
    fit()

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      // Ease motion and colours toward the current mood, slowly and at the same pace
      if (target.current !== goal) {
        goal = target.current
        goalCols = palette(goal)
      }
      const ease = 1 - Math.exp((-dt * 3) / SETTLE)
      for (const k of KEYS) cur[k] += (goal[k] - cur[k]) * ease
      for (let i = 0; i < cols.length; i++) cols[i] += (goalCols[i] - cols[i]) * ease
      t += dt * cur.speed * (1 + 0.6 * voice) * calm

      // Voice loudness: real level if provided, otherwise a speech-like flutter
      const { speaking, level } = live.current
      const want = level ? level() : speaking ? 0.5 + 0.4 * Math.sin(now / 90) * Math.sin(now / 237) : 0
      voice += (want - voice) * Math.min(1, dt * 12)

      const { width: w, height: h } = canvas
      const R = Math.min(w, h) * 0.42
      const cx = w / 2
      const cy = h / 2
      ctx.clearRect(0, 0, w, h)

      // The circle: soft glass-like background
      ctx.save()
      ctx.beginPath()
      ctx.arc(cx, cy, R, 0, Math.PI * 2)
      const bg = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.4, R * 0.1, cx, cy, R)
      bg.addColorStop(0, rgba(cols, 0))
      bg.addColorStop(1, rgba(cols, 4))
      ctx.fillStyle = bg
      ctx.fill()
      ctx.clip()
      // Dark (Avelios-style) moods: soft teal aurora glow behind the waves
      if (cols[11] > 0.01) {
        const gl = ctx.createRadialGradient(cx + R * 0.45, cy - R * 0.55, 0, cx + R * 0.45, cy - R * 0.55, R * 1.1)
        gl.addColorStop(0, rgba(cols, 8))
        gl.addColorStop(1, rgba(cols, 8, 0))
        ctx.fillStyle = gl
        ctx.fillRect(cx - R, cy - R, 2 * R, 2 * R)
      }

      // Waves: back layers lighter and slower, front layer deepest
      const breathe = 0.03 * Math.sin((now / 1000) * cur.breath * Math.PI * 2)
      for (let layer = 0; layer < 4; layer++) {
        const ph = layer * 1.7
        const dir = layer % 2 ? -1 : 1
        const amp = R * (cur.amp + 0.12 * voice) * (1 + 0.5 * voice) * (1 - layer * 0.12)
        const mid = cy - R * (cur.level + breathe + 0.06 * voice) + layer * R * 0.09
        ctx.beginPath()
        ctx.moveTo(cx - R, cy + R)
        for (let i = 0; i <= 120; i++) {
          const x = cx - R + (i / 120) * 2 * R
          const u = ((x - cx) / R) * Math.PI * cur.freq
          const a = u + dir * t * (1.6 + layer * 0.3) + ph
          const round = 0.7 * Math.sin(a) + 0.3 * Math.sin(2.3 * a - t + ph)
          const pointed = 1 - 2 * Math.abs(Math.sin(a / 2 + 0.8)) // sharp crests
          const jit = cur.jitter * (1 + 1.5 * voice) * R * Math.sin(u * 3 + now / 40) * Math.sin(u * 5 - now / 55)
          const y = mid - amp * (round * (1 - cur.sharp) + pointed * cur.sharp) + jit
          ctx.lineTo(x, y)
        }
        ctx.lineTo(cx + R, cy + R)
        ctx.closePath()
        const g = ctx.createLinearGradient(0, mid - amp, 0, cy + R)
        g.addColorStop(0, rgba(cols, 12 + layer * 8))
        g.addColorStop(1, rgba(cols, 16 + layer * 8))
        ctx.fillStyle = g
        ctx.fill()
      }
      ctx.restore()

      // Thin rim so the circle stays crisp
      ctx.beginPath()
      ctx.arc(cx, cy, R, 0, Math.PI * 2)
      ctx.strokeStyle = rgba(cols, 44)
      ctx.lineWidth = Math.max(1, R * 0.008)
      ctx.stroke()

      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  return <canvas ref={canvasRef} role="img" aria-label={label} className={`aspect-square ${className}`} />
}
