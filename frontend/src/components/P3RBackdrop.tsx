import { useEffect, useRef } from 'react'
import type { TimeOfDay } from '../types/smarthome'

const PHASE_WATERMARK: Record<TimeOfDay, { word: string; num: string }> = {
  morning: { word: 'MORNING', num: '07' },
  afternoon: { word: 'AFTERNOON', num: '03' },
  sunset: { word: 'EVENING', num: '18' },
  night: { word: 'DARK HOUR', num: '00' },
}

interface Palette {
  causticBright: [number, number, number]
  causticMid: [number, number, number]
  shardFill: [number, number, number]
  shardEdge: [number, number, number]
  crimsonEdge: [number, number, number]
}

const PALETTES: Record<TimeOfDay, Palette> = {
  morning: {
    causticBright: [255, 255, 255],
    causticMid: [96, 212, 255],
    shardFill: [255, 255, 255],
    shardEdge: [0, 128, 255],
    crimsonEdge: [240, 30, 74],
  },
  afternoon: {
    causticBright: [164, 245, 255],
    causticMid: [22, 186, 255],
    shardFill: [120, 232, 255],
    shardEdge: [255, 255, 255],
    crimsonEdge: [255, 37, 84],
  },
  sunset: {
    causticBright: [255, 224, 152],
    causticMid: [255, 134, 62],
    shardFill: [255, 178, 102],
    shardEdge: [255, 244, 220],
    crimsonEdge: [255, 52, 92],
  },
  night: {
    causticBright: [164, 255, 224],
    causticMid: [34, 235, 168],
    shardFill: [68, 255, 192],
    shardEdge: [224, 255, 246],
    crimsonEdge: [255, 46, 92],
  },
}

interface FloatingShard {
  x: number
  y: number
  size: number
  vx: number
  vy: number
  rot: number
  vrot: number
  alpha: number
  shape: number
  highlight: boolean
}

function createShards(count: number): FloatingShard[] {
  const shards: FloatingShard[] = []
  for (let i = 0; i < count; i++) {
    const seed = (i * 1.6180339887) % 1
    shards.push({
      x: ((i * 0.273 + 0.09) % 1),
      y: ((i * 0.391 + 0.05) % 1),
      size: 14 + (i % 5) * 10,
      vx: (seed - 0.5) * 0.008,
      vy: -(0.012 + (i % 4) * 0.006),
      rot: i * 0.72,
      vrot: (i % 2 === 0 ? 1 : -1) * (0.14 + (i % 3) * 0.08),
      alpha: 0.14 + (i % 4) * 0.06,
      shape: i % 3,
      highlight: i % 6 === 0,
    })
  }
  return shards
}

interface Props {
  timeOfDay: TimeOfDay
  variant: 'auth' | 'workspace'
}

export function P3RBackdrop({ timeOfDay, variant }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const phaseRef = useRef<TimeOfDay>(timeOfDay)
  useEffect(() => {
    phaseRef.current = timeOfDay
  }, [timeOfDay])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const shards = createShards(variant === 'auth' ? 18 : 14)

    let width = 0
    let height = 0
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      width = Math.max(320, window.innerWidth)
      height = Math.max(240, window.innerHeight)
      canvas.width = Math.floor(width * dpr)
      canvas.height = Math.floor(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    window.addEventListener('resize', resize)

    // Stylized cel-shaded underwater surface canopy + drifting crystalline glass shards (P3R 00:03 / 01:37 / 02:08)
    let rafId = 0
    let lastTime = performance.now()
    let elapsed = 0

    const drawFrame = (t: number, dt: number) => {
      const pal = PALETTES[phaseRef.current]
      ctx.clearRect(0, 0, width, height)

      // 1. Top rippling water-surface reflection canopy (stylized layered caustic wave ribbons)
      const canopyH = variant === 'auth' ? height * 0.34 : height * 0.28
      const ribbonBands = 7
      for (let b = 0; b < ribbonBands; b++) {
        const depth = b / (ribbonBands - 1)
        const baseY = 12 + depth * canopyH * 0.78
        const waveAmp = 7 + (1 - depth) * 14
        const alpha = (1 - depth) * (b % 2 === 0 ? 0.34 : 0.2)
        const [r, g, bl] = b < 3 ? pal.causticBright : pal.causticMid
        ctx.fillStyle = `rgba(${r}, ${g}, ${bl}, ${alpha.toFixed(3)})`

        const segments = 5 + (b % 3)
        for (let s = 0; s < segments; s++) {
          const span = width / segments
          const drift = ((t * (22 + b * 9) * (b % 2 === 0 ? 1 : -0.75)) + s * span * 1.17) % (width + span) - span * 0.5
          const segW = span * (0.42 + 0.26 * Math.sin(t * 0.9 + s * 2.1 + b))
          const segH = (1 - depth * 0.65) * (14 + 8 * Math.cos(t * 1.2 + s + b))
          const yOff = Math.sin(t * 1.35 + s * 1.7 + b * 0.9) * waveAmp * 0.45

          ctx.beginPath()
          ctx.moveTo(drift, baseY + yOff)
          ctx.bezierCurveTo(
            drift + segW * 0.28, baseY + yOff - segH,
            drift + segW * 0.72, baseY + yOff - segH * 0.75,
            drift + segW, baseY + yOff + segH * 0.12,
          )
          ctx.bezierCurveTo(
            drift + segW * 0.68, baseY + yOff + segH * 0.85,
            drift + segW * 0.32, baseY + yOff + segH * 0.65,
            drift, baseY + yOff,
          )
          ctx.closePath()
          ctx.fill()
        }
      }

      // 2. Diagonal underwater light shafts refracting down from the water surface
      const [lr, lg, lb] = pal.causticBright
      for (let i = 0; i < 4; i++) {
        const shaftX = width * (0.14 + i * 0.25) + Math.sin(t * 0.45 + i * 1.8) * 38
        const shaftW = 54 + (i % 2) * 44
        const grad = ctx.createLinearGradient(shaftX, 0, shaftX - 180, height * 0.85)
        grad.addColorStop(0, `rgba(${lr}, ${lg}, ${lb}, ${variant === 'auth' ? 0.16 : 0.11})`)
        grad.addColorStop(0.55, `rgba(${pal.causticMid[0]}, ${pal.causticMid[1]}, ${pal.causticMid[2]}, 0.04)`)
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
        ctx.fillStyle = grad
        ctx.beginPath()
        ctx.moveTo(shaftX, 0)
        ctx.lineTo(shaftX + shaftW, 0)
        ctx.lineTo(shaftX + shaftW - 220, height * 0.9)
        ctx.lineTo(shaftX - 240, height * 0.9)
        ctx.closePath()
        ctx.fill()
      }

      // 3. Drifting P3R crystalline glass shards (floating translucent angular facets with bright specular rims)
      for (const sh of shards) {
        if (!reducedMotion) {
          sh.x += sh.vx * dt
          sh.y += sh.vy * dt
          sh.rot += sh.vrot * dt
          if (sh.y < -0.08) {
            sh.y = 1.08
            sh.x = (sh.x + 0.37) % 1
          }
          if (sh.x < -0.06) sh.x = 1.06
          if (sh.x > 1.06) sh.x = -0.06
        }

        const px = sh.x * width
        const py = sh.y * height
        const sz = sh.size
        ctx.save()
        ctx.translate(px, py)
        ctx.rotate(sh.rot)

        ctx.beginPath()
        if (sh.shape === 0) {
          // Razor prism shard
          ctx.moveTo(0, -sz)
          ctx.lineTo(sz * 0.48, -sz * 0.1)
          ctx.lineTo(-sz * 0.15, sz * 0.9)
          ctx.lineTo(-sz * 0.56, sz * 0.12)
        } else if (sh.shape === 1) {
          // Sharp P3R triangle splinter
          ctx.moveTo(0, -sz * 0.9)
          ctx.lineTo(sz * 0.72, sz * 0.55)
          ctx.lineTo(-sz * 0.48, sz * 0.32)
        } else {
          // Elongated diamond crystal
          ctx.moveTo(0, -sz * 0.85)
          ctx.lineTo(sz * 0.38, 0)
          ctx.lineTo(0, sz * 0.85)
          ctx.lineTo(-sz * 0.38, 0)
        }
        ctx.closePath()

        const [fr, fg, fb] = sh.highlight ? pal.causticBright : pal.shardFill
        ctx.fillStyle = `rgba(${fr}, ${fg}, ${fb}, ${(sh.alpha * (0.75 + 0.25 * Math.sin(t * 2 + sh.rot))).toFixed(3)})`
        ctx.fill()

        const [er, eg, eb] = sh.highlight ? pal.crimsonEdge : pal.shardEdge
        ctx.strokeStyle = `rgba(${er}, ${eg}, ${eb}, ${(sh.alpha * 1.45).toFixed(3)})`
        ctx.lineWidth = sh.highlight ? 1.4 : 1
        ctx.stroke()
        ctx.restore()
      }
    }

    const tick = (now: number) => {
      if (!document.hidden) {
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000))
        elapsed += dt
        drawFrame(elapsed, dt)
      }
      lastTime = now
      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(tick)
      }
    }

    drawFrame(0, 0)
    if (!reducedMotion) {
      rafId = window.requestAnimationFrame(tick)
    }

    return () => {
      window.removeEventListener('resize', resize)
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [variant])

  const meta = PHASE_WATERMARK[timeOfDay]

  return (
    <div className="p3-backdrop" data-variant={variant} data-time={timeOfDay} aria-hidden="true">
      {/* Live 60fps shimmering underwater ceiling + crystalline shards */}
      <canvas ref={canvasRef} className="p3-water-canvas" />

      {/* Stark P3R high-contrast sweeping white arc & diagonal geometric wedges (01:37 / 02:08) */}
      <svg className="p3-shards" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id={`p3-beam-1-${variant}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="var(--p3-shard-1)" stopOpacity="0.42" />
            <stop offset="100%" stopColor="var(--p3-shard-2)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`p3-beam-2-${variant}`} x1="100%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="var(--p3-accent)" stopOpacity="0.26" />
            <stop offset="100%" stopColor="var(--p3-shard-1)" stopOpacity="0" />
          </linearGradient>
        </defs>

        {variant === 'auth' ? (
          <>
            {/* Iconic P3R sweeping pure-white curved water-arc plane carving dramatic negative space */}
            <path
              className="p3-auth-arc"
              d="M 940,-40 C 780,340 840,680 1120,940 L 1480,940 L 1480,-40 Z"
              fill="var(--p3-contrast-plane)"
            />
            {/* Secondary sharp cobalt/accent bevel hugging the white arc */}
            <path
              d="M 918,-40 C 756,342 818,682 1098,940 L 1126,940 C 846,680 784,340 946,-40 Z"
              fill="var(--p3-accent)"
              opacity="0.78"
            />
            {/* Razor crimson accent line slicing along the arc */}
            <path
              d="M 906,-40 C 744,344 806,684 1086,940 L 1093,940 C 813,684 751,344 913,-40 Z"
              fill="var(--p3-crimson)"
              opacity="0.9"
            />
            {/* Bottom-left crisp diagonal pure-white wedge */}
            <polygon points="-40,740 310,940 -40,940" fill="var(--p3-contrast-plane)" opacity="0.92" />
            <polygon points="-40,722 336,940 314,940 -40,736" fill="var(--p3-accent)" opacity="0.85" />
          </>
        ) : (
          <>
            {/* Workspace subtle high-contrast framing wedges + sweeping underwater orbit */}
            <polygon points="-80,0 440,0 180,900 -80,900" fill={`url(#p3-beam-1-${variant})`} />
            <polygon points="1080,0 1520,0 1260,900 820,900" fill={`url(#p3-beam-2-${variant})`} />
            {/* Iconic bottom-right sweeping P3R white-rimmed water arc (unobtrusive edge accent) */}
            <path
              d="M 1480,580 C 1320,660 1220,780 1180,940 L 1480,940 Z"
              fill="var(--p3-contrast-plane)"
              opacity="0.16"
            />
            <path
              d="M 1480,572 C 1316,652 1214,774 1172,940"
              fill="none"
              stroke="var(--p3-accent)"
              strokeWidth="2.5"
              strokeOpacity="0.45"
            />
          </>
        )}

        {/* Slowly rotating P3R orbital clock rings */}
        <g className="p3-orbit-slow" style={{ transformOrigin: variant === 'auth' ? '330px 440px' : '720px 450px' }}>
          <circle
            cx={variant === 'auth' ? 330 : 720}
            cy={variant === 'auth' ? 440 : 450}
            r={variant === 'auth' ? 290 : 376}
            fill="none"
            stroke="var(--p3-accent)"
            strokeWidth="1.6"
            strokeOpacity="0.26"
            strokeDasharray="24 12 6 12"
          />
        </g>
        <g className="p3-orbit-reverse" style={{ transformOrigin: variant === 'auth' ? '330px 440px' : '720px 450px' }}>
          <circle
            cx={variant === 'auth' ? 330 : 720}
            cy={variant === 'auth' ? 440 : 450}
            r={variant === 'auth' ? 220 : 298}
            fill="none"
            stroke="var(--p3-shard-1)"
            strokeWidth="1.2"
            strokeOpacity="0.22"
            strokeDasharray="60 18"
          />
        </g>
      </svg>

      {/* Asynchronous kinetic giant background typography keyed by phase */}
      <div key={`${variant}-${timeOfDay}`} className="p3-watermark">
        <span className="p3-watermark-num">{meta.num}</span>
        <span className="p3-watermark-word">{meta.word}</span>
      </div>
    </div>
  )
}
